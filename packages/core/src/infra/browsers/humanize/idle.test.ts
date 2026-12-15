/** @module infra/browsers/humanize/idle.test — the idle glance planner (D-89): only moves, wheels and rests; micro-moves stay in the box; no wheel when not calm or after hover; re-read only up and back, never below the start; the reading-selection plan stays on its line; constants pinned. */

import { describe, expect, it } from 'bun:test';
import {
  GLANCE_MIX,
  GLANCE_REST_MS,
  IDLE_ACTIVE_CAP_MS,
  IDLE_CALL_TIMEOUT_MS,
  IDLE_RESTORE_MAX_MS,
  IDLE_SELECTION_ENABLED,
  IDLE_START_MS,
  type IdleStep,
  MICRO,
  planGlance,
  planSelection,
  READ_LINE,
  REREAD,
  RESTORE_TOLERANCE_PX,
  SELECTION_EPISODE_CHANCE,
  SELECTION_MIN_GAP_MS,
} from './idle.ts';
import type { IdleLine, IdleView } from './page-script.ts';
import { seededRng } from './rng.ts';

const line = (y: number, extra: Partial<IdleLine> = {}): IdleLine => ({
  x: 100,
  y,
  w: 600,
  h: 20,
  main: true,
  selectable: true,
  ...extra,
});

const view = (over: Partial<IdleView> = {}): IdleView => ({
  ready: true,
  visible: true,
  focused: true,
  calm: true,
  activeIsBody: true,
  selectionEmpty: true,
  documentKey: 'k',
  viewport: { width: 1280, height: 800 },
  scroll: { target: 'window', key: 'window', x: 0, y: 2_000 },
  lines: [line(100), line(200), line(300), line(500)],
  pointerBox: { x: 400, y: 300, w: 100, h: 40 },
  ...over,
});

const ctx = (over: Partial<Parameters<typeof planGlance>[2]> = {}) => ({
  pointer: { x: 450, y: 320 },
  lastTool: 'navigate',
  notch: 120,
  netWheelY: 0,
  ...over,
});

const wheels = (steps: readonly IdleStep[]): number[] =>
  steps.flatMap((s) => (s.kind === 'wheel' ? [s.dy] : []));

describe('idle constants (spec 02 §7)', () => {
  it('pins the values', () => {
    expect(IDLE_START_MS).toEqual({ median: 1_500, sigma: 0.5, min: 400, max: 5_000 });
    expect(IDLE_ACTIVE_CAP_MS).toEqual({ median: 45_000, sigma: 0.4, min: 20_000, max: 120_000 });
    expect(GLANCE_REST_MS).toEqual({ median: 1_800, sigma: 0.7, min: 300, max: 9_000 });
    expect(GLANCE_MIX).toEqual({ readLine: 0.55, drift: 0.25, reread: 0.2 });
    expect(REREAD).toEqual({
      notches: { min: 1, max: 3 },
      maxAbove: 3,
      returnChance: 0.6,
      minOffsetPx: 400,
    });
    expect(READ_LINE.hops).toEqual({ min: 2, max: 5 });
    expect(MICRO).toEqual({
      moves: { min: 2, max: 6 },
      px: { min: 1, max: 6 },
      gapMs: { min: 30, max: 120 },
    });
    expect(IDLE_CALL_TIMEOUT_MS).toBe(1_000);
    expect(IDLE_RESTORE_MAX_MS).toBe(1_500);
    expect(RESTORE_TOLERANCE_PX).toBe(2);
    expect(IDLE_SELECTION_ENABLED).toBe(false);
    expect(SELECTION_EPISODE_CHANCE).toBe(0.25);
    expect(SELECTION_MIN_GAP_MS).toBe(180_000);
  });
});

