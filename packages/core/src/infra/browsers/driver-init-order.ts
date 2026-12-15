/** @module infra/browsers/driver-init-order — init scripts registered before a paused target resumes (D-88): Patchright 1.66 resumes a new target (`Runtime.runIfWaitingForDebugger`) before it registers the context's init scripts, so a popup's first document and an out-of-process frame's first document could run without them; this hook puts the registrations first again. */

import type { BrowserContext, Page } from 'patchright';
import type { Logger } from '../../ports/logger.ts';
import { serverObjectOf } from './driver-preflights.ts';
import { driverCoreVersion, isVerifiedDriverVersion } from './preflight-enforcement.ts';
import { field, isRecord } from './preflight-relay.ts';

/**
 * The problem (measured on Patchright 1.64.3, 1.65.2 and 1.66.0, `coreBundle.js`
 * `FrameSession._initialize`). Chromium holds a target opened with `waitForDebuggerOnStart` (a
 * popup, an out-of-process frame) until the driver sends `Runtime.runIfWaitingForDebugger`;
 * `window.open('')` does not return to the opener before that. Commands sent before the resume are
 * applied first, so an init script registered before it runs in the target's first document. Up to
 * Patchright 1.63 the driver sent `Page.addScriptToEvaluateOnNewDocument` for every init script
 * before the resume; Playwright 1.64 chains the registrations after the bindings (a later
 * microtask) and Patchright 1.66 sends them after the resume. The opener then gets the popup's
 * `about:blank` window without the context's init scripts: `window.open('')` followed, in the same
 * task, by `w.Document.prototype.execCommand('copy')` bypassed "Deny clipboard writes" (review #84,
 * `template-clipboard.test.ts`), and stealth's `installNativeGetters` never reached the popup.
 *
 * The fix. `FrameSession.prototype._initialize` is wrapped once per process. While it runs, the
 * session's `send` is shadowed: the first `Runtime.runIfWaitingForDebugger` first registers every
 * init script of the page and its context that is not registered yet (the driver's own
 * `_evaluateOnNewDocument`, `runImmediately: true` as the driver passes it), so the registrations
 * reach Chromium before the resume, in order on the same session. The driver's own later call for
 * the same script is answered with the early registration (no duplicate). Nothing else changes.
 *
 * Driver internals read (re-check on every Patchright bump; pinned by
 * `test/integration/init-script-delivery.test.ts` and `template-clipboard.test.ts`): the server
 * `Page.delegate._mainFrameSession`, `FrameSession.prototype._initialize`/`_evaluateOnNewDocument`,
 * a session's `_client.send`, `_crPage._browserContext.initScripts`, `_crPage._page.initScripts`,
 * `_page.isStorageStatePage` and `_initScriptIds`.
 *
 * Monkey-patching a third-party prototype is the exception spec 05 allows here (D-88, after D-66):
 * the published package cannot patch its dependency at install time, and the driver has no option
 * for it.
 */

/** Marks a wrapped `FrameSession` prototype. */
const PATCHED = Symbol.for('browserhive.initScriptsBeforeResume');
/** Per session: the init scripts registered early, and their registration. */
const EARLY = Symbol.for('browserhive.earlyInitScripts');

type Fn = (...args: unknown[]) => unknown;

/** The `FrameSession` prototype has the members the hook relies on. */
export function isHookableFrameSession(proto: unknown): proto is Record<string, unknown> {
  return (
    isRecord(proto) &&
    typeof proto['_initialize'] === 'function' &&
    typeof proto['_evaluateOnNewDocument'] === 'function'
  );
}

/** The init scripts the driver registers in the session's main world: the context's, then the page's. */
function initScriptsOf(session: unknown): unknown[] {
  const crPage = field(session, '_crPage');
  const fromContext = field(field(crPage, '_browserContext'), 'initScripts');
  const fromPage = field(field(crPage, '_page'), 'initScripts');
  return [
    ...(Array.isArray(fromContext) ? fromContext : []),
    ...(Array.isArray(fromPage) ? fromPage : []),
  ];
}

function earlyOf(session: object): Map<unknown, unknown> {
  const existing = Reflect.get(session, EARLY);
  if (existing instanceof Map) return existing;
  const created = new Map<unknown, unknown>();
  Object.defineProperty(session, EARLY, { value: created });
  return created;
}

/**
 * Wraps `proto` (a `FrameSession` prototype); idempotent.
 *
 * @returns Whether the prototype is (now) wrapped.
 */
