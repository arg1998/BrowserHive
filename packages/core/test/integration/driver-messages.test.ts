/**
 * @module test/integration/driver-messages — the driver message contract (#55, #56): every failure the classifier maps is
 * provoked on real Chromium through the driver (Patchright, D-65) with stealth off and on, and the code the agent gets is
 * asserted. A driver upgrade that rewords a message fails here instead of turning into `INTERNAL_ERROR` in production.
 */

import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Page } from 'patchright';
import { classifyDriverError } from '../../src/infra/browsers/classify-error.ts';
import { textOf } from '../helpers/fake-transport.ts';
import { useMcpStack } from './mcp-fixture.ts';

/** Stealth off and on: both on Patchright, the only driver (D-65). */
const STEALTH = [false, true] as const;

/** The typed error a failed call carries in `_meta` (code and details). */
function errorOf(result: CallToolResult): { code?: string; details?: Record<string, unknown> } {
  const meta = result._meta?.['browserhive.ai/error'];
  return typeof meta === 'object' && meta !== null ? meta : {};
}

/** `SavedDownload` as `navigate` and `new_tab` return it. */
interface Download {
  readonly saved_to: string;
  readonly suggested_name: string;
  readonly size: number;
}

for (const stealth of STEALTH) {
  describe(`driver message contract (stealth ${stealth ? 'on' : 'off'}, real Chromium)`, () => {
    const { state } = useMcpStack();

    /** A session with `stealth`; every session runs on Patchright. */
    async function launch(): Promise<string> {
      const id = await state.harness.launch({ stealth });
      expect(state.harness.services.sessions.peek(id)?.driver).toBe('patchright');
      return id;
    }

    /** The session's active Playwright page, for provoking a failure below the tool layer. */
    function rawPage(id: string): Page {
      const session = state.harness.services.sessions.peek(id);
      if (session === undefined) throw new Error(`no session ${id}`);
      return state.harness.services.sessions.page(session);
    }

    /** What `run` rejects with (`null` when it resolves). */
    function rejection(run: () => Promise<unknown>): Promise<unknown> {
      return run().then(
        () => null,
        (err: unknown) => err,
      );
    }

    it('a page-side throw is SCRIPT_ERROR carrying the message', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      const result = await h.call('evaluate', { session_id: id, expression: 'null.x' });
      expect(result.isError).toBe(true);
      expect(errorOf(result)).toMatchObject({
        code: 'SCRIPT_ERROR',
        details: { message: "TypeError: Cannot read properties of null (reading 'x')" },
      });
      expect(textOf(result)).toContain("Cannot read properties of null (reading 'x')");
    });

    it('a rejected in-page fetch is SCRIPT_ERROR (Failed to fetch)', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      const result = await h.call('evaluate', {
        session_id: id,
        expression: "fetch('http://127.0.0.1:1/unreachable')",
      });
      expect(errorOf(result)).toMatchObject({
        code: 'SCRIPT_ERROR',
        details: { message: 'TypeError: Failed to fetch' },
      });
    });

    it('a syntax error is SCRIPT_ERROR with the page message, not a wrap misfire', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      const result = await h.call('evaluate', {
        session_id: id,
        expression: "(() => { const s = 'start('; return s.length; })(",
      });
      expect(errorOf(result).code).toBe('SCRIPT_ERROR');
      expect(String(errorOf(result).details?.['message'])).toStartWith('SyntaxError:');
    });

    it("an invoked IIFE containing '(' in a string returns its value; a bare arrow is called", async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      const iife = await h.callJson<{ result: number }>('evaluate', {
        session_id: id,
        expression: "(() => { const s = 'start('; return s.length; })()",
      });
      expect(iife.result).toBe(6);
      const arrow = await h.callJson<{ result: number }>('evaluate', {
        session_id: id,
        expression: 'async () => { const s = ")"; return s.length + 1; }',
      });
      expect(arrow.result).toBe(2);
      const anonymous = await h.callJson<{ result: number }>('evaluate', {
        session_id: id,
        expression: 'function () { return 3; }',
      });
      expect(anonymous.result).toBe(3);
    });

    it('a goto timeout is NAVIGATION_TIMEOUT, and its prose alone classifies the same', async () => {
      const h = state.harness;
      const id = await launch();
      const url = state.fixture.url('/slow?ms=3000');
      // The row itself must match the real wording, not only the `TimeoutError` name.
      const err = await rejection(() => rawPage(id).goto(url, { timeout: 500 }));
      const proseOnly = new Error(err instanceof Error ? err.message : 'not an error');
      expect(classifyDriverError(proseOnly, { url })?.details).toEqual({ url, timeout_ms: 500 });
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      const result = await h.call('navigate', { session_id: id, url, timeout: 500 });
      expect(errorOf(result)).toMatchObject({
        code: 'NAVIGATION_TIMEOUT',
        details: { url, timeout_ms: 500 },
      });
    });

    it('get_content right after a timed-out navigate returns HTML or WAIT_TIMEOUT, never INTERNAL_ERROR', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      const nav = await h.call('navigate', {
        session_id: id,
        url: state.fixture.url('/slow?ms=1500'),
        timeout: 300,
      });
      expect(errorOf(nav).code).toBe('NAVIGATION_TIMEOUT');
      const content = await h.call('get_content', { session_id: id });
      expect(errorOf(content).code).not.toBe('INTERNAL_ERROR');
      // The slow page arrives within the 5 s settle budget, so a refused read waits for it; a read
      // that Chromium still allows before the navigation commits returns the old page.
      expect(content.isError).not.toBe(true);
      expect(JSON.parse(textOf(content)).html).toMatch(/slept 1500|id="title">fixture/);
    });

    it('get_content answers WAIT_TIMEOUT while a navigation outlasts the settle budget', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      await h.call('navigate', {
        session_id: id,
        url: state.fixture.url('/slow?ms=9000'),
        timeout: 300,
      });
      const startedAt = Date.now();
      const content = await h.call('get_content', { session_id: id });
      if (content.isError === true) {
        expect(errorOf(content)).toMatchObject({
          code: 'WAIT_TIMEOUT',
          details: { what: 'the page to finish navigating', timeout_ms: 5000 },
        });
      } else {
        // A read Chromium still allows before the navigation commits returns the old page.
        expect(JSON.parse(textOf(content)).html).toContain('id="title">fixture');
      }
      // Bounded by the settle budget, not by the 9 s response.
      expect(Date.now() - startedAt).toBeLessThan(7_500);
    }, 20_000);

    it('the mid-navigation content() refusal itself classifies as WAIT_TIMEOUT', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      const page = rawPage(id);
      const pending = page.goto(state.fixture.url('/slow?ms=1500')).catch(() => null);
      await Bun.sleep(100);
      const err = await rejection(() => page.content());
      await pending;
      // Chromium does not always refuse (the read can land before the navigation starts).
      if (err !== null) {
        expect(classifyDriverError(err, { timeoutMs: 5000 })?.details).toEqual({
          what: 'the page to finish navigating',
          timeout_ms: 5000,
        });
      }
    });

    it('navigate to an attachment returns the download, and the file is in the downloads dir', async () => {
      const h = state.harness;
      const id = await launch();
      const home = state.fixture.url('/');
      await h.callJson('navigate', { session_id: id, url: home });
      const result = await h.callJson('navigate', {
        session_id: id,
        url: state.fixture.url('/download'),
      });
      const savedTo = join(h.dataDir, 'sessions', id, 'downloads', 'fixture.txt');
      expect(result).toEqual({
        session_id: id,
        url: home,
        status: null,
        download: { saved_to: savedTo, suggested_name: 'fixture.txt', size: 22 },
      });
      expect(existsSync(savedTo)).toBe(true);
      expect(readFileSync(savedTo, 'utf8')).toBe('fixture download body\n');
    });

    it('new_tab(url) to an attachment returns the download and keeps the tab', async () => {
      const h = state.harness;
      const id = await launch();
      const result = await h.callJson<{ tab_id: string; url: string; download: Download }>(
        'new_tab',
        { session_id: id, url: state.fixture.url('/download') },
      );
      expect(result.download.suggested_name).toBe('fixture.txt');
      expect(existsSync(result.download.saved_to)).toBe(true);
      const tabs = await h.callJson<{ tab_id: string }[]>('list_tabs', { session_id: id });
      expect(tabs.map((t) => t.tab_id)).toContain(result.tab_id);
    });

    it('a broken download transfer is DOWNLOAD_FAILED (navigate and download_file)', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/download-page') });
      const nav = await h.call('navigate', {
        session_id: id,
        url: state.fixture.url('/download-broken'),
      });
      // Strict on both legs: with Patchright's document route off (D40) no document response is
      // buffered by the driver, so a transfer that breaks mid-way fails instead of being saved
      // truncated.
      expect(errorOf(nav)).toMatchObject({ code: 'DOWNLOAD_FAILED' });
      // An `<a download>` click is not a document load either; it sees the real failure too.
      const clicked = await h.call('download_file', {
        session_id: id,
        trigger_selector: '#download-broken',
      });
      expect(errorOf(clicked)).toMatchObject({ code: 'DOWNLOAD_FAILED' });
    });

    it('a download_file trigger that matches nothing reports the click, not the download wait', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/download-page') });
      // Both waits share the timeout; the download wait used to win the race and hide the click.
      const result = await h.call('download_file', {
        session_id: id,
        trigger_selector: '#no-such-trigger',
        timeout: 500,
      });
      expect(errorOf(result)).toMatchObject({ code: 'DOWNLOAD_FAILED' });
      const reason = String(errorOf(result).details?.['reason']);
      expect(reason).toStartWith('could not click "#no-such-trigger": ');
      expect(reason).toContain('Timeout 500ms exceeded');
      expect(reason).not.toContain('waitForEvent');
    });

    it('the real download failure message classifies as DOWNLOAD_FAILED', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/download-page') });
      const page = rawPage(id);
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.click('#download-broken'),
      ]);
      const err = await rejection(() => download.saveAs(join(h.dataDir, 'broken.txt')));
      expect(classifyDriverError(err)?.details).toEqual({ reason: 'canceled' });
    });

    it("a download that outlives the call's timeout is DOWNLOAD_FAILED", async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      const result = await h.call('navigate', {
        session_id: id,
        url: state.fixture.url('/download-stall?ms=8000'),
        timeout: 1500,
      });
      expect(errorOf(result)).toMatchObject({
        code: 'DOWNLOAD_FAILED',
        details: { reason: 'the download did not finish within 1500 ms' },
      });
    });

    it('an evaluate cut short by a navigation is SCRIPT_ERROR and the session lives on, not BROWSER_CRASHED', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      const navigating = "new Promise((r) => { location.href = '/form'; setTimeout(r, 3000); })";
      // The real wording, below the tool layer: the row must match it.
      const err = await rejection(() => rawPage(id).evaluate(navigating));
      expect(classifyDriverError(err, { sessionId: id })?.code).toBe('SCRIPT_ERROR');
      await rawPage(id).waitForURL('**/form');
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      const result = await h.call('evaluate', { session_id: id, expression: navigating });
      expect(errorOf(result)).toMatchObject({
        code: 'SCRIPT_ERROR',
        details: { message: expect.stringContaining('Execution context was destroyed') },
      });
      // The browser is fine: the next calls work.
      await h.callJson('wait_for_url', { session_id: id, url: '**/form' });
      await h.callJson('wait_for_load_state', { session_id: id });
      const after = await h.callJson<{ result: string }>('evaluate', {
        session_id: id,
        expression: 'location.pathname',
      });
      expect(after.result).toBe('/form');
    });

    it('a navigate the page interrupts with a navigation of its own is NAVIGATION_FAILED, not DOWNLOAD_FAILED', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      // The page navigates itself (here: a script the test runs; in real life the site's own), and
      // the agent's navigate starts while that navigation is still in flight. Measured on
      // Patchright 1.63: the goto rejects with `Navigation to "<url>" is interrupted by another
      // navigation to "<url>"`, which reached the agent as DOWNLOAD_FAILED before the fix.
      await rejection(() =>
        rawPage(id).evaluate(
          "new Promise((r) => { location.href = '/form'; setTimeout(r, 3000); })",
        ),
      );
      const home = state.fixture.url('/');
      const result = await h.call('navigate', { session_id: id, url: home });
      if (result.isError === true) {
        expect(errorOf(result)).toMatchObject({
          code: 'NAVIGATION_FAILED',
          details: { url: home, net_error: 'interrupted by another navigation' },
        });
      }
      expect(errorOf(result).code).not.toBe('DOWNLOAD_FAILED');
    });

    it('a call whose tab closes under it is PAGE_CLOSED naming the tab, not BROWSER_CRASHED', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/') });
      const tab = await h.callJson<{ tab_id: string }>('new_tab', {
        session_id: id,
        url: state.fixture.url('/'),
      });
      const page = rawPage(id);
      // No `tab_id`: the active tab, which the site (here: the test) closes mid-wait.
      const waiting = h.call('wait_for_selector', {
        session_id: id,
        selector: '#never',
        timeout: 10_000,
      });
      await Bun.sleep(300);
      await page.close();
      const result = await waiting;
      expect(errorOf(result)).toMatchObject({
        code: 'PAGE_CLOSED',
        details: { tab_id: tab.tab_id },
      });
      // The session is alive: the first tab is active again.
      const info = await h.callJson<{ page_count: number }>('session_info', { session_id: id });
      expect(info.page_count).toBe(1);
    });

    it('an unparseable selector, an unknown key and an empty clip are INVALID_ARGUMENTS on that field, not INTERNAL_ERROR', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/elements') });
      const cases: readonly [string, Record<string, unknown>, string][] = [
        ['click', { selector: 'div[' }, 'selector'],
        ['fill', { selector: '##', value: 'x' }, 'selector'],
        ['type_text', { selector: 'div[', text: 'x' }, 'selector'],
        ['hover', { selector: 'foo=bar' }, 'selector'],
        ['select_option', { selector: 'div[', values: ['a'] }, 'selector'],
        ['press_key', { selector: 'div[', key: 'Enter' }, 'selector'],
        ['scroll', { mode: 'selector', selector: 'div[' }, 'selector'],
        ['wait_for_selector', { selector: 'div[' }, 'selector'],
        ['drag_and_drop', { source_selector: '#text', target_selector: 'div[' }, 'target_selector'],
        ['drag_and_drop', { source_selector: 'div[', target_selector: '#text' }, 'source_selector'],
        ['press_key', { key: 'NoSuchKey' }, 'key'],
        ['press_key', { key: 'NoSuchKey', selector: '#text' }, 'key'],
        ['screenshot', { clip: { x: 0, y: 0, width: 0, height: 10 } }, 'clip.width'],
        ['screenshot', { clip: { x: 100000, y: 100000, width: 10, height: 10 } }, 'clip'],
      ];
      for (const [tool, args, path] of cases) {
        const result = await h.call(tool, { session_id: id, timeout: 1000, ...args });
        expect({ tool, path, error: errorOf(result) }).toMatchObject({
          tool,
          path,
          error: { code: 'INVALID_ARGUMENTS', details: { issues: [{ path }] } },
        });
        expect(textOf(result)).toStartWith(`[INVALID_ARGUMENTS] ${path}: `);
      }
      // The raw wording, so a driver upgrade that rewords it fails here.
      const page = rawPage(id);
      const selectorErr = await rejection(() => page.click('div[', { timeout: 1000 }));
      expect(classifyDriverError(selectorErr, { selector: 'div[' })?.code).toBe(
        'INVALID_ARGUMENTS',
      );
      const keyErr = await rejection(() => page.keyboard.press('NoSuchKey'));
      expect(classifyDriverError(keyErr)?.code).toBe('INVALID_ARGUMENTS');
    });

    it('an upload to a non-file input is UPLOAD_FAILED', async () => {
      const h = state.harness;
      const id = await launch();
      await h.callJson('navigate', { session_id: id, url: state.fixture.url('/elements') });
      const file = join(h.dataDir, 'uploads', 'up.txt');
      await writeFile(file, 'upload');
      const result = await h.call('upload_file', {
        session_id: id,
        selector: '#text',
        paths: [file],
        timeout: 500,
      });
      expect(errorOf(result).code).toBe('UPLOAD_FAILED');
      // An element that is not an <input> at all fails at once with the driver's own reason.
      const handle = await rawPage(id).$('#h');
      const err = await rejection(async () => handle?.setInputFiles(file));
      expect(classifyDriverError(err)?.code).toBe('UPLOAD_FAILED');
    });
  });
}
