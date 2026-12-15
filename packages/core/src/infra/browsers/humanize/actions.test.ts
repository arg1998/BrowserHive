/** @module infra/browsers/humanize/actions.test — humanClick/hover/type/scroll policy: budgets and native fallbacks. */

import { describe, expect, it } from 'bun:test';
import {
  type ActionPage,
  BUDGET_FRACTION,
  estimateTypingMs,
  fillStaysNative,
  humanClick,
  humanFill,
  humanHover,
  humanScroll,
  humanType,
  MAX_HUMANIZED_CHARS,
  POINTER_ESTIMATE_MS,
  TYPED_INPUT_TYPES,
} from './actions.ts';
import { APPROACH_GRACE_MS, bringIntoView, inView, SCROLL_SETTLE } from './approach.ts';
import type { BoundingBox } from './cursor.ts';
import { CursorTracker } from './cursor.ts';
import { FRAME_SETTLE } from './page-script.ts';
import { MOVED_PX } from './press-target.ts';
import { seededRng } from './rng.ts';
import { notchPx } from './wheel.ts';

/** A fake page whose locator resolves to `box` (or throws when `null`). */
function fakePage(box: BoundingBox | null) {
  const events: string[] = [];
  const typed: string[] = [];
  const page: ActionPage = {
    viewportSize: () => ({ width: 1280, height: 800 }),
    mouse: {
      move: async () => {
        events.push('move');
      },
      down: async () => {
        events.push('down');
      },
      up: async () => {
        events.push('up');
      },
      wheel: async (_dx, dy) => {
        events.push(`wheel:${dy}`);
      },
    },
    keyboard: {
      type: async (text) => {
        typed.push(text);
      },
      press: async (key) => {
        events.push(`press:${key}`);
      },
      down: async (key) => {
        events.push(`kdown:${key}`);
      },
      up: async (key) => {
        events.push(`kup:${key}`);
      },
    },
    locator: () => ({
      first: () => ({
        waitFor: async () => {
          if (box === null) throw new Error('element is not visible');
        },
        scrollIntoViewIfNeeded: async () => {
          if (box === null) throw new Error('element is not visible');
        },
        boundingBox: async () => box,
        // Only the press check runs in the page here: every point hits the target.
        evaluate: async <R>(fn: { name: string }) => {
          if (fn.name !== 'pressProbe') throw new Error(`unexpected page call ${fn.name}`);
          return { ok: true, free: null, cover: null } as R;
        },
      }),
    }),
  };
  return { page, events, typed };
}

const noSleep = async (): Promise<void> => undefined;
const BOX: BoundingBox = { x: 100, y: 100, width: 200, height: 40 };

describe('policy constants (spec 02 §7)', () => {
  it('pins the values', () => {
    expect(MAX_HUMANIZED_CHARS).toBe(400);
    expect(BUDGET_FRACTION).toBe(0.6);
    expect(POINTER_ESTIMATE_MS).toBe(1200);
    expect(FRAME_SETTLE).toEqual({ frames: 2, capMs: 600 });
    expect(SCROLL_SETTLE).toEqual({ pollMs: 34, reads: 8 });
    expect(APPROACH_GRACE_MS).toBe(1000);
    expect(MOVED_PX).toBe(1);
    expect(estimateTypingMs('abc')).toBe(Math.round(3 * 130 * 1.2));
    expect(estimateTypingMs('x'.repeat(1000))).toBe(Math.round(400 * 130 * 1.2));
  });
});