export function wrapFrameSession(proto: unknown): boolean {
  if (!isHookableFrameSession(proto)) return false;
  if (Reflect.get(proto, PATCHED) === true) return true;
  const initialize = proto['_initialize'] as Fn;
  const evaluateOnNewDocument = proto['_evaluateOnNewDocument'] as Fn;

  const wrappedEvaluate = function (this: object, ...args: unknown[]): unknown {
    const [initScript, world] = args;
    const early = earlyOf(this);
    if (world === 'main' && early.has(initScript)) return early.get(initScript);
    return Reflect.apply(evaluateOnNewDocument, this, args);
  };

  const wrappedInitialize = function (this: object, ...args: unknown[]): unknown {
    const session = this;
    const client = field(session, '_client');
    const send = field(client, 'send');
    if (!isRecord(client) || typeof send !== 'function' || Object.hasOwn(client, 'send')) {
      return Reflect.apply(initialize, session, args);
    }
    const restore = (): void => {
      if (Object.hasOwn(client, 'send')) Reflect.deleteProperty(client, 'send');
    };
    const shadow = function (this: unknown, ...sendArgs: unknown[]): unknown {
      if (sendArgs[0] === 'Runtime.runIfWaitingForDebugger') {
        restore();
        if (field(field(session, '_page'), 'isStorageStatePage') !== true) {
          const early = earlyOf(session);
          const registered = field(session, '_initScriptIds');
          for (const script of initScriptsOf(session)) {
            if (early.has(script)) continue;
            if (registered instanceof Map && registered.has(script)) continue;
            // Sent now (the driver's own method sends before its first await), so it precedes the
            // resume on the wire. A failure surfaces through the driver's own later call.
            const pending = Reflect.apply(evaluateOnNewDocument, session, [script, 'main', true]);
            if (pending instanceof Promise) pending.catch(() => undefined);
            early.set(script, pending);
          }
        }
      }
      return Reflect.apply(send, client, sendArgs);
    };
    Object.defineProperty(client, 'send', {
      value: shadow,
      writable: true,
      configurable: true,
    });
    let result: unknown;
    try {
      result = Reflect.apply(initialize, session, args);
    } catch (err) {
      restore();
      throw err;
    }
    if (result instanceof Promise) return result.finally(restore);
    restore();
    return result;
  };

  for (const [name, value] of [
    ['_initialize', wrappedInitialize],
    ['_evaluateOnNewDocument', wrappedEvaluate],
  ] as const) {
    Object.defineProperty(proto, name, { value, writable: true, configurable: true });
  }
  Object.defineProperty(proto, PATCHED, { value: true });
  return true;
}

/**
 * Wraps the driver's `FrameSession` prototype, found through an open page of the in-process
 * driver; once per process (every context of the process shares the prototype). Call it on a
 * context's first page, before any page script can open a popup.
 *
 * @returns Whether init scripts are now registered before a target resumes; `false` when the driver
 *   is not the shape this was verified on (the caller logs it).
 */
export function registerInitScriptsBeforeResume(page: object): boolean {
  const serverPage = serverObjectOf(page);
  const mainSession = field(field(serverPage, 'delegate'), '_mainFrameSession');
  if (!isRecord(mainSession)) return false;
  return wrapFrameSession(Object.getPrototypeOf(mainSession));
}

/**
 * {@link registerInitScriptsBeforeResume} for `context`: on its first page now, or on the first page
 * it opens (a template host starts with none). Call it right after the context is created, before
 * anything navigates. Logged at error level, with `ref: 'init_script_order'`, when the driver is
 * not of the verified shape (the hook is not installed) or its `patchright-core` version is not one
 * it was verified on (`VERIFIED_DRIVER_VERSIONS`, shared with D-66; the hook is installed when the
 * shape matches): a popup's first document may then miss the init scripts, which the "Deny
 * clipboard writes" guarantee (review #84) and the stealth identity rely on.
 */
export function orderInitScripts(context: BrowserContext, log: Logger): void {
  const apply = (page: Page): void => {
    const version = driverCoreVersion();
    const installed = registerInitScriptsBeforeResume(page);
    if (!installed || !isVerifiedDriverVersion(version)) {
      log.error('init order unverified', {
        ref: 'init_script_order',
        installed,
        driverVersion: version,
      });
    }
  };
  const first = context.pages()[0];
  if (first !== undefined) apply(first);
  else context.once('page', apply);
}
