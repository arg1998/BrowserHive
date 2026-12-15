/** @module infra/browsers/page-actions — the `PageActions` port over Playwright: main-world evaluate, BrowserHive's own isolated page reads, per-session humanize state, driver error classification. */

import type { Page } from 'patchright';
import type { Clock } from '../../ports/clock.ts';
import type { Logger } from '../../ports/logger.ts';
import type {
  DriverErrorContext,
  HumanClickInput,
  HumanFillInput,
  HumanScrollInput,
  HumanTypeInput,
  PageActions,
  PointerActionInput,
} from '../../ports/page-actions.ts';
import { classifyDriverError } from './classify-error.ts';
import { MAIN_WORLD_OPTIONS } from './evaluate.ts';
import {
  type ActionPage,
  approachPoint,
  BUDGET_FRACTION,
  estimateTypingMs,
  humanClick,
  humanFill,
  humanHover,
  humanScroll,
  humanType,
  pressHold,
} from './humanize/actions.ts';
import { bringIntoView } from './humanize/approach.ts';
import { CursorTracker } from './humanize/cursor.ts';
import { IdleController, type IdlePage } from './humanize/idle-driver.ts';
import { pageScriptExpression } from './humanize/page-script.ts';
import { type Rng, seededRng } from './humanize/rng.ts';
import { notchPx } from './humanize/wheel.ts';
import { readPage } from './page-read.ts';

/** Dependencies of {@link createPlaywrightPageActions}. */
export interface PlaywrightPageActionsDeps {
  /** Injected so humanize pauses are abortable and fake clocks drive tests. */
  readonly clock?: Clock;
  /**
   * Idle reading between tool calls of humanized sessions (D-89). The composition root turns it on;
   * absent or `false`, `idleHold`/`idleRelease` do nothing. `timeScale` (scales the waiting times)
   * and `selection` (force the reading selection on or off) are test seams, not configuration.
   */
  readonly idle?: boolean | { readonly timeScale: number; readonly selection?: 'always' | 'never' };
  readonly logger?: Logger;
}

/** Patchright's `evaluate` with `isolatedContext` in its options bag (1.66, {@link MAIN_WORLD_OPTIONS}). */
type DriverEvaluate = (
  expression: string,
  arg: undefined,
  options?: { exposeFunctions?: boolean; isolatedContext?: boolean },
) => Promise<unknown>;

interface SessionState {
  readonly rng: Rng;
  readonly tracker: CursorTracker;
  /** Idle reading's own stream, so idle never shifts the points the tools' rng draws. */
  readonly idleRng: Rng;
}

/** The isolated-world `evaluate` (Patchright's default world; no extra arguments on any version). */
function evaluateIsolated(page: IdlePage, expression: string): Promise<unknown> {
  const driver = page as unknown as { evaluate(expression: string): Promise<unknown> };
  return driver.evaluate(expression);
}

const systemSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(
      () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      },
      Math.max(0, ms),
    );
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** The Playwright `Page` narrowed to what the humanize layer drives. Safe: it is a real `Page`. */
function asActionPage(page: Page): ActionPage {
  const widened: unknown = page;
  return widened as ActionPage;
}

/**
 * Builds the production {@link PageActions}. One seeded rng (`mulberry32(FNV-1a(sessionId))`) and
 * one cursor tracker per session, created lazily and dropped by `forgetSession`.
 */
