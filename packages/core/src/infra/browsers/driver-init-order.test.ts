/** @module infra/browsers/driver-init-order.test — the D-88 hook without a browser: a target's init scripts are sent before `Runtime.runIfWaitingForDebugger`, once, and nothing else changes. */

import { describe, expect, it } from 'bun:test';
import type { BrowserContext, Page } from 'patchright';
import type { Logger } from '../../ports/logger.ts';
import { isHookableFrameSession, orderInitScripts, wrapFrameSession } from './driver-init-order.ts';

/** A stand-in for Patchright 1.66's `FrameSession`: it resumes the target before registering init scripts. */
function fakeDriver() {
  const wire: string[] = [];
  /** Like the driver's `CRSession`: `send` lives on the prototype. */
  class FakeSession {
    async send(method: string, params?: { source?: string }) {
      wire.push(params?.source === undefined ? method : `${method}:${params.source}`);
      return { identifier: `id-${wire.length}` };
    }
  }
  class FakeFrameSession {
    readonly _initScriptIds = new Map<unknown, string>();
    readonly _client = new FakeSession();
    constructor(
      readonly _crPage: {
        _browserContext: { initScripts: { source: string }[] };
        _page: { initScripts: { source: string }[]; isStorageStatePage: boolean };
      },
    ) {}
    /** The driver's `FrameSession._page` is its `CRPage`'s page. */
    get _page() {
      return this._crPage._page;
    }
    async _initialize(): Promise<void> {
      const promises: Promise<unknown>[] = [this._client.send('Page.enable')];
      promises.push(this._client.send('Runtime.runIfWaitingForDebugger'));
      for (const script of [
        ...this._crPage._browserContext.initScripts,
        ...this._crPage._page.initScripts,
      ]) {
        promises.push(this._evaluateOnNewDocument(script, 'main', true));
      }
      await Promise.all(promises);
    }
    async _evaluateOnNewDocument(script: { source: string }, _world: string, _now?: boolean) {
      const { identifier } = await this._client.send(
        'Page.addScriptToEvaluateOnNewDocument',
        script,
      );
      this._initScriptIds.set(script, identifier);
    }
  }
  return { FakeFrameSession, wire };
}

const page = (storageState = false) => ({
  _browserContext: { initScripts: [{ source: 'ctx' }] },
  _page: { initScripts: [{ source: 'page' }], isStorageStatePage: storageState },
});

describe('init scripts before resume (D-88)', () => {
  it('without the hook the driver resumes first (the 1.66 order this fixes)', async () => {
    const { FakeFrameSession, wire } = fakeDriver();
    await new FakeFrameSession(page())._initialize();
    expect(wire).toEqual([
      'Page.enable',
      'Runtime.runIfWaitingForDebugger',
      'Page.addScriptToEvaluateOnNewDocument:ctx',
      'Page.addScriptToEvaluateOnNewDocument:page',
    ]);
  });

  it('registers every init script before the resume, once, and keeps their ids', async () => {
    const { FakeFrameSession, wire } = fakeDriver();
    expect(wrapFrameSession(FakeFrameSession.prototype)).toBe(true);
    expect(wrapFrameSession(FakeFrameSession.prototype)).toBe(true);
    const session = new FakeFrameSession(page());
    await session._initialize();
    expect(wire).toEqual([
      'Page.enable',
      'Page.addScriptToEvaluateOnNewDocument:ctx',
      'Page.addScriptToEvaluateOnNewDocument:page',
      'Runtime.runIfWaitingForDebugger',
    ]);
    expect(session._initScriptIds.size).toBe(2);
    // The session's own `send` is the prototype's again.
    expect(Object.hasOwn(session._client, 'send')).toBe(false);
    await session._client.send('Runtime.runIfWaitingForDebugger');
    expect(wire.at(-1)).toBe('Runtime.runIfWaitingForDebugger');
    expect(wire.length).toBe(5);
  });

  it("leaves a storage-state page's session alone (the driver registers no scripts there)", async () => {
    const { FakeFrameSession, wire } = fakeDriver();
    wrapFrameSession(FakeFrameSession.prototype);
    const session = new FakeFrameSession(page(true));
    await session._initialize();
    expect(wire.slice(0, 2)).toEqual(['Page.enable', 'Runtime.runIfWaitingForDebugger']);
  });

  it('refuses a driver without the verified members', () => {
    expect(isHookableFrameSession({})).toBe(false);
    expect(wrapFrameSession({ _initialize: () => undefined })).toBe(false);
    expect(wrapFrameSession(null)).toBe(false);
  });
});

describe('orderInitScripts (D-88)', () => {
  it('logs init_script_order at error level when the hook cannot be installed', () => {
    const errors: { msg: string; fields: Record<string, unknown> | undefined }[] = [];
    const log = {
      error: (msg: string, fields?: Record<string, unknown>) => errors.push({ msg, fields }),
    } as unknown as Logger;
    const page = {} as unknown as Page;
    const context = { pages: () => [page] } as unknown as BrowserContext;
    orderInitScripts(context, log);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.fields).toMatchObject({ ref: 'init_script_order', installed: false });
  });
});
