/** @module infra/browsers/humanize/idle-driver.test — the idle state machine on a fake clock (D-89): start delay, hold stops and restores before the call, shared holds, re-arm, abort without restore, navigation skips the restore, the cap, eligibility, bounded driver calls, one hand per host, and the guarded reading selection. */

import { describe, expect, it } from 'bun:test';
import { FakeClock } from '../../../../test/helpers/fake-clock.ts';
import { CursorTracker } from './cursor.ts';
import { IdleController, type IdleNext, type IdlePage } from './idle-driver.ts';
import type { IdleView, PageScriptArg } from './page-script.ts';
import { type Rng, seededRng } from './rng.ts';

interface FakeIdlePage extends IdlePage {
  readonly log: string[];
  scrollY: number;
  documentKey: string;
  /** Answer of `probe-selection`. */
  probe: boolean;
  /** When set, every `mouse.move` hangs forever. */
  hang: boolean;
  /** A modal locked the document: its own scroller is the main one now. */
  modal: boolean;
  modalY: number;
  /** When set, every `mouse.wheel` hangs (and lands anyway). */
  wheelHang: boolean;
  closed: boolean;
  /**
   * Slow frames (macOS CI): a wheel's scroll shows in the page's reads only after the page renders
   * a frame, on a `frames` script or once `frameMs` passed since the wheel.
   */
  lag: { frameMs: number; pending: number; since: number; now: () => number } | null;
}

function fakePage(): FakeIdlePage {
  const page: FakeIdlePage = {
    log: [],
    scrollY: 2_000,
    documentKey: 'doc-1',
    probe: true,
    hang: false,
    modal: false,
    modalY: 0,
    wheelHang: false,
    closed: false,
    lag: null,
    mouse: {
      move: async () => {
        page.log.push('move');
        if (page.hang) await new Promise(() => undefined);
      },
      wheel: async (_dx: number, dy: number) => {
        page.log.push(`wheel:${dy}`);
        if (page.modal) page.modalY = Math.max(0, page.modalY + dy);
        else if (page.lag !== null) {
          if (page.lag.pending === 0) page.lag.since = page.lag.now();
          page.lag.pending += dy;
        } else page.scrollY = Math.max(0, page.scrollY + dy);
        if (page.wheelHang) await new Promise(() => undefined);
      },
      down: async () => {
        page.log.push('down');
      },
      up: async () => {
        page.log.push('up');
      },
    },
    viewportSize: () => ({ width: 1280, height: 800 }),
    isClosed: () => page.closed,
  };
  return page;
}

function viewOf(page: FakeIdlePage): IdleView {
  const line = (y: number) => ({ x: 100, y, w: 600, h: 20, main: true, selectable: true });
  return {
    ready: true,
    visible: true,
    focused: true,
    calm: true,
    activeIsBody: true,
    selectionEmpty: true,
    documentKey: page.documentKey,
    viewport: { width: 1280, height: 800 },
    scroll: page.modal
      ? { target: 'element', key: 'el1', x: 0, y: page.modalY }
      : { target: 'window', key: 'window', x: 0, y: page.scrollY },
    lines: [line(100), line(220), line(340), line(460)],
    pointerBox: { x: 100, y: 100, w: 200, h: 40 },
  };
}

function evaluate(page: IdlePage, expression: string): Promise<unknown> {
  const fake = page as FakeIdlePage;
  const arg = JSON.parse(expression.slice(expression.lastIndexOf(')(') + 2, -1)) as PageScriptArg;
  fake.log.push(`script:${arg.op}`);
  const lag = fake.lag;
  if (lag !== null && (arg.op === 'frames' || lag.now() - lag.since >= lag.frameMs)) {
    fake.scrollY = Math.max(0, fake.scrollY + lag.pending);
    lag.pending = 0;
  }
  if (arg.op === 'view') return Promise.resolve(viewOf(fake));
  if (arg.op === 'probe-selection') return Promise.resolve(fake.probe);
  if (arg.op === 'wheel-point') return Promise.resolve({ point: arg.pointer });
  return Promise.resolve(true);
}