export function createPlaywrightPageActions(deps: PlaywrightPageActionsDeps = {}): PageActions {
  const sessions = new Map<string, SessionState>();
  const sleep = deps.clock === undefined ? undefined : deps.clock.sleep.bind(deps.clock);
  const stateFor = (sessionId: string): SessionState => {
    const existing = sessions.get(sessionId);
    if (existing !== undefined) return existing;
    const created = {
      rng: seededRng(sessionId),
      tracker: new CursorTracker(),
      idleRng: seededRng(`${sessionId}:idle`),
    };
    sessions.set(sessionId, created);
    return created;
  };
  const idleOption = deps.idle ?? false;
  const log = deps.logger?.child({ module: 'humanize.idle' });
  const idle =
    idleOption === false
      ? null
      : new IdleController({
          now: () => (deps.clock === undefined ? Date.now() : deps.clock.now()),
          sleep: (ms, signal) =>
            deps.clock === undefined ? systemSleep(ms, signal) : deps.clock.sleep(ms, signal),
          stateOf: (sessionId) => {
            const state = stateFor(sessionId);
            return { rng: state.idleRng, tracker: state.tracker };
          },
          evaluateIsolated,
          notch: notchPx(),
          ...(typeof idleOption === 'object' && { timeScale: idleOption.timeScale }),
          ...(typeof idleOption === 'object' &&
            idleOption.selection !== undefined && { selection: idleOption.selection }),
          ...(log !== undefined && { debug: (message, fields) => log.debug(message, fields) }),
        });
  const shared = (sessionId: string, input: Omit<PointerActionInput, 'native'>) => {
    const state = stateFor(sessionId);
    return {
      page: asActionPage(input.page),
      tracker: state.tracker,
      rng: state.rng,
      timeout: input.timeout,
      selector: input.selector,
      ...(sleep !== undefined && { sleep }),
    };
  };

  return {
    evaluate(page, isolatedEvaluate, expression) {
      // Same method object, widened to the driver-specific signature; the cast is on the method,
      // not on a payload (Playwright's overloads cannot express the Patchright extension).
      const driver = page as unknown as { evaluate: DriverEvaluate };
      return isolatedEvaluate
        ? driver.evaluate(expression, undefined, { ...MAIN_WORLD_OPTIONS })
        : driver.evaluate(expression, undefined);
    },
    readPage(page, isolatedEvaluate, request) {
      return readPage(page, isolatedEvaluate, request);
    },
    humanClick(sessionId, input: HumanClickInput) {
      return humanClick({
        ...shared(sessionId, input),
        native: input.native,
        ...(input.button !== undefined && { button: input.button }),
        ...(input.clickCount !== undefined && { clickCount: input.clickCount }),
        ...(input.modifiers !== undefined && { modifiers: input.modifiers }),
        ...(input.position !== undefined && { position: input.position }),
      });
    },
    humanHover(sessionId, input) {
      return humanHover({ ...shared(sessionId, input), native: input.native });
    },
    humanType(sessionId, input: HumanTypeInput) {
      return humanType({
        ...shared(sessionId, input),
        native: input.native,
        text: input.text,
        focus: input.focus,
        ...(input.onProgress !== undefined && { onProgress: input.onProgress }),
      });
    },
    humanScroll(sessionId, input: HumanScrollInput) {
      const state = stateFor(sessionId);
      return humanScroll({
        page: asActionPage(input.page),
        rng: state.rng,
        tracker: state.tracker,
        deltaX: input.deltaX,
        deltaY: input.deltaY,
        ...(input.at !== undefined && { at: input.at }),
        ...(input.budgetMs !== undefined && { budgetMs: input.budgetMs }),
        ...(sleep !== undefined && { sleep }),
      });
    },
    humanFill(sessionId, input: HumanFillInput) {
      return humanFill({
        ...shared(sessionId, input),
        native: input.native,
        value: input.value,
        ...(input.onProgress !== undefined && { onProgress: input.onProgress }),
      });
    },
    keyHoldMs(sessionId) {
      return pressHold(stateFor(sessionId).rng);
    },
    approach(sessionId, input) {
      return approachPoint(shared(sessionId, input));
    },
    async humanScrollIntoView(sessionId, input) {
      const context = shared(sessionId, input);
      let box = null;
      try {
        box = await bringIntoView({
          page: context.page,
          locator: context.page.locator(input.selector).first(),
          tracker: context.tracker,
          rng: context.rng,
          timeout: input.timeout,
          ...(sleep !== undefined && { sleep }),
          ...(input.timeout !== 0 && { budgetMs: input.timeout * BUDGET_FRACTION }),
        });
      } catch {
        box = null;
      }
      if (box === null) await input.native();
    },
    async documentWheelPoint(sessionId, page) {
      const state = stateFor(sessionId);
      const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
      const pointer = state.tracker.get(page, viewport, state.rng);
      try {
        const answer = await evaluateIsolated(
          page,
          pageScriptExpression({
            op: 'wheel-point',
            scroller: 'document',
            pointer: { x: Math.round(pointer.x), y: Math.round(pointer.y) },
          }),
        );
        const point = (answer as { point?: unknown } | null)?.point;
        if (
          typeof point === 'object' &&
          point !== null &&
          typeof (point as { x?: unknown }).x === 'number' &&
          typeof (point as { y?: unknown }).y === 'number'
        ) {
          return point as { x: number; y: number };
        }
      } catch {
        // The page could not answer: the caller wheels where the pointer is.
      }
      return null;
    },
    idleHold(sessionId, hostKey) {
      return idle === null ? Promise.resolve() : idle.hold(sessionId, hostKey);
    },
    idleRelease(sessionId, hostKey, next) {
      idle?.release(sessionId, hostKey, next);
    },
    idleAbort(sessionId) {
      idle?.abort(sessionId);
    },
    estimateTypingMs(text) {
      return estimateTypingMs(text);
    },
    observeExternalMove(sessionId, page, x, y) {
      stateFor(sessionId).tracker.observeExternalMove(page, x, y);
    },
    invalidateCursor(sessionId, page) {
      sessions.get(sessionId)?.tracker.invalidate(page);
    },
    forgetSession(sessionId) {
      idle?.forget(sessionId);
      sessions.delete(sessionId);
    },
    classifyError(err, context: DriverErrorContext) {
      return classifyDriverError(err, context);
    },
  };
}
