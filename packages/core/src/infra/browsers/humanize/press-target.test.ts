/** @module infra/browsers/humanize/press-target.test — the press point is hit-tested before a humanized press: a covered point steps off the cover and moves to a free point; a target that stays covered (or cannot be checked) is never pressed. */

import { describe, expect, it } from 'bun:test';
import { CursorTracker } from './cursor.ts';
import { PRESS_ATTEMPTS, type PressProbe, reachPressPoint } from './press-target.ts';
import { seededRng } from './rng.ts';

const BOX = { x: 100, y: 300, width: 200, height: 40 };

function setup(answers: (PressProbe | 'throws')[]) {
  const moves: { x: number; y: number }[] = [];
  const probes: { ox: number; oy: number }[] = [];
  const page = {
    viewportSize: () => ({ width: 1280, height: 800 }),
    mouse: {
      move: async (x: number, y: number) => {
        moves.push({ x, y });
      },
      down: async () => undefined,
      up: async () => undefined,
      wheel: async () => undefined,
    },
  };
  let call = 0;
  const locator = {
    evaluate: async <R, A>(_fn: unknown, arg: A) => {
      probes.push(arg as { ox: number; oy: number });
      const answer = answers[Math.min(call++, answers.length - 1)];
      if (answer === 'throws' || answer === undefined) throw new Error('detached');
      return answer as R;
    },
    boundingBox: async () => BOX,
  };
  const reach = (fixed = false) =>
    reachPressPoint({
      page,
      locator,
      tracker: new CursorTracker(),
      rng: seededRng('press'),
      sleep: async () => undefined,
      timeout: 30_000,
      box: BOX,
      first: { x: 150, y: 320 },
      fixed,
      settle: () => 0,
    });
  return { moves, probes, reach };
}

const covered: PressProbe = {
  ok: false,
  free: { ox: 170, oy: 20 },
  cover: { ox: 0, oy: -10, w: 120, h: 50 },
};
const allCovered: PressProbe = { ok: false, free: null, cover: { ox: -5, oy: -5, w: 300, h: 60 } };
const clear: PressProbe = { ok: true, free: null, cover: null };

describe('reachPressPoint', () => {
  it('presses at the first point when it hits the target', async () => {
    const { reach, probes } = setup([clear]);
    expect(await reach()).toEqual({ x: 150, y: 320 });
    expect(probes).toEqual([{ ox: 50, oy: 20 }]);
  });

  it('a covered point: steps off the cover, then moves to a free point of the target', async () => {
    const { reach, moves, probes } = setup([covered, clear]);
    const at = await reach();
    expect(at).toEqual({ x: BOX.x + 170, y: BOX.y + 20 });
    expect(probes).toHaveLength(2);
    // The pointer left the cover (x 100..220, y 290..340) before the new point.
    expect(moves.some((m) => m.x < 100 || m.x > 220 || m.y < 290 || m.y > 340)).toBe(true);
  });

  it('never returns a point while the target stays covered, after the bounded tries', async () => {
    const { reach, probes } = setup([allCovered]);
    expect(await reach()).toBeNull();
    expect(probes).toHaveLength(PRESS_ATTEMPTS);
  });

  it('a fixed point (click position) is only retried at the same place', async () => {
    const { reach, probes } = setup([covered, covered, covered]);
    expect(await reach(true)).toBeNull();
    for (const p of probes) expect(p).toEqual({ ox: 50, oy: 20 });
  });

  it('a target that moved since its box was read is followed before the check (macOS CI, D-89)', async () => {
    // The approach read the box one 40 px notch before the scroll landed (measured on macOS CI);
    // the check is relative to the element's current box, so it passed and the press missed.
    const moves: { x: number; y: number }[] = [];
    const landed = { ...BOX, y: BOX.y - 40 };
    const page = {
      viewportSize: () => ({ width: 1280, height: 800 }),
      mouse: {
        move: async (x: number, y: number) => {
          moves.push({ x, y });
        },
        down: async () => undefined,
        up: async () => undefined,
        wheel: async () => undefined,
      },
    };
    const at = await reachPressPoint({
      page,
      locator: {
        evaluate: async <R>() => clear as R,
        boundingBox: async () => landed,
      },
      tracker: new CursorTracker(),
      rng: seededRng('press'),
      sleep: async () => undefined,
      timeout: 30_000,
      box: BOX,
      first: { x: 150, y: 320 },
      fixed: false,
      settle: () => 0,
    });
    expect(at).toEqual({ x: 150, y: 280 });
    const last = moves.at(-1);
    expect(last).toEqual({ x: 150, y: 280 });
  });

  it('a target that keeps moving is never pressed (the native call waits for it to be stable)', async () => {
    let y = BOX.y;
    const page = {
      viewportSize: () => ({ width: 1280, height: 800 }),
      mouse: {
        move: async () => undefined,
        down: async () => undefined,
        up: async () => undefined,
        wheel: async () => undefined,
      },
    };
    const at = await reachPressPoint({
      page,
      locator: {
        evaluate: async <R>() => clear as R,
        boundingBox: async () => {
          y += 30;
          return { ...BOX, y };
        },
      },
      tracker: new CursorTracker(),
      rng: seededRng('press'),
      sleep: async () => undefined,
      timeout: 30_000,
      box: BOX,
      first: { x: 150, y: 320 },
      fixed: false,
      settle: () => 0,
    });
    expect(at).toBeNull();
  });

  it('a check that cannot run is no press', async () => {
    const { reach } = setup(['throws']);
    expect(await reach()).toBeNull();
  });
});
