/** @module interface/mcp/tools/navigation.test — navigation, tabs, waits and dialogs tools against FakePage through the real pipeline. */

import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeClock } from '../../../../test/helpers/fake-clock.ts';
import type { FakeDownload } from '../../../../test/helpers/fake-page.ts';
import type { FakeSessionView } from '../../../../test/helpers/fake-session-view.ts';
import {
  createToolHarness,
  type ToolHarness,
  textOf,
} from '../../../../test/helpers/fake-transport.ts';
import { executeTool } from '../../../../test/helpers/tool-run.ts';
import { UNPARSEABLE_URL_MESSAGE } from '../policies.ts';
import { navigate } from './navigation/index.ts';
import { newTab } from './tabs/index.ts';

let h: ToolHarness;
afterEach(async () => h.close());

function handle(): FakeSessionView {
  const found = h.fakeDriver?.handles[0];
  if (found === undefined) throw new Error('no handle');
  return found;
}

function timeoutError(message: string): Error {
  const err = new Error(message);
  err.name = 'TimeoutError';
  return err;
}

describe('navigation tools', () => {
  it('navigate returns the status, bumps the count and publishes page.visited after tool.called', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    h.script.status = 404;
    const { value } = await executeTool(h, 'navigate', {
      session_id: id,
      url: 'http://127.0.0.1/missing?q=1',
    });
    expect(value).toEqual({ session_id: id, url: 'http://127.0.0.1/missing?q=1', status: 404 });
    const names = h.bus.names();
    expect(names.indexOf('page.visited')).toBeGreaterThan(names.lastIndexOf('tool.called'));
    const obs = h.observations().at(-1);
    expect(obs?.ok).toBe(true);
    expect(obs?.errorCode).toBe('HTTP_404');
    const goto = handle().firstPage.calls.find((c) => c.method === 'goto');
    expect(goto?.args[1]).toEqual({ waitUntil: 'load', timeout: 30_000 });
  });

  it('navigate refuses a blocklisted URL before touching the browser', async () => {
    h = await createToolHarness({ blocklist: 'blocked.example\n' });
    const id = await h.launch();
    const result = await h.call('navigate', { session_id: id, url: 'https://blocked.example/' });
    expect(textOf(result)).toStartWith('[URL_BLOCKED]');
    expect(handle().firstPage.methods()).not.toContain('goto');
  });

  it('navigate refuses a non-web scheme before the blocklist and the browser (spec 13 T0d)', async () => {
    h = await createToolHarness({ blocklist: 'blocked.example\n' });
    const id = await h.launch();
    const result = await h.call('navigate', {
      session_id: id,
      url: "JAVA\tSCRIPT:document.body.innerHTML='x'",
    });
    expect(textOf(result)).toBe(
      "[URL_SCHEME_NOT_ALLOWED] URLs with the 'javascript:' scheme cannot be opened here. Use an http:// or https:// URL (or about:blank).",
    );
    expect(result._meta?.['browserhive.ai/error']).toMatchObject({
      code: 'URL_SCHEME_NOT_ALLOWED',
      retryable: 'different_args',
      details: { scheme: 'javascript' },
    });
    const unparsed = await h.call('navigate', { session_id: id, url: 'example.com' });
    expect(textOf(unparsed)).toBe(`[URL_SCHEME_NOT_ALLOWED] ${UNPARSEABLE_URL_MESSAGE}`);
    expect(handle().firstPage.methods()).not.toContain('goto');
    expect(h.observations().at(-1)?.errorCode).toBe('URL_SCHEME_NOT_ALLOWED');
  });

  it('navigate and new_tab hand the browser the normalized href', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    await executeTool(h, 'navigate', { session_id: id, url: ' HTTPS://Example.COM/a b ' });
    const goto = handle().firstPage.calls.find((c) => c.method === 'goto');
    expect(goto?.args[0]).toBe('https://example.com/a%20b');
    await executeTool(h, 'new_tab', { session_id: id, url: 'ABOUT:blank' });
    const second = handle().fakeContext.fakePages[1];
    expect(second?.calls.find((c) => c.method === 'goto')?.args[0]).toBe('about:blank');
  });

  it('the scheme policy sits between ownership and the blocklist on both tools', () => {
    for (const tool of [navigate, newTab]) {
      expect(tool.policies.map((p) => p.name)).toEqual([
        'sessionOwnership',
        'urlScheme(url)',
        'urlBlocklist(url)',
      ]);
    }
  });

  it('navigate maps a goto timeout to NAVIGATION_TIMEOUT', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    handle().firstPage.failWith('goto', timeoutError('page.goto: Timeout 50ms exceeded.'));
    const result = await h.call('navigate', {
      session_id: id,
      url: 'http://127.0.0.1/slow',
      timeout: 50,
    });
    expect(textOf(result)).toStartWith('[NAVIGATION_TIMEOUT]');
  });

  it('navigate to an attachment saves the download and keeps the page (#55)', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    const page = handle().firstPage;
    page.script.gotoDownload = { name: 'report.csv', body: 'a,b\n' };
    const { value } = await executeTool(h, 'navigate', {
      session_id: id,
      url: 'http://127.0.0.1/report',
    });
    const savedTo = join(h.dataDir, 'sessions', id, 'downloads', 'report.csv');
    expect(value).toEqual({
      session_id: id,
      url: 'about:blank',
      status: null,
      download: { saved_to: savedTo, suggested_name: 'report.csv', size: 4 },
    });
    expect(readFileSync(savedTo, 'utf8')).toBe('a,b\n');
    // The tab did not navigate: no visit, no navigation count.
    expect(h.bus.names()).not.toContain('page.visited');
    const info = await h.callJson<{ navigation_count: number }>('session_info', { session_id: id });
    expect(info.navigation_count).toBe(0);
    expect(h.observations().find((o) => o.tool === 'navigate')?.ok).toBe(true);
  });

  it('navigate to an attachment whose save fails answers DOWNLOAD_FAILED', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    handle().firstPage.script.gotoDownload = { name: 'x.bin', failure: 'saveAs: canceled' };
    const result = await h.call('navigate', { session_id: id, url: 'http://127.0.0.1/x' });
    expect(textOf(result)).toBe('[DOWNLOAD_FAILED] Download failed: saveAs: canceled');
  });

  it("a download that outlives the call's timeout is cancelled and answers DOWNLOAD_FAILED", async () => {
    const clock = new FakeClock();
    h = await createToolHarness({ clock });
    const id = await h.launch();
    const page = handle().firstPage;
    page.script.gotoDownload = { name: 'big.iso', hang: true };
    let caught: FakeDownload | undefined;
    page.on('download', (d) => {
      caught = d as FakeDownload;
    });
    const pending = h.call('navigate', {
      session_id: id,
      url: 'http://127.0.0.1/big',
      timeout: 2000,
    });
    while (clock.pendingSleeps === 0) await Bun.sleep(1);
    await clock.advance(2000);
    expect(textOf(await pending)).toBe(
      '[DOWNLOAD_FAILED] Download failed: the download did not finish within 2000 ms',
    );
    expect(caught?.canceled).toBe(true);
  });

  it('navigate still answers NAVIGATION_FAILED for a net error with no download', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    handle().firstPage.failWith('goto', new Error('goto: net::ERR_NAME_NOT_RESOLVED at http://x/'));
    const result = await h.call('navigate', { session_id: id, url: 'http://x/' });
    expect(textOf(result)).toStartWith('[NAVIGATION_FAILED]');
  });

  it('navigate maps a Playwright 1.63 goto timeout (bare prefix) to NAVIGATION_TIMEOUT', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    handle().firstPage.failWith('goto', new Error('goto: Timeout 50ms exceeded.'));
    const result = await h.call('navigate', {
      session_id: id,
      url: 'http://127.0.0.1/slow',
      timeout: 50,
    });
    expect(textOf(result)).toStartWith('[NAVIGATION_TIMEOUT]');
  });

  it('go_back / go_forward / reload return the url and bump the count', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    await executeTool(h, 'go_back', { session_id: id });
    await executeTool(h, 'go_forward', { session_id: id });
    const { value } = await executeTool(h, 'reload', { session_id: id, wait_until: 'commit' });
    expect(value).toEqual({ session_id: id, url: 'about:blank' });
    const info = await h.callJson<{ navigation_count: number }>('session_info', { session_id: id });
    expect(info.navigation_count).toBe(3);
  });

  it('go_back maps a bare timeout to NAVIGATION_TIMEOUT', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    handle().firstPage.failWith('goBack', timeoutError('page.goBack: Timeout 10ms exceeded.'));
    expect(textOf(await h.call('go_back', { session_id: id, timeout: 10 }))).toStartWith(
      '[NAVIGATION_TIMEOUT]',
    );
  });

  it('wait_for_url accepts a regex object and maps timeouts to WAIT_TIMEOUT', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    await executeTool(h, 'wait_for_url', { session_id: id, url: { pattern: 'blank', flags: 'i' } });
    const call = handle().firstPage.calls.find((c) => c.method === 'waitForURL');
    expect(call?.args[0]).toBeInstanceOf(RegExp);
    handle().firstPage.failWith(
      'waitForURL',
      timeoutError('page.waitForURL: Timeout 5ms exceeded.'),
    );
    expect(
      textOf(await h.call('wait_for_url', { session_id: id, url: 'x', timeout: 5 })),
    ).toStartWith('[WAIT_TIMEOUT]');
  });

  it('wait_for_url answers INVALID_ARGUMENTS for a pattern or flags RegExp refuses, not INTERNAL_ERROR', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    const badPattern = await h.call('wait_for_url', { session_id: id, url: { pattern: '(' } });
    expect(textOf(badPattern)).toStartWith('[INVALID_ARGUMENTS] url.pattern: ');
    expect(badPattern._meta?.['browserhive.ai/error']).toMatchObject({
      code: 'INVALID_ARGUMENTS',
      details: { issues: [{ path: 'url.pattern' }] },
    });
    const badFlags = await h.call('wait_for_url', {
      session_id: id,
      url: { pattern: 'x', flags: 'q' },
    });
    expect(textOf(badFlags)).toStartWith('[INVALID_ARGUMENTS] url.flags: ');
    expect(handle().firstPage.calls.some((c) => c.method === 'waitForURL')).toBe(false);
  });
});

