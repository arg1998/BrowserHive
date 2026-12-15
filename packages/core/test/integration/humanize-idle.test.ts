/** @module test/integration/humanize-idle — humanize on real Chromium through the MCP stack (D-89, spec 11 §2.7): idle reading between calls as the page sees it (pointer moves, no press, no key, no focus change, notched wheels only upwards, the offset put back before the next tool), the hover and autocomplete guards, no idle with humanize or stealth off or while paused, an operator abort, the wheel approach, typed `fill`, held keys, the approach of `select_option` and `drag_and_drop`, and the guarded reading selection. Idle waiting times are scaled ×0.1 through the test seam. */

import { afterEach, describe, expect, it } from 'bun:test';
import { evaluateMainWorld } from '../../src/infra/browsers/evaluate.ts';
import { notchPx } from '../../src/infra/browsers/humanize/wheel.ts';
import { createPlaywrightPageActions } from '../../src/infra/browsers/page-actions.ts';
import { createSystemClock } from '../../src/infra/clock/system-clock.ts';
import type { ToolHarness } from '../helpers/fake-transport.ts';
import { type FixtureServer, startFixtureServer } from '../helpers/fixture-server.ts';
import { executeTool } from '../helpers/tool-run.ts';
import { createRealHarness } from './mcp-fixture.ts';

interface LogEntry {
  readonly type: string;
  readonly t: number;
  readonly target?: string;
  readonly key?: string;
  readonly dy?: number;
  readonly mode?: number;
  readonly y?: number;
  readonly coalesced?: number;
  readonly text?: string;
}

let h: ToolHarness | undefined;
let fixture: FixtureServer | undefined;
afterEach(async () => {
  await h?.close();
  fixture?.stop();
  h = undefined;
  fixture = undefined;
});

const NOTCH = notchPx();