describe('planGlance', () => {
  it('plans only moves, wheels and rests, deterministically per seed', () => {
    const kinds = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const glance = planGlance(seededRng(`g${i}`), view(), ctx());
      kinds.add(glance.kind);
      for (const step of glance.steps) expect(['move', 'wheel', 'rest']).toContain(step.kind);
    }
    expect([...kinds].sort()).toEqual(['drift', 'read-line', 'reread']);
    expect(planGlance(seededRng('same'), view(), ctx())).toEqual(
      planGlance(seededRng('same'), view(), ctx()),
    );
  });

  it('not calm, after hover, or no line: micro-moves inside the box, no wheel', () => {
    for (const [v, c] of [
      [view({ calm: false }), ctx()],
      [view(), ctx({ lastTool: 'hover' })],
      [view({ lines: [] }), ctx()],
    ] as const) {
      for (let i = 0; i < 50; i++) {
        const glance = planGlance(seededRng(`m${i}`), v, c);
        expect(glance.kind).toBe('micro');
        expect(wheels(glance.steps)).toEqual([]);
        for (const step of glance.steps) {
          if (step.kind !== 'move') continue;
          expect(step.x).toBeGreaterThanOrEqual(400);
          expect(step.x).toBeLessThanOrEqual(500);
          expect(step.y).toBeGreaterThanOrEqual(300);
          expect(step.y).toBeLessThanOrEqual(340);
        }
      }
    }
  });

  it('re-reads only upwards, at most 3 notches, and comes back by the same amount', () => {
    let rereads = 0;
    let returned = 0;
    for (let i = 0; i < 400; i++) {
      const glance = planGlance(seededRng(`r${i}`), view(), ctx());
      if (glance.kind !== 'reread') continue;
      rereads++;
      const w = wheels(glance.steps);
      const up = w.filter((d) => d < 0);
      const down = w.filter((d) => d > 0);
      expect(up.length).toBeGreaterThanOrEqual(1);
      expect(up.length).toBeLessThanOrEqual(3);
      for (const d of up) expect(d).toBe(-120);
      // Up first, then (maybe) back: the page never goes below where idle found it.
      let net = 0;
      for (const d of w) {
        net += d;
        expect(net).toBeLessThanOrEqual(0);
        expect(net).toBeGreaterThanOrEqual(-3 * 120);
      }
      if (down.length > 0) {
        returned++;
        expect(net).toBe(0);
      }
    }
    expect(rereads).toBeGreaterThan(40);
    expect(returned).toBeGreaterThan(0);
    expect(returned).toBeLessThan(rereads);
  });

  it('returns the page to where idle found it when it was left above, never further', () => {
    for (let i = 0; i < 200; i++) {
      const glance = planGlance(seededRng(`b${i}`), view(), ctx({ netWheelY: -250 }));
      if (glance.kind !== 'return') continue;
      expect(wheels(glance.steps).reduce((a, b) => a + b, 0)).toBe(250);
    }
  });

  it('never wheels near the top of the page (offset under 400 px)', () => {
    for (let i = 0; i < 200; i++) {
      const glance = planGlance(
        seededRng(`t${i}`),
        view({ scroll: { target: 'window', key: 'window', x: 0, y: 399 } }),
        ctx(),
      );
      expect(wheels(glance.steps)).toEqual([]);
    }
  });

  it('wheels only over lines of the main scroller', () => {
    for (let i = 0; i < 200; i++) {
      const glance = planGlance(
        seededRng(`n${i}`),
        view({ lines: [line(100, { main: false })] }),
        ctx(),
      );
      expect(wheels(glance.steps)).toEqual([]);
    }
  });
});

describe('planSelection', () => {
  it('presses and drags along one selectable line only', () => {
    for (let i = 0; i < 100; i++) {
      const plan = planSelection(seededRng(`s${i}`), view(), { x: 10, y: 10 });
      if (plan === null) throw new Error('expected a plan');
      const onLine = view().lines.find((l) => plan.from.y >= l.y && plan.from.y <= l.y + l.h);
      expect(onLine).toBeDefined();
      if (onLine === undefined) continue;
      expect(plan.from.x).toBeGreaterThan(onLine.x);
      expect(plan.to.x).toBeLessThan(onLine.x + onLine.w);
      expect(plan.to.x - plan.from.x).toBeGreaterThanOrEqual(50);
      for (const step of plan.drag) {
        if (step.kind !== 'move') continue;
        expect(step.y).toBeGreaterThanOrEqual(onLine.y);
        expect(step.y).toBeLessThanOrEqual(onLine.y + onLine.h);
      }
    }
  });

  it('has no plan without a selectable line', () => {
    const lines = view().lines.map((l) => ({ ...l, selectable: false }));
    expect(planSelection(seededRng('x'), view({ lines }), { x: 1, y: 1 })).toBeNull();
  });
});
