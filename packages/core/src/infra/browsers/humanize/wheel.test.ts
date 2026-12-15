/** @module infra/browsers/humanize/wheel.test — fixed-size wheel notches: the per-platform notch, the exact remainder, burst pacing, the 60-notch cap and the budget (D-89). */

import { describe, expect, it } from 'bun:test';
import { seededRng } from './rng.ts';
import {
  MAX_WHEEL_NOTCHES,
  NOTCH_PX_BY_PLATFORM,
  notchPx,
  planWheel,
  WHEEL_FLICK_PAUSE,
  WHEEL_NOTCH_INTERVAL,
  WHEEL_SPIN_INTERVAL,
  wheelPlanDuration,
} from './wheel.ts';

describe('notch size (spec 02 §7)', () => {
  it('pins the host-platform notches: Linux measured, Windows and macOS sourced', () => {
    expect(NOTCH_PX_BY_PLATFORM).toEqual({ linux: 120, win32: 100, darwin: 40 });
    expect(notchPx('linux')).toBe(120);
    expect(notchPx('win32')).toBe(100);
    expect(notchPx('darwin')).toBe(40);
    expect(notchPx('freebsd')).toBe(120);
    expect(MAX_WHEEL_NOTCHES).toBe(60);
  });
});

describe('planWheel', () => {
  it('sends whole notches and the exact remainder last; the sum is exact', () => {
    for (const dy of [1, 50, 119, 120, 121, 250, 999, -360, -1_001]) {
      const plan = planWheel(0, dy, seededRng(`p${dy}`), { notch: 120 });
      const deltas = plan.steps.map((s) => s.dy);
      expect(deltas.reduce((a, b) => a + b, 0)).toBe(dy);
      for (const d of deltas.slice(0, -1)) expect(Math.abs(d)).toBe(120);
      expect(Math.abs(deltas.at(-1) ?? 0)).toBeLessThanOrEqual(120);
      expect(deltas.every((d) => d !== 0 && Math.sign(d) === Math.sign(dy))).toBe(true);
      expect(plan.remainder).toEqual({ x: 0, y: 0 });
    }
    expect(planWheel(0, 0, seededRng('z')).steps).toEqual([]);
  });

  it('scrolls vertically first, then horizontally', () => {
    const plan = planWheel(150, 250, seededRng('xy'), { notch: 100 });
    expect(plan.steps.map((s) => [s.dx, s.dy])).toEqual([
      [0, 100],
      [0, 100],
      [0, 50],
      [100, 0],
      [50, 0],
    ]);
  });

  it('paces notches in flicks within bounds; many notches spin faster', () => {
    for (let i = 0; i < 30; i++) {
      const plan = planWheel(0, 8 * 120, seededRng(`f${i}`), { notch: 120 });
      expect(plan.steps[0]?.delayMs).toBe(0);
      for (const step of plan.steps.slice(1)) {
        expect(step.delayMs).toBeGreaterThanOrEqual(WHEEL_NOTCH_INTERVAL.min);
        expect(step.delayMs).toBeLessThanOrEqual(WHEEL_FLICK_PAUSE.max);
      }
      const spin = planWheel(0, 30 * 120, seededRng(`s${i}`), { notch: 120 });
      for (const step of spin.steps.slice(1)) {
        expect(step.delayMs).toBeGreaterThanOrEqual(WHEEL_SPIN_INTERVAL.min);
        expect(step.delayMs).toBeLessThanOrEqual(WHEEL_SPIN_INTERVAL.max);
      }
    }
  });

  it('leaves more than 60 notches, or what does not fit the budget, as remainder', () => {
    const long = planWheel(0, 100 * 120, seededRng('long'), { notch: 120 });
    expect(long.steps).toHaveLength(60);
    expect(long.remainder).toEqual({ x: 0, y: 40 * 120 });
    const tight = planWheel(0, 20 * 120, seededRng('tight'), { notch: 120, budgetMs: 200 });
    expect(wheelPlanDuration(tight)).toBeLessThanOrEqual(200);
    expect(tight.steps.length).toBeLessThan(20);
    expect(tight.remainder.y + tight.steps.reduce((a, s) => a + s.dy, 0)).toBe(20 * 120);
  });

  it('is deterministic for a seed', () => {
    expect(planWheel(0, 700, seededRng('same'))).toEqual(planWheel(0, 700, seededRng('same')));
  });
});