function setup(seed = 'idle', rng?: Rng, selection?: 'always' | 'never') {
  const clock = new FakeClock(0);
  const states = new Map<string, { rng: Rng; tracker: CursorTracker }>();
  const controller = new IdleController({
    now: () => clock.now(),
    sleep: (ms, signal) => clock.sleep(ms, signal),
    stateOf: (id) => {
      let state = states.get(id);
      if (state === undefined) {
        state = { rng: rng ?? seededRng(`${seed}:${id}`), tracker: new CursorTracker() };
        states.set(id, state);
      }
      return state;
    },
    evaluateIsolated: evaluate,
    notch: 120,
    ...(selection !== undefined && { selection }),
  });
  return { clock, controller };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};

async function pass(clock: FakeClock, ms: number, step = 10): Promise<void> {
  for (let t = 0; t < ms; t += step) {
    await clock.advance(step);
    await flush();
  }
}

/** A call settles on a fresh session: its hold, then its release (every release pairs a hold). */
function begin(controller: IdleController, id: string, key: string, n: IdleNext | null): void {
  void controller.hold(id, key);
  controller.release(id, key, n);
}

const next = (page: IdlePage, over: Partial<IdleNext> = {}): IdleNext => ({
  page,
  lastTool: 'navigate',
  pressSafe: false,
  eligible: () => true,
  windowFree: async () => true,
  ...over,
});

const inputs = (page: FakeIdlePage): string[] => page.log.filter((e) => !e.startsWith('script:'));

/** Holds while the clock moves (a restore paces its notches and waits for the scroll to land). */
async function holdPassing(
  clock: FakeClock,
  controller: IdleController,
  id: string,
  key = id,
): Promise<void> {
  let done = false;
  const hold = controller.hold(id, key).then(() => {
    done = true;
  });
  for (let i = 0; i < 400 && !done; i++) await pass(clock, 10);
  await hold;
}

/** Runs idle until it wheeled the page away from where it found it (net ≠ 0). */
async function untilWheeledAway(
  clock: FakeClock,
  page: FakeIdlePage,
  start: number,
): Promise<void> {
  for (let i = 0; i < 4_000 && page.scrollY === start; i++) await pass(clock, 50);
  if (page.scrollY === start) throw new Error('idle never wheeled away');
}