describe('humanClick', () => {
  it('drives a curved path then presses, wrapping modifiers around the press', async () => {
    const { page, events } = fakePage(BOX);
    let native = 0;
    await humanClick({
      page,
      tracker: new CursorTracker(),
      rng: seededRng('c'),
      sleep: noSleep,
      timeout: 30_000,
      selector: '#btn',
      modifiers: ['Control', 'Shift'],
      native: async () => {
        native++;
      },
    });
    expect(native).toBe(0);
    expect(events.filter((e) => e === 'move').length).toBeGreaterThan(5);
    // Modifiers wrap the press itself, once the point is checked.
    const ctrl = events.indexOf('kdown:Control');
    expect(ctrl).toBeGreaterThan(events.lastIndexOf('move'));
    expect(events[ctrl + 1]).toBe('kdown:Shift');
    expect(events[ctrl + 2]).toBe('down');
    expect(events.slice(-2)).toEqual(['kup:Shift', 'kup:Control']);
    expect(events.indexOf('down')).toBeGreaterThan(events.lastIndexOf('move'));
  });

  it('falls back to native when the element has no box (so Playwright reports the real error)', async () => {
    const { page, events } = fakePage(null);
    let native = 0;
    await humanClick({
      page,
      tracker: new CursorTracker(),
      rng: seededRng('c'),
      sleep: noSleep,
      timeout: 30_000,
      selector: '#hidden',
      native: async () => {
        native++;
      },
    });
    expect(native).toBe(1);
    expect(events).toEqual([]);
  });

  it('falls back to native when the budget cannot fit a pointer movement; 0 means no timeout', async () => {
    const tight = fakePage(BOX);
    let native = 0;
    await humanClick({
      page: tight.page,
      tracker: new CursorTracker(),
      rng: seededRng('c'),
      sleep: noSleep,
      timeout: 1_000, // 1000 * 0.6 < 1200
      selector: '#btn',
      native: async () => {
        native++;
      },
    });
    expect(native).toBe(1);
    expect(tight.events).toEqual([]);
    const unlimited = fakePage(BOX);
    await humanClick({
      page: unlimited.page,
      tracker: new CursorTracker(),
      rng: seededRng('c'),
      sleep: noSleep,
      timeout: 0,
      selector: '#btn',
      native: async () => {
        native++;
      },
    });
    expect(native).toBe(1);
    expect(unlimited.events).toContain('down');
  });
});

describe('humanHover', () => {
  it('moves without pressing, and falls back like click', async () => {
    const { page, events } = fakePage(BOX);
    await humanHover({
      page,
      tracker: new CursorTracker(),
      rng: seededRng('h'),
      sleep: noSleep,
      timeout: 30_000,
      selector: '#x',
      native: async () => undefined,
    });
    expect(events.every((e) => e === 'move')).toBe(true);
    expect(events.length).toBeGreaterThan(5);
    let native = 0;
    await humanHover({
      page: fakePage(null).page,
      tracker: new CursorTracker(),
      rng: seededRng('h'),
      sleep: noSleep,
      timeout: 30_000,
      selector: '#x',
      native: async () => {
        native++;
      },
    });
    expect(native).toBe(1);
  });
});

describe('humanType', () => {
  it('focuses, types the exact text with a cadence, and reports progress', async () => {
    const { page, typed } = fakePage(BOX);
    const slept: number[] = [];
    const progress: [number, number][] = [];
    let focused = 0;
    await humanType({
      page,
      tracker: new CursorTracker(),
      rng: seededRng('t'),
      sleep: async (ms) => {
        slept.push(ms);
      },
      timeout: 30_000,
      selector: '#name',
      text: 'hello there friend',
      focus: async () => {
        focused++;
      },
      native: async () => {
        throw new Error('should not fall back');
      },
      onProgress: (a, b) => void progress.push([a, b]),
    });
    expect(focused).toBe(1);
    // Backspaces are pressed, not typed, so a typo never lands in the field.
    expect(typed.join('').length).toBeGreaterThanOrEqual('hello there friend'.length);
    expect(slept.length).toBeGreaterThan(5);
    expect(new Set(slept).size).toBeGreaterThan(3);
    expect(progress[progress.length - 1]).toEqual([18, 18]);
  });

  it('types text beyond MAX_HUMANIZED_CHARS natively, split on code points', async () => {
    const { page, typed } = fakePage(BOX);
    const text = `${'a'.repeat(MAX_HUMANIZED_CHARS - 1)}🙂zz`;
    await humanType({
      page,
      tracker: new CursorTracker(),
      rng: seededRng('t'),
      sleep: noSleep,
      timeout: 0,
      selector: '#name',
      text,
      focus: async () => undefined,
      native: async () => undefined,
      typing: { typoRate: 0 },
    });
    expect(typed[typed.length - 1]).toBe('zz');
    expect(typed.join('')).toBe(text);
  });

  it('falls back to native when the budget is below 25 × chars × 0.25 ms', async () => {
    const { page, typed } = fakePage(BOX);
    let native = 0;
    await humanType({
      page,
      tracker: new CursorTracker(),
      rng: seededRng('t'),
      sleep: noSleep,
      timeout: 100, // budget 60 ms < 25 * 20 * 0.25 = 125
      selector: '#name',
      text: 'twenty characters!!!',
      focus: async () => undefined,
      native: async () => {
        native++;
      },
    });
    expect(native).toBe(1);
    expect(typed).toEqual([]);
  });
});