describe('tab tools', () => {
  it('new_tab refuses a non-web scheme without opening a tab', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    const result = await h.call('new_tab', { session_id: id, url: 'file:///etc/hostname' });
    expect(textOf(result)).toStartWith('[URL_SCHEME_NOT_ALLOWED]');
    expect(handle().fakeContext.fakePages).toHaveLength(1);
  });

  it('new_tab / list_tabs / switch_tab / close_tab', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    const opened = await executeTool(h, 'new_tab', {
      session_id: id,
      url: 'http://127.0.0.1/second',
    });
    const tabId = (opened.value as { tab_id: string }).tab_id;
    expect(opened.value).toEqual({ session_id: id, tab_id: tabId, url: 'http://127.0.0.1/second' });
    const listed = await executeTool(h, 'list_tabs', { session_id: id });
    const tabs = listed.value as { tab_id: string; active: boolean }[];
    expect(tabs).toHaveLength(2);
    expect(tabs.find((t) => t.tab_id === tabId)?.active).toBe(true);
    const first = tabs.find((t) => t.tab_id !== tabId)?.tab_id ?? '';
    const switched = await executeTool(h, 'switch_tab', { session_id: id, tab_id: first });
    expect(switched.value).toEqual({ session_id: id, tab_id: first, url: 'about:blank' });
    const closed = await executeTool(h, 'close_tab', { session_id: id, tab_id: tabId });
    expect(closed.value).toEqual({ session_id: id, tab_id: tabId, closed: true });
    const missing = await h.call('switch_tab', { session_id: id, tab_id: tabId });
    expect(textOf(missing)).toBe(`[TAB_NOT_FOUND] Tab '${tabId}' not found in session '${id}'.`);
  });
});