describe('IdleController', () => {
  it('starts only after the start delay, then moves the pointer without pressing anything', async () => {
    const { clock, controller } = setup();
    const page = fakePage();
    begin(controller, 's1', 's1', next(page));
    await pass(clock, 390);
    expect(inputs(page)).toEqual([]);
    await pass(clock, 15_000, 50);
    expect(inputs(page).filter((e) => e === 'move').length).toBeGreaterThan(5);
    expect(inputs(page)).not.toContain('down');
    expect(inputs(page)).not.toContain('up');
    controller.forget('s1');
  });

  it('a hold stops the glance, wheels the page back, and resolves only after the restore', async () => {
    const { clock, controller } = setup('restore');
    const page = fakePage();
    begin(controller, 's1', 's1', next(page));
    await untilWheeledAway(clock, page, 2_000);
    // Keep the clock moving while the hold restores (the restore paces its notches).
    let held = false;
    const hold = controller.hold('s1', 's1').then(() => {
      held = true;
    });
    for (let i = 0; i < 200 && !held; i++) await pass(clock, 10);
    await hold;
    expect(Math.abs(page.scrollY - 2_000)).toBeLessThanOrEqual(2);
    const at = page.log.length;
    await pass(clock, 30_000, 100);
    expect(page.log.length).toBe(at);
    expect(controller.active('s1')).toBe(false);
    controller.forget('s1');
  });

  it('a restore reads the offset after the page rendered its wheels: slow frames put it back exactly (macOS CI)', async () => {
    // Measured on macOS CI: frames up to 217 ms apart; two reads 34 ms apart agreed on the offset
    // before the last notch landed, and the restore left the page off by a notch.
    const { clock, controller } = setup('restore');
    const page = fakePage();
    page.lag = { frameMs: 250, pending: 0, since: 0, now: () => clock.now() };
    begin(controller, 's1', 's1', next(page));
    const lag = page.lag;
    for (let i = 0; i < 4_000 && page.scrollY + lag.pending === 2_000; i++) await pass(clock, 50);
    expect(page.scrollY + lag.pending).not.toBe(2_000);
    await holdPassing(clock, controller, 's1');
    // Where the page ends once everything sent has rendered.
    expect(Math.abs(page.scrollY + lag.pending - 2_000)).toBeLessThanOrEqual(2);
    controller.forget('s1');
  });

  it('concurrent holds share one stop; idle re-arms only after the last release', async () => {
    const { clock, controller } = setup('shared');
    const page = fakePage();
    begin(controller, 's1', 's1', next(page));
    await pass(clock, 6_000, 50);
    const a = controller.hold('s1', 's1');
    const b = controller.hold('s1', 's1');
    expect(a).toBe(b);
    await pass(clock, 2_000);
    await a;
    controller.release('s1', 's1', next(page));
    expect(controller.active('s1')).toBe(false);
    controller.release('s1', 's1', next(page));
    expect(controller.active('s1')).toBe(true);
    controller.forget('s1');
  });

  it('release with no next stays off', async () => {
    const { clock, controller } = setup();
    const page = fakePage();
    await controller.hold('s1', 's1');
    controller.release('s1', 's1', null);
    await pass(clock, 20_000, 100);
    expect(page.log).toEqual([]);
    expect(controller.active('s1')).toBe(false);
  });

  it('an operator abort stops idle and puts nothing back', async () => {
    const { clock, controller } = setup('abort');
    const page = fakePage();
    begin(controller, 's1', 's1', next(page));
    await untilWheeledAway(clock, page, 2_000);
    const moved = page.scrollY;
    controller.abort('s1');
    await pass(clock, 100);
    const at = inputs(page).length;
    await holdPassing(clock, controller, 's1');
    await pass(clock, 3_000);
    expect(inputs(page).length).toBe(at);
    expect(page.scrollY).toBe(moved);
  });

  it('a page that navigated meanwhile is not wheeled back', async () => {
    const { clock, controller } = setup('nav');
    const page = fakePage();
    begin(controller, 's1', 's1', next(page));
    await untilWheeledAway(clock, page, 2_000);
    const glancing = page.scrollY;
    // Let the glance in flight settle first.
    await holdPassing(clock, controller, 's1');
    controller.release('s1', 's1', next(page));
    await untilWheeledAway(clock, page, page.scrollY);
    page.documentKey = 'doc-2';
    const before = page.scrollY;
    await holdPassing(clock, controller, 's1');
    expect(page.scrollY).toBe(before);
    expect(glancing).not.toBe(2_000);
  });

  it('sends nothing after the active cap', async () => {
    const { clock, controller } = setup('cap');
    const page = fakePage();
    begin(controller, 's1', 's1', next(page));
    await pass(clock, 130_000, 200);
    const at = page.log.length;
    await pass(clock, 60_000, 500);
    expect(page.log.length).toBe(at);
    expect(controller.active('s1')).toBe(false);
  });

  it('does nothing while not eligible, and stops when a page closes', async () => {
    const { clock, controller } = setup();
    const page = fakePage();
    begin(controller, 's1', 's1', next(page, { eligible: () => false }));
    await pass(clock, 10_000, 100);
    expect(inputs(page)).toEqual([]);
    const closing = fakePage();
    closing.closed = true;
    begin(controller, 's2', 's2', next(closing));
    await pass(clock, 10_000, 100);
    expect(closing.log).toEqual([]);
  });

  it('a driver call over 1 s ends the episode', async () => {
    const { clock, controller } = setup('hang');
    const page = fakePage();
    page.hang = true;
    begin(controller, 's1', 's1', next(page));
    for (let i = 0; i < 2_000 && !page.log.includes('move'); i++) await pass(clock, 50);
    expect(page.log).toContain('move');
    await pass(clock, 1_100, 50);
    expect(controller.active('s1')).toBe(false);
    const at = page.log.length;
    await pass(clock, 20_000, 200);
    expect(page.log.length).toBe(at);
  });

  it('one hand per host: no glance while another session of the host is in a call', async () => {
    const { clock, controller } = setup('host');
    const a = fakePage();
    await controller.hold('b', 'tpl');
    await controller.hold('a', 'tpl');
    controller.release('a', 'tpl', next(a));
    await pass(clock, 15_000, 100);
    expect(inputs(a)).toEqual([]);
    controller.release('b', 'tpl', null);
    await pass(clock, 20_000, 100);
    expect(inputs(a).length).toBeGreaterThan(0);
    controller.forget('a');
  });

  it('never selects while IDLE_SELECTION_ENABLED is off, even where a press is safe', async () => {
    for (let i = 0; i < 4; i++) {
      const { clock, controller } = setup(`off${i}`);
      const page = fakePage();
      begin(controller, 's1', 's1', next(page, { pressSafe: true }));
      await pass(clock, 130_000, 250);
      expect(page.log).not.toContain('down');
      expect(page.log).not.toContain('script:probe-selection');
    }
  });

  it('never presses when a press is not safe (headed, template)', async () => {
    for (let i = 0; i < 6; i++) {
      const { clock, controller } = setup(`nopress${i}`, undefined, 'always');
      const page = fakePage();
      begin(controller, 's1', 's1', next(page, { pressSafe: false }));
      await pass(clock, 130_000, 250);
      expect(page.log).not.toContain('down');
      expect(page.log).not.toContain('script:probe-selection');
    }
  });

  it('a reading selection: checked in the page first, pressed, dragged, released, cleared before the next call', async () => {
    let selections = 0;
    for (let i = 0; i < 40 && selections === 0; i++) {
      const { clock, controller } = setup(`sel${i}`, undefined, 'always');
      const page = fakePage();
      begin(controller, 's1', 's1', next(page, { pressSafe: true }));
      await pass(clock, 130_000, 250);
      const down = page.log.indexOf('down');
      if (down < 0) continue;
      selections++;
      expect(page.log.lastIndexOf('script:probe-selection', down)).toBeGreaterThan(-1);
      expect(page.log.filter((e) => e === 'down')).toHaveLength(1);
      const up = page.log.indexOf('up');
      expect(up).toBeGreaterThan(down);
      expect(page.log.slice(down + 1, up).filter((e) => e === 'move').length).toBeGreaterThan(0);
      await holdPassing(clock, controller, 's1');
      expect(page.log.slice(up)).toContain('script:clear-selection');
    }
    expect(selections).toBe(1);
  });

  it('a selection whose page check fails is not pressed', async () => {
    let probes = 0;
    for (let i = 0; i < 40 && probes === 0; i++) {
      const { clock, controller } = setup(`sel${i}`, undefined, 'always');
      const page = fakePage();
      page.probe = false;
      begin(controller, 's1', 's1', next(page, { pressSafe: true }));
      await pass(clock, 130_000, 250);
      if (!page.log.includes('script:probe-selection')) continue;
      probes++;
      expect(page.log).not.toContain('down');
    }
    expect(probes).toBe(1);
  });

  it('a release after the session was forgotten still frees the host (no leak)', async () => {
    const { clock, controller } = setup('leak');
    await controller.hold('b', 'tpl');
    controller.forget('b');
    controller.release('b', 'tpl', null);
    const a = fakePage();
    await controller.hold('a', 'tpl');
    controller.release('a', 'tpl', next(a));
    await pass(clock, 20_000, 100);
    expect(inputs(a).length).toBeGreaterThan(0);
    controller.forget('a');
  });

  it('does not restore when the main scroller changed (a modal locked the document)', async () => {
    const { clock, controller } = setup('modal');
    const page = fakePage();
    begin(controller, 's1', 's1', next(page));
    await untilWheeledAway(clock, page, 2_000);
    // Let the glance settle, then a modal takes over scrolling.
    page.modal = true;
    const docY = page.scrollY;
    await holdPassing(clock, controller, 's1');
    expect(page.modalY).toBe(0);
    expect(page.scrollY).toBe(docY);
  });

  it('a wheel whose call timed out is still counted and put back', async () => {
    const { clock, controller } = setup('wheelhang');
    const page = fakePage();
    page.wheelHang = true;
    begin(controller, 's1', 's1', next(page));
    for (let i = 0; i < 4_000 && page.scrollY === 2_000; i++) await pass(clock, 50);
    expect(page.scrollY).toBeLessThan(2_000);
    await pass(clock, 1_100, 50);
    expect(controller.active('s1')).toBe(false);
    page.wheelHang = false;
    await holdPassing(clock, controller, 's1');
    expect(Math.abs(page.scrollY - 2_000)).toBeLessThanOrEqual(2);
  });

  it('a call right after an operator abort waits for the step in flight', async () => {
    const { clock, controller } = setup('drain');
    const page = fakePage();
    begin(controller, 's1', 's1', next(page));
    for (let i = 0; i < 2_000 && !page.log.includes('move'); i++) await pass(clock, 10);
    page.hang = true;
    for (let i = 0; i < 200 && page.log.filter((e) => e === 'move').length < 2; i++)
      await pass(clock, 10);
    controller.abort('s1');
    let held = false;
    const hold = controller.hold('s1', 's1').then(() => {
      held = true;
    });
    await flush();
    expect(held).toBe(false);
    await pass(clock, 1_100, 50);
    await hold;
    expect(held).toBe(true);
  });
});