describe('humanScroll', () => {
  it('delivers the delta as wheel notches', async () => {
    const { page, events } = fakePage(BOX);
    await humanScroll({ page, rng: seededRng('s'), sleep: noSleep, deltaX: 0, deltaY: 600 });
    const total = events
      .filter((e) => e.startsWith('wheel:'))
      .reduce((sum, e) => sum + Number(e.slice('wheel:'.length)), 0);
    expect(total).toBe(600);
  });
});

describe('humanFill (D-89)', () => {
  function fillPage(
    target: { typed: boolean; hasValue: boolean; inputType?: string | null } | 'throws',
  ) {
    const { page, events, typed } = fakePage(BOX);
    const first = page.locator('#x').first();
    const withTarget: ActionPage = {
      ...page,
      locator: () => ({
        first: () => ({
          ...first,
          evaluate: async <R>(fn: { name: string }) => {
            if (fn.name === 'pressProbe') return { ok: true, free: null, cover: null } as R;
            if (target === 'throws') throw new Error('detached');
            return { inputType: 'text', ...target } as R;
          },
        }),
      }),
    };
    return { page: withTarget, events, typed };
  }
  const base = {
    tracker: new CursorTracker(),
    rng: seededRng('f'),
    sleep: noSleep,
    timeout: 30_000,
  };

  it('types into a text field: click, select-all held, then the value', async () => {
    const { page, events, typed } = fillPage({ typed: true, hasValue: true });
    let native = 0;
    await humanFill({
      ...base,
      page,
      selector: '#x',
      value: 'abc',
      native: async () => void native++,
    });
    expect(native).toBe(0);
    expect(events).toContain('down');
    expect(events.indexOf('press:ControlOrMeta+A')).toBeGreaterThan(events.indexOf('up'));
    expect(typed.join('')).toContain('c');
  });

  it('clears with Backspace for an empty value, does nothing on an empty field', async () => {
    const full = fillPage({ typed: true, hasValue: true });
    await humanFill({
      ...base,
      page: full.page,
      selector: '#x',
      value: '',
      native: async () => undefined,
    });
    expect(full.events.slice(-2)).toEqual(['press:ControlOrMeta+A', 'press:Backspace']);
    const empty = fillPage({ typed: true, hasValue: false });
    await humanFill({
      ...base,
      page: empty.page,
      selector: '#x',
      value: '',
      native: async () => undefined,
    });
    expect(empty.events).toEqual([]);
  });

  it('stays native for other fields and when the field cannot be read', async () => {
    for (const target of [{ typed: false, hasValue: false }, 'throws'] as const) {
      const { page, events } = fillPage(target);
      let native = 0;
      await humanFill({
        ...base,
        page,
        selector: '#x',
        value: 'v',
        native: async () => void native++,
      });
      expect(native).toBe(1);
      expect(events).toEqual([]);
    }
  });

  it('stays native where typing would differ from fill: a line break in an input, a non-number', async () => {
    const cases = [
      [{ typed: true, hasValue: false, inputType: 'text' }, 'two\nlines', 1],
      [{ typed: true, hasValue: false, inputType: 'number' }, 'abc', 1],
      [{ typed: true, hasValue: false, inputType: 'number' }, ' 12', 1],
      [{ typed: true, hasValue: false, inputType: 'number' }, '-1.5e3', 0],
      [{ typed: true, hasValue: false, inputType: null }, 'two\nlines', 0],
    ] as const;
    for (const [target, value, expected] of cases) {
      const { page } = fillPage(target);
      let native = 0;
      await humanFill({ ...base, page, selector: '#x', value, native: async () => void native++ });
      expect(native).toBe(expected);
    }
    expect(fillStaysNative({ typed: true, hasValue: false, inputType: 'email' }, 'a@b.c')).toBe(
      false,
    );
  });

  it('pins the typed input types', () => {
    expect([...TYPED_INPUT_TYPES].sort()).toEqual(
      ['', 'email', 'number', 'password', 'search', 'tel', 'text', 'url'].sort(),
    );
  });
});