describe('wait tools', () => {
  it('wait_for_selector / wait_for_load_state apply defaults', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    const sel = await executeTool(h, 'wait_for_selector', { session_id: id, selector: '#x' });
    expect(sel.value).toEqual({ session_id: id, selector: '#x', state: 'visible' });
    const load = await executeTool(h, 'wait_for_load_state', { session_id: id });
    expect(load.value).toEqual({ session_id: id, state: 'load' });
  });

  it('a selector wait timeout is WAIT_TIMEOUT, not ELEMENT_NOT_ACTIONABLE', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    handle().firstPage.failWith(
      'waitForSelector',
      timeoutError('page.waitForSelector: Timeout 5ms exceeded.'),
    );
    const result = await h.call('wait_for_selector', {
      session_id: id,
      selector: '#x',
      timeout: 5,
    });
    expect(textOf(result)).toStartWith('[WAIT_TIMEOUT]');
  });
});

describe('dialog tools', () => {
  it('accept_next_dialog answers a prompt once; dismiss_next_dialog dismisses', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    const accepted = await executeTool(h, 'accept_next_dialog', {
      session_id: id,
      prompt_text: 'yes',
    });
    expect(accepted.value).toEqual({ session_id: id, armed: true });
    const page = handle().firstPage;
    const dialog = page.emitDialog('prompt', 'name?');
    await Bun.sleep(0);
    expect(dialog.outcome).toEqual({ accepted: true, promptText: 'yes' });
    await executeTool(h, 'dismiss_next_dialog', { session_id: id });
    const second = page.emitDialog('confirm');
    await Bun.sleep(0);
    expect(second.outcome.accepted).toBe(false);
  });
});
