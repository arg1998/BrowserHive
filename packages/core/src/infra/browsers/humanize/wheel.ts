/** @module infra/browsers/humanize/wheel — wheel scrolling in fixed-size notches, paced in bursts (D-89, spec 02 §7). */

/**
 * A physical mouse wheel turns in notches, and Chromium turns each notch into one `wheel` event of a
 * fixed `deltaY` for the platform. The old splitter cut any delta into 3–7 chunks of any size, so a
 * 1,000 px scroll arrived as "notches" of about 140–330 px and a 50 px scroll as notches of 7–17 px:
 * no wheel sends either. Here every notch is {@link notchPx} and only the last one carries the exact
 * remainder, so the page still ends where it was asked to (a CDP wheel scrolls by exactly its delta,
 * measured).
 *
 * Pacing is in "flicks": a few notches close together, then a short pause, as a finger rolls the
 * wheel. Many notches in a row tighten to a freely spinning wheel. Past {@link MAX_WHEEL_NOTCHES},
 * or past the caller's time budget, the rest is left for the caller to scroll natively (a person
 * would drag the scrollbar or press End, which send no wheel either).
 */

import { clamp, logNormal, type Rng, uniform, uniformInt } from './rng.ts';

/**
 * Pixels of one wheel notch as Chromium reports `WheelEvent.deltaY` (`deltaMode` 0), by host
 * platform: the browser runs on the host, so the host's value is the coherent one.
 * - `linux` 120: measured (Chromium 153 and Chrome 158, headed under X11, `xdotool click 4/5`).
 * - `win32` 100: sourced (`web_input_event_builders_win.cc`: 3 lines per notch × 100/3 px per line,
 *   the Windows default).
 * - `darwin` 40: sourced (`kScrollbarPixelsPerCocoaTick`, one slow tick; macOS wheel acceleration is
 *   not modelled).
 */
export const NOTCH_PX_BY_PLATFORM: Readonly<Record<'linux' | 'win32' | 'darwin', number>> = {
  linux: 120,
  win32: 100,
  darwin: 40,
};

/** The notch of `platform` (default: this process's); other platforms use the Linux value. */
export function notchPx(platform: string = process.platform): number {
  if (platform === 'win32') return NOTCH_PX_BY_PLATFORM.win32;
  if (platform === 'darwin') return NOTCH_PX_BY_PLATFORM.darwin;
  return NOTCH_PX_BY_PLATFORM.linux;
}

/** Most notches one wheel plan sends; the rest is scrolled natively by the caller. */
export const MAX_WHEEL_NOTCHES = 60;
/** Notches per flick (uniform, inclusive). */
export const WHEEL_FLICK_NOTCHES = { min: 1, max: 5 } as const;
/** Interval between notches of a flick: log-normal (median, sigma) clamped to [min, max] ms. */
export const WHEEL_NOTCH_INTERVAL = { median: 45, sigma: 0.35, min: 20, max: 110 } as const;
/** Pause between flicks: log-normal (median, sigma) clamped to [min, max] ms. */
export const WHEEL_FLICK_PAUSE = { median: 240, sigma: 0.4, min: 120, max: 450 } as const;
/** Above this many notches the wheel spins freely: intervals tighten to {@link WHEEL_SPIN_INTERVAL}. */
export const WHEEL_SPIN_THRESHOLD = 15;
/** Interval between notches of a freely spinning wheel (uniform, ms). */
export const WHEEL_SPIN_INTERVAL = { min: 16, max: 35 } as const;
/** Interval between notches of a quick restore (uniform, ms). */
export const WHEEL_FAST_INTERVAL = { min: 20, max: 45 } as const;

/** One wheel event: wait `delayMs`, then send `(dx, dy)`. */
export interface WheelStep {
  readonly dx: number;
  readonly dy: number;
  readonly delayMs: number;
}

/** A wheel plan: the wheel events, and what is left for the caller to scroll natively. */
export interface WheelPlan {
  readonly steps: readonly WheelStep[];
  readonly remainder: { readonly x: number; readonly y: number };
}