/** Measurements for the decision log, printed with `BHDEV_MEASURE=1`. */
function measured(message: string): void {
  if (process.env['BHDEV_MEASURE'] === '1') process.stderr.write(`[measured] ${message}\n`);
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function stack(
  options: { stealth?: 'off' | 'standard'; selection?: 'always' | 'never' } = {},
): Promise<{ h: ToolHarness; url: (path: string) => string }> {
  fixture = startFixtureServer();
  const clock = createSystemClock();
  h = await createRealHarness({
    stealth: options.stealth ?? 'standard',
    pageActions: createPlaywrightPageActions({
      clock,
      idle: { timeScale: 0.1, selection: options.selection ?? 'never' },
    }),
  });
  const server = fixture;
  return { h, url: (path) => server.url(path) };
}

/** The session's active page, read directly (no tool call: idle is not held by observing). */
function pageOf(harness: ToolHarness, id: string) {
  const session = harness.services.sessions.peek(id);
  if (session == null) throw new Error('no session');
  return harness.services.sessions.page(session);
}

function readLog(harness: ToolHarness, id: string): Promise<LogEntry[]> {
  return evaluateMainWorld(pageOf(harness, id), true, () => {
    const w = window as unknown as { __log: LogEntry[] };
    return w.__log;
  });
}

function clearLog(harness: ToolHarness, id: string): Promise<number> {
  return evaluateMainWorld(pageOf(harness, id), true, () => {
    (window as unknown as { __log: LogEntry[] }).__log = [];
    return performance.now();
  });
}

function counts(harness: ToolHarness, id: string) {
  return evaluateMainWorld(pageOf(harness, id), true, () => {
    const w = window as unknown as { __counts: { menuEnter: number; loads: number } };
    return { ...w.__counts };
  });
}

/**
 * Makes every frame of a scroll slow, as macOS CI renders them (up to 217 ms apart, measured): a
 * full-page stack of backdrop blurs that takes no input. Measured on Linux: frames 50–80 ms apart
 * and more, and two reads 34 ms apart after a wheel agreed on the offset before it in 18 of 20.
 */
function slowFrames(harness: ToolHarness, id: string): Promise<void> {
  return evaluateMainWorld(pageOf(harness, id), true, () => {
    for (let i = 0; i < 3; i++) {
      const veil = document.createElement('div');
      veil.style.cssText = `position:fixed;inset:${i}px;pointer-events:none;backdrop-filter:blur(80px) saturate(3)`;
      document.body.append(veil);
    }
  });
}

/** The `result` of an `evaluate` tool call (a tool call: idle is held and restored first). */
async function evalTool(harness: ToolHarness, id: string, expression: string): Promise<unknown> {
  const { value } = await executeTool(harness, 'evaluate', { session_id: id, expression });
  return (value as { result: unknown }).result;
}

const of = (log: readonly LogEntry[], type: string) => log.filter((e) => e.type === type);

/**
 * A `scroll` event fires with the frame after its wheel's scroll: up to 86 ms later in 14 traced
 * clicks on macOS CI, whose frames come up to 217 ms apart (measured), so a 100 ms window failed
 * there although every scroll came from a wheel. The window is a bound on frame pacing, not the
 * claim; {@link scrolledOnlyByWheel} checks the claim.
 */
const SCROLL_LAG_MS = 400;

/** Every `scroll` has a `wheel` in the {@link SCROLL_LAG_MS} before it (the failure lists them). */
function noScrollWithoutWheel(log: readonly LogEntry[]): void {
  const wheels = of(log, 'wheel');
  const lags = of(log, 'scroll').map((s) => ({
    t: s.t,
    y: s.y,
    lag:
      s.t - Math.max(Number.NEGATIVE_INFINITY, ...wheels.filter((w) => w.t <= s.t).map((w) => w.t)),
  }));
  measured(`scroll after its wheel: max ${Math.max(0, ...lags.map((l) => l.lag)).toFixed(0)} ms`);
  expect(lags.filter((l) => !(l.lag < SCROLL_LAG_MS))).toEqual([]);
}

/** The page moved exactly as far as its wheels say (±2 px): nothing scrolled it natively. */
function scrolledOnlyByWheel(log: readonly LogEntry[], from: number, to: number): void {
  const wheeled = of(log, 'wheel').reduce((sum, w) => sum + (w.dy ?? 0), 0);
  expect(Math.abs(to - from - wheeled)).toBeLessThanOrEqual(2);
}

/**
 * Waits until idle has wheeled the page away (net ≠ 0), re-arming it with a tool call when an
 * episode passes without a re-read (a re-read is 1 glance in 5). Returns the net, or 0.
 */
async function untilIdleWheeled(harness: ToolHarness, id: string, rounds = 20): Promise<number> {
  for (let round = 0; round < rounds; round++) {
    await clearLog(harness, id);
    for (let i = 0; i < 24; i++) {
      await sleep(250);
      const net = of(await readLog(harness, id), 'wheel').reduce((sum, w) => sum + (w.dy ?? 0), 0);
      if (net !== 0) return net;
    }
    await evalTool(harness, id, '1');
  }
  return 0;
}

async function launchReading(harness: ToolHarness, url: string, humanize = true): Promise<string> {
  const id = await harness.launch({ stealth: true, humanize });
  await executeTool(harness, 'navigate', { session_id: id, url });
  await executeTool(harness, 'scroll', { session_id: id, mode: 'to', x: 0, y: 2_400 });
  // The last `scroll` event of the agent's own scroll arrives a frame later.
  await sleep(300);
  return id;
}

describe('idle reading (real Chromium)', () => {
  it('moves the pointer, wheels only up in notches, presses nothing, and puts the offset back', async () => {
    const { h, url } = await stack();
    const id = await launchReading(h, url('/humanize'));
    const before = await counts(h, id);
    const offset = Number(await evalTool(h, id, 'scrollY'));
    expect(Math.abs(offset - 2_400)).toBeLessThanOrEqual(2);
    await clearLog(h, id);
    await sleep(9_000);
    const log = await readLog(h, id);
    const moves = of(log, 'mousemove');
    expect(moves.length).toBeGreaterThan(0);
    for (const type of [
      'mousedown',
      'mouseup',
      'click',
      'keydown',
      'keyup',
      'selectionchange',
      'focusin',
      'focusout',
    ]) {
      expect(of(log, type)).toEqual([]);
    }
    expect((await counts(h, id)).menuEnter).toBe(before.menuEnter);
    expect((await counts(h, id)).loads).toBe(before.loads);
    // Notched wheels, never below where idle found the page.
    let net = 0;
    for (const w of of(log, 'wheel')) {
      expect(Math.abs(w.dy ?? 0)).toBeLessThanOrEqual(NOTCH);
      expect(w.mode).toBe(0);
      net += w.dy ?? 0;
      expect(net).toBeLessThanOrEqual(0);
    }
    noScrollWithoutWheel(log);
    // The next tool sees the offset the agent left (±2 px), nothing focused, nothing selected.
    const state = (await evalTool(
      h,
      id,
      '({ y: scrollY, active: document.activeElement.localName, sel: String(getSelection()) })',
    )) as { y: number; active: string; sel: string };
    expect(Math.abs(state.y - offset)).toBeLessThanOrEqual(2);
    expect(state.active).toBe('body');
    expect(state.sel).toBe('');
    const rate = moves.length / 9;
    measured(
      `idle mousemove ${moves.length} in 9 s (${rate.toFixed(1)}/s), wheels ${of(log, 'wheel').length}, coalesced max ${Math.max(1, ...of(log, 'pointermove').map((p) => p.coalesced ?? 1))}`,
    );
  }, 60_000);

  it('after hover the menu stays open: micro-moves only inside it, no wheel', async () => {
    const { h, url } = await stack();
    const id = await launchReading(h, url('/humanize'));
    await executeTool(h, 'scroll', { session_id: id, mode: 'to', x: 0, y: 0 });
    await executeTool(h, 'hover', { session_id: id, selector: '#menu' });
    const entered = (await counts(h, id)).menuEnter;
    await clearLog(h, id);
    await sleep(5_000);
    const log = await readLog(h, id);
    expect(of(log, 'wheel')).toEqual([]);
    const open = await evaluateMainWorld(
      pageOf(h, id),
      true,
      () => getComputedStyle(document.getElementById('menu-list') as Element).display,
    );
    expect(open).toBe('block');
    // The hover is still the agent's: entered once, never left.
    expect((await counts(h, id)).menuEnter).toBe(entered);
    expect(of(log, 'mousemove').length).toBeGreaterThan(0);
  }, 60_000);

  it('with a field focused and its list open: no wheel, the list stays, the focus stays', async () => {
    const { h, url } = await stack();
    const id = await launchReading(h, url('/humanize'));
    await executeTool(h, 'click', { session_id: id, selector: '#auto' });
    await clearLog(h, id);
    await sleep(5_000);
    const log = await readLog(h, id);
    expect(of(log, 'wheel')).toEqual([]);
    expect(of(log, 'focusout')).toEqual([]);
    const state = await evaluateMainWorld(pageOf(h, id), true, () => ({
      active: document.activeElement?.id,
      hidden: (document.getElementById('auto-list') as HTMLElement).hidden,
    }));
    expect(state).toEqual({ active: 'auto', hidden: false });
  }, 60_000);

  it('sends nothing with humanize off, with stealth off, or while the session is paused', async () => {
    const { h, url } = await stack();
    const plain = await launchReading(h, url('/humanize'), false);
    await clearLog(h, plain);
    await sleep(4_000);
    const plainLog = await readLog(h, plain);
    expect(plainLog).toEqual([]);
    const human = await launchReading(h, url('/humanize'));
    h.services.sessions.lease.pause(human, Date.now(), 'attention');
    await sleep(3_000);
    await clearLog(h, human);
    await sleep(4_000);
    const paused = await readLog(h, human);
    expect(paused).toEqual([]);
  }, 60_000);

  it('stealth off: humanize is off, so no idle', async () => {
    const { h, url } = await stack({ stealth: 'off' });
    const id = await h.launch({ humanize: true });
    await executeTool(h, 'navigate', { session_id: id, url: url('/humanize') });
    await clearLog(h, id);
    await sleep(4_000);
    expect(await readLog(h, id)).toEqual([]);
  }, 60_000);

  it('when idle left the page scrolled, the next tool finds it back at the offset (±2 px)', async () => {
    const { h, url } = await stack();
    const id = await launchReading(h, url('/humanize'));
    const offset = Number(await evalTool(h, id, 'scrollY'));
    const net = await untilIdleWheeled(h, id);
    expect(net).toBeLessThan(0);
    const started = performance.now();
    const y = Number(await evalTool(h, id, 'scrollY'));
    const took = performance.now() - started;
    expect(Math.abs(y - offset)).toBeLessThanOrEqual(2);
    noScrollWithoutWheel(await readLog(h, id));
    measured(
      `restore: idle net ${net} px, back to ${y} (want ${offset}), tool call took ${took.toFixed(0)} ms`,
    );
  }, 180_000);

  it('on a page that renders slowly, the restore still puts the offset back (±2 px, macOS CI)', async () => {
    const { h, url } = await stack();
    const id = await launchReading(h, url('/humanize'));
    await slowFrames(h, id);
    const offset = Number(await evalTool(h, id, 'scrollY'));
    const net = await untilIdleWheeled(h, id);
    expect(net).toBeLessThan(0);
    const y = Number(await evalTool(h, id, 'scrollY'));
    // Read again after the page rendered everything sent: no notch was still on its way.
    await sleep(500);
    const later = Number(await evalTool(h, id, 'scrollY'));
    expect(Math.abs(y - offset)).toBeLessThanOrEqual(2);
    expect(Math.abs(later - offset)).toBeLessThanOrEqual(2);
  }, 180_000);

  it('a modal that takes over scrolling is never wheeled by the restore', async () => {
    const { h, url } = await stack();
    const id = await launchReading(h, url('/humanize'));
    const net = await untilIdleWheeled(h, id);
    expect(net).not.toBe(0);
    // The page opens a modal: the document stops scrolling, the modal's panel scrolls instead.
    await evaluateMainWorld(pageOf(h, id), true, () => {
      document.documentElement.style.overflow = 'hidden';
      const modal = document.createElement('div');
      modal.id = 'modal';
      modal.style.cssText = 'position:fixed;inset:0;overflow:auto;background:#fff';
      modal.innerHTML = '<div style="height:8000px">modal content</div>';
      document.body.append(modal);
    });
    await evalTool(h, id, '1');
    const modalTop = await evaluateMainWorld(
      pageOf(h, id),
      true,
      () => (document.getElementById('modal') as HTMLElement).scrollTop,
    );
    expect(modalTop).toBe(0);
  }, 180_000);

  it('an operator input aborts idle: nothing is put back afterwards', async () => {
    const { h, url } = await stack();
    const id = await launchReading(h, url('/humanize'));
    const net = await untilIdleWheeled(h, id);
    expect(net).not.toBe(0);
    h.services.pageActions.idleAbort(id);
    await sleep(600);
    const mark = await clearLog(h, id);
    await evalTool(h, id, '1');
    expect(of(await readLog(h, id), 'wheel').filter((w) => w.t >= mark)).toEqual([]);
  }, 180_000);
});

describe('humanized tools (real Chromium)', () => {
  it('never presses on what covers the target: a hover list opened over it is stepped off first', async () => {
    const { h, url } = await stack();
    const id = await h.launch({ stealth: true, humanize: true });
    await executeTool(h, 'navigate', { session_id: id, url: url('/humanize') });
    for (let round = 0; round < 3; round++) {
      await evaluateMainWorld(pageOf(h, id), true, () => {
        location.hash = '';
        (document.getElementById('under') as HTMLElement).textContent = 'Under';
      });
      // The list opens over the button and stays open while the pointer is on it.
      await executeTool(h, 'hover', { session_id: id, selector: '#trap-trigger' });
      await clearLog(h, id);
      await executeTool(h, 'click', { session_id: id, selector: '#under' });
      const log = await readLog(h, id);
      expect(of(log, 'mousedown').map((e) => e.target)).toEqual(['button#under']);
      const state = await evaluateMainWorld(pageOf(h, id), true, () => ({
        hash: location.hash,
        text: document.getElementById('under')?.textContent,
      }));
      expect(state).toEqual({ hash: '', text: 'under clicked' });
    }
  }, 120_000);

  it('a click far below wheels the target into view in notches, then presses', async () => {
    const { h, url } = await stack();
    const id = await h.launch({ stealth: true, humanize: true });
    await executeTool(h, 'navigate', { session_id: id, url: url('/humanize') });
    await clearLog(h, id);
    await executeTool(h, 'click', { session_id: id, selector: '#far' });
    const log = await readLog(h, id);
    const wheels = of(log, 'wheel');
    const down = of(log, 'mousedown').at(-1);
    expect(wheels.length).toBeGreaterThan(3);
    expect(down?.target).toBe('button#far');
    expect(wheels.every((w) => w.t < (down?.t ?? 0))).toBe(true);
    for (const w of wheels.slice(0, -1)) expect(Math.abs(w.dy ?? 0)).toBe(NOTCH);
    noScrollWithoutWheel(log);
    const after = await evaluateMainWorld(pageOf(h, id), true, () => ({
      text: document.getElementById('far')?.textContent,
      y: scrollY,
    }));
    scrolledOnlyByWheel(log, 0, after.y);
    expect(after.text).toBe('far clicked');
  }, 60_000);

  it('on a page that renders slowly, a wheeled-in click lands on its target (macOS CI)', async () => {
    // macOS CI: a wheel's scroll reached the page's reads only with the next (late) frame, so two
    // reads 34 ms apart agreed on a box one notch stale and the press hit the element above.
    const { h, url } = await stack();
    const id = await h.launch({ stealth: true, humanize: true });
    for (const [selector, from] of [
      ['#far', 0],
      ['#auto', 2_400],
    ] as const) {
      await executeTool(h, 'navigate', { session_id: id, url: url('/humanize') });
      await evaluateMainWorld(pageOf(h, id), true, (y: number) => scrollTo(0, y), from);
      await slowFrames(h, id);
      await sleep(400);
      await clearLog(h, id);
      await executeTool(h, 'click', { session_id: id, selector });
      const log = await readLog(h, id);
      expect(of(log, 'wheel').length).toBeGreaterThan(3);
      expect(of(log, 'mousedown').map((e) => e.target)).toEqual([
        selector === '#far' ? 'button#far' : 'input#auto',
      ]);
      noScrollWithoutWheel(log);
    }
  }, 120_000);

  it('fill types a text field with held keys; a date field stays native', async () => {
    const { h, url } = await stack();
    const id = await h.launch({ stealth: true, humanize: true });
    await executeTool(h, 'navigate', { session_id: id, url: url('/humanize') });
    await clearLog(h, id);
    await executeTool(h, 'fill', { session_id: id, selector: '#name', value: 'new words' });
    const log = await readLog(h, id);
    expect(
      await evaluateMainWorld(
        pageOf(h, id),
        true,
        () => (document.getElementById('name') as HTMLInputElement).value,
      ),
    ).toBe('new words');
    const downs = of(log, 'keydown').filter((e) => e.target === 'input#name');
    const ups = of(log, 'keyup').filter((e) => e.target === 'input#name');
    expect(downs.length).toBeGreaterThanOrEqual('new words'.length);
    const holds: number[] = [];
    for (const d of downs) {
      const up = ups.find((u) => u.key === d.key && u.t >= d.t);
      if (up !== undefined) holds.push(up.t - d.t);
    }
    expect(holds.length).toBeGreaterThan(5);
    expect(Math.min(...holds)).toBeGreaterThanOrEqual(35);
    expect(of(log, 'mousedown').at(-1)?.target).toBe('input#name');
    measured(
      `fill key holds ms: min ${Math.min(...holds).toFixed(0)} median ${holds.sort((a, b) => a - b)[Math.floor(holds.length / 2)]?.toFixed(0)}`,
    );
    await clearLog(h, id);
    await executeTool(h, 'fill', { session_id: id, selector: '#when', value: '2026-12-15' });
    const native = await readLog(h, id);
    expect(of(native, 'keydown')).toEqual([]);
    expect(of(native, 'input').length).toBe(1);
  }, 60_000);

  it('fill stays native where typing would differ: no Enter from a line break, no silent non-number', async () => {
    const { h, url } = await stack();
    const id = await h.launch({ stealth: true, humanize: true });
    await executeTool(h, 'navigate', { session_id: id, url: url('/humanize') });
    await clearLog(h, id);
    await executeTool(h, 'fill', { session_id: id, selector: '#line', value: 'hello\nworld' });
    const state = await evaluateMainWorld(pageOf(h, id), true, () => ({
      path: location.pathname,
      value: (document.getElementById('line') as HTMLInputElement).value,
    }));
    expect(state.path).toBe('/humanize');
    expect(state.value).toMatch(/^hello ?world$/);
    expect(of(await readLog(h, id), 'keydown')).toEqual([]);
    const refused = await h.call('fill', {
      session_id: id,
      selector: '#num',
      value: 'abc',
      timeout: 2_000,
    });
    expect(refused.isError).toBe(true);
  }, 60_000);

  it('press_key holds the key; select_option and drag_and_drop approach with the pointer first', async () => {
    const { h, url } = await stack();
    const id = await h.launch({ stealth: true, humanize: true });
    await executeTool(h, 'navigate', { session_id: id, url: url('/humanize') });
    await clearLog(h, id);
    await executeTool(h, 'press_key', { session_id: id, selector: '#auto', key: 'a' });
    let log = await readLog(h, id);
    const down = of(log, 'keydown')[0];
    const up = of(log, 'keyup')[0];
    expect((up?.t ?? 0) - (down?.t ?? 0)).toBeGreaterThanOrEqual(35);
    await clearLog(h, id);
    await executeTool(h, 'select_option', { session_id: id, selector: '#pick', values: ['b'] });
    log = await readLog(h, id);
    const change = of(log, 'change')[0];
    expect(of(log, 'mousemove').filter((m) => m.t < (change?.t ?? 0)).length).toBeGreaterThan(3);
    expect(of(log, 'mousedown')).toEqual([]);
    await clearLog(h, id);
    await executeTool(h, 'drag_and_drop', {
      session_id: id,
      source_selector: '#src',
      target_selector: '#dst',
    });
    log = await readLog(h, id);
    const start = of(log, 'mousedown')[0];
    expect(of(log, 'mousemove').filter((m) => m.t < (start?.t ?? 0)).length).toBeGreaterThan(3);
    expect(
      await evaluateMainWorld(
        pageOf(h, id),
        true,
        () => document.getElementById('dst')?.textContent,
      ),
    ).toBe('dropped');
  }, 60_000);
});

describe('reading selection (real Chromium, forced on through the test seam)', () => {
  it('a reading selection presses only the paragraph, moves no focus, and is cleared before the next tool', async () => {
    const { h, url } = await stack({ selection: 'always' });
    const id = await launchReading(h, url('/humanize'));
    await clearLog(h, id);
    // Wait for the whole selection (press, drag, release) by its events, not a time window: slow
    // runners stretch every step.
    let log: LogEntry[] = [];
    for (let i = 0; i < 240 && of(log, 'mouseup').length === 0; i++) {
      await sleep(250);
      log = await readLog(h, id);
    }
    expect(of(log, 'mouseup').length).toBeGreaterThan(0);
    // The selection as it stands once released (read directly, not through a tool).
    const selected = await evaluateMainWorld(pageOf(h, id), true, () => String(getSelection()));
    log = await readLog(h, id);
    const downs = of(log, 'mousedown');
    expect(downs).toHaveLength(1);
    const target = downs[0]?.target ?? '';
    expect(target).toMatch(/^p#p\d+$/);
    const clicks = of(log, 'click');
    expect(clicks.every((c) => c.target === target)).toBe(true);
    expect(of(log, 'focusin')).toEqual([]);
    expect(of(log, 'focusout')).toEqual([]);
    expect(of(log, 'keydown')).toEqual([]);
    // Under CPU load the drag sometimes extends nothing (measured: 3 in 34 runs on 2 loaded cores,
    // the moves arrive and the caret stays collapsed), so how much was selected is measured, not
    // asserted; what the page saw of the press, and the clear, are asserted every time.
    expect(of(log, 'selectionchange').length).toBeGreaterThan(0);
    measured(
      `selection: mousedown ${target}, click on ${clicks.map((c) => c.target).join(',') || 'none'}, ${of(log, 'selectionchange').length} selectionchange, focusin ${of(log, 'focusin').length}, text "${selected.slice(0, 60)}"`,
    );
    const mark = await clearLog(h, id);
    const after = await evalTool(
      h,
      id,
      '({ sel: String(getSelection()), active: document.activeElement.localName })',
    );
    expect(after).toEqual({ sel: '', active: 'body' });
    const restoreLog = (await readLog(h, id)).filter((e) => e.t >= mark);
    expect(of(restoreLog, 'mousedown')).toEqual([]);
    expect(of(restoreLog, 'click')).toEqual([]);
  }, 120_000);
});