describe('bringIntoView (D-89)', () => {
  it('in view: no wheel, no fallback', () => {
    expect(inView({ x: 10, y: 10, width: 100, height: 20 }, { width: 800, height: 600 })).toBe(
      true,
    );
    expect(inView({ x: 10, y: 900, width: 100, height: 20 }, { width: 800, height: 600 })).toBe(
      false,
    );
    expect(inView({ x: 10, y: 20, width: 100, height: 2_000 }, { width: 800, height: 600 })).toBe(
      true,
    );
  });

  it('wheels an off-screen target to 30–60 % of the viewport height', async () => {
    let y = 1_500;
    const wheels: number[] = [];
    const page = {
      viewportSize: () => ({ width: 800, height: 600 }),
      mouse: {
        move: async () => undefined,
        down: async () => undefined,
        up: async () => undefined,
        wheel: async (_dx: number, dy: number) => {
          wheels.push(dy);
          y -= dy;
        },
      },
    };
    let fallback = 0;
    const box = await bringIntoView({
      page,
      tracker: new CursorTracker(),
      rng: seededRng('in'),
      sleep: noSleep,
      timeout: 30_000,
      locator: {
        waitFor: async () => undefined,
        boundingBox: async () => ({ x: 100, y, width: 100, height: 20 }),
        scrollIntoViewIfNeeded: async () => void fallback++,
        evaluate: async <R>() => ({ point: { x: 400, y: 300 } }) as R,
      },
    });
    expect(fallback).toBe(0);
    expect(wheels.length).toBeGreaterThan(5);
    for (const d of wheels.slice(0, -1)) expect(Math.abs(d)).toBe(notchPx());
    const centre = (box?.y ?? 0) + 10;
    expect(centre).toBeGreaterThanOrEqual(0.3 * 600 - 1);
    expect(centre).toBeLessThanOrEqual(0.6 * 600 + 1);
  });

  it('reads the box only after the page rendered the wheel: a late frame is no stale box (macOS CI)', async () => {
    // A wheel scrolls on the compositor; the page's own reads see it only after its next main
    // frame. On macOS CI frames came up to 217 ms apart (measured), so two reads 34 ms apart both
    // saw the old offset and agreed: the box was one notch stale and the press missed.
    let rendered = 1_500;
    let pending = 0;
    const page = {
      viewportSize: () => ({ width: 800, height: 600 }),
      mouse: {
        move: async () => undefined,
        down: async () => undefined,
        up: async () => undefined,
        wheel: async (_dx: number, dy: number) => {
          pending += dy;
        },
      },
    };
    const frame = () => {
      rendered -= pending;
      pending = 0;
    };
    let reads = 0;
    const box = await bringIntoView({
      page,
      tracker: new CursorTracker(),
      rng: seededRng('late-frame'),
      // Time passes, but no frame comes within the 34 ms polls.
      sleep: noSleep,
      timeout: 30_000,
      locator: {
        waitFor: async () => undefined,
        boundingBox: async () => {
          reads++;
          return { x: 100, y: rendered, width: 100, height: 20 };
        },
        scrollIntoViewIfNeeded: async () => undefined,
        evaluate: async <R>(fn: { name: string }) => {
          if (fn.name === 'afterFrames') {
            frame();
            return true as R;
          }
          return { point: { x: 400, y: 300 } } as R;
        },
      },
    });
    expect(pending).toBe(0);
    expect(box?.y).toBe(rendered);
    const centre = (box?.y ?? 0) + 10;
    expect(centre).toBeGreaterThanOrEqual(0.3 * 600 - 1);
    expect(centre).toBeLessThanOrEqual(0.6 * 600 + 1);
    expect(reads).toBeLessThanOrEqual(2 + 3 * SCROLL_SETTLE.reads);
  });

  it('waits for the element to show only within its budget, so the native call does not wait the timeout twice', async () => {
    const waits: number[] = [];
    let now = 0;
    const page = {
      viewportSize: () => ({ width: 800, height: 600 }),
      mouse: {
        move: async () => undefined,
        down: async () => undefined,
        up: async () => undefined,
        wheel: async () => undefined,
      },
    };
    const never = bringIntoView({
      page,
      tracker: new CursorTracker(),
      rng: seededRng('never'),
      sleep: noSleep,
      timeout: 30_000,
      budgetMs: 9_000,
      now: () => now,
      locator: {
        waitFor: async (options) => {
          waits.push(options.timeout ?? -1);
          now += options.timeout ?? 0;
          throw new Error(`locator.waitFor: Timeout ${options.timeout}ms exceeded.`);
        },
        boundingBox: async () => null,
        scrollIntoViewIfNeeded: async () => undefined,
        evaluate: async <R>() => ({ point: null }) as R,
      },
    });
    await expect(never).rejects.toThrow('Timeout 9000ms');
    expect(waits).toEqual([9_000]);
  });

  it('humanClick on an element that never shows: one budgeted wait, then the native call', async () => {
    const waits: number[] = [];
    let native = 0;
    const { page } = fakePage(BOX);
    const locator = page.locator('#x').first();
    const slow: ActionPage = {
      ...page,
      locator: () => ({
        first: () => ({
          ...locator,
          waitFor: async (options: { state: 'visible'; timeout?: number }) => {
            waits.push(options.timeout ?? -1);
            throw new Error('locator.waitFor: Timeout exceeded.');
          },
        }),
      }),
    };
    await humanClick({
      page: slow,
      tracker: new CursorTracker(),
      rng: seededRng('never-click'),
      sleep: noSleep,
      timeout: 30_000,
      selector: '#x',
      native: async () => void native++,
    });
    expect(native).toBe(1);
    expect(waits).toEqual([30_000 * BUDGET_FRACTION * 0.5]);
  });

  it('falls back to scrollIntoViewIfNeeded when the wheel moves nothing', async () => {
    let fallback = 0;
    const page = {
      viewportSize: () => ({ width: 800, height: 600 }),
      mouse: {
        move: async () => undefined,
        down: async () => undefined,
        up: async () => undefined,
        wheel: async () => undefined,
      },
    };
    await bringIntoView({
      page,
      tracker: new CursorTracker(),
      rng: seededRng('stuck'),
      sleep: noSleep,
      timeout: 30_000,
      locator: {
        waitFor: async () => undefined,
        boundingBox: async () => ({ x: 100, y: 1_500, width: 100, height: 20 }),
        scrollIntoViewIfNeeded: async () => void fallback++,
        evaluate: async <R>() => ({ point: { x: 400, y: 300 } }) as R,
      },
    });
    expect(fallback).toBe(1);
  });
});