/** Options of {@link planWheel}. */
export interface WheelOptions {
  /** Pixels per notch (default {@link notchPx}). */
  readonly notch?: number;
  /** Time the plan may take (ms); notches past it are left as remainder. Absent: no budget. */
  readonly budgetMs?: number;
  /** Quick pacing (a restore): every interval from {@link WHEEL_FAST_INTERVAL}, no flick pauses. */
  readonly fast?: boolean;
  /** Most notches (default {@link MAX_WHEEL_NOTCHES}). */
  readonly maxNotches?: number;
}

function logNormalMs(
  rng: Rng,
  spec: {
    readonly median: number;
    readonly sigma: number;
    readonly min: number;
    readonly max: number;
  },
): number {
  return Math.round(clamp(logNormal(rng, Math.log(spec.median), spec.sigma), spec.min, spec.max));
}

/** Notch amounts for one axis: whole notches, then the exact remainder (never a zero step). */
function axisNotches(delta: number, notch: number): number[] {
  const sign = Math.sign(delta);
  const size = Math.abs(delta);
  const whole = Math.floor(size / notch);
  const rest = Math.round(size - whole * notch);
  const out: number[] = [];
  for (let i = 0; i < whole; i++) out.push(sign * notch);
  if (rest > 0) out.push(sign * rest);
  return out;
}

/**
 * Plans a wheel scroll by `(dx, dy)`: vertical notches first, then horizontal ones (a person scrolls
 * one axis at a time). Pure; the first step has `delayMs: 0`.
 */
export function planWheel(dx: number, dy: number, rng: Rng, options: WheelOptions = {}): WheelPlan {
  const notch = Math.max(1, options.notch ?? notchPx());
  const max = options.maxNotches ?? MAX_WHEEL_NOTCHES;
  const amounts: { readonly axis: 'x' | 'y'; readonly amount: number }[] = [
    ...axisNotches(Math.round(dy), notch).map((amount) => ({ axis: 'y' as const, amount })),
    ...axisNotches(Math.round(dx), notch).map((amount) => ({ axis: 'x' as const, amount })),
  ];
  const spinning = amounts.length > WHEEL_SPIN_THRESHOLD;
  const steps: WheelStep[] = [];
  let elapsed = 0;
  let flickLeft = uniformInt(rng, WHEEL_FLICK_NOTCHES.min, WHEEL_FLICK_NOTCHES.max);
  let sent = 0;
  for (const { axis, amount } of amounts) {
    if (sent >= max) break;
    let delay = 0;
    if (steps.length > 0) {
      if (options.fast === true) {
        delay = uniformInt(rng, WHEEL_FAST_INTERVAL.min, WHEEL_FAST_INTERVAL.max);
      } else if (spinning) {
        delay = uniformInt(rng, WHEEL_SPIN_INTERVAL.min, WHEEL_SPIN_INTERVAL.max);
      } else if (flickLeft <= 0) {
        delay = logNormalMs(rng, WHEEL_FLICK_PAUSE);
        flickLeft = uniformInt(rng, WHEEL_FLICK_NOTCHES.min, WHEEL_FLICK_NOTCHES.max);
      } else {
        delay = logNormalMs(rng, WHEEL_NOTCH_INTERVAL);
      }
    }
    if (options.budgetMs !== undefined && elapsed + delay > options.budgetMs) break;
    elapsed += delay;
    flickLeft--;
    sent++;
    steps.push(
      axis === 'y' ? { dx: 0, dy: amount, delayMs: delay } : { dx: amount, dy: 0, delayMs: delay },
    );
  }
  const sentX = steps.reduce((sum, step) => sum + step.dx, 0);
  const sentY = steps.reduce((sum, step) => sum + step.dy, 0);
  return { steps, remainder: { x: Math.round(dx) - sentX, y: Math.round(dy) - sentY } };
}

/** Total wall-clock time of a plan's delays (ms). */
export function wheelPlanDuration(plan: WheelPlan): number {
  return plan.steps.reduce((sum, step) => sum + step.delayMs, 0);
}

/** A uniform fraction of the viewport height where a wheeled-in target's centre lands. */
export function landingFraction(rng: Rng): number {
  return uniform(rng, 0.3, 0.6);
}
