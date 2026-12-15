/** @module infra/browsers/humanize/idle — idle reading between tool calls (D-89): the constants and the pure planner of one "glance". */

/**
 * While an agent thinks, a person at the same page would not leave the mouse untouched: they follow
 * a line of text, let the hand drift, scroll up a little to re-read and come back, and rest. The
 * detectors that work best against agents read exactly that silence (zero input events between
 * actions, F9.1/F9.4/F9.7 of the engine research notes). Idle reading fills it.
 *
 * This module plans; `idle-driver.ts` runs the plans. A plan contains only pointer moves, wheel
 * notches and rests: it can never press a button or a key (a reading selection, the one press idle
 * makes, has its own plan, {@link planSelection}, and its own guards).
 *
 * Every value here is a design choice (assumed), except the wheel notch (measured on Linux).
 */

import type { Vector } from './bezier.ts';
import type { IdleLine, IdleView, Rect } from './page-script.ts';
import { humanPath, type PathOptions } from './path.ts';
import { chance, clamp, logNormal, pick, type Rng, uniform, uniformInt } from './rng.ts';

/** A log-normal (median, sigma) clamped to [min, max] ms. */
export interface LogNormalMs {
  readonly median: number;
  readonly sigma: number;
  readonly min: number;
  readonly max: number;
}

/** Wait after a call settles before idle starts. */
export const IDLE_START_MS: LogNormalMs = { median: 1_500, sigma: 0.5, min: 400, max: 5_000 };
/** Active idle time per gap between calls; after it nothing is sent until the next call. */
export const IDLE_ACTIVE_CAP_MS: LogNormalMs = {
  median: 45_000,
  sigma: 0.4,
  min: 20_000,
  max: 120_000,
};
/** Rest between glances. No events: a resting mouse is silent. */
export const GLANCE_REST_MS: LogNormalMs = { median: 1_800, sigma: 0.7, min: 300, max: 9_000 };
/** Path model of unaimed movement: slower than an aimed reach, never overshooting. */
export const IDLE_PATH: Partial<PathOptions> = {
  overshootThreshold: Number.POSITIVE_INFINITY,
  spread: { min: 2, max: 60 },
  fittsIntercept: 250,
  fittsSlope: 150,
  steps: { min: 6, max: 30 },
  maxDurationMs: 1_500,
};
/** Following a line of text: hops along it. */
export const READ_LINE = {
  hops: { min: 2, max: 5 },
  hopPx: { min: 40, max: 160 },
  jitterY: 3,
  pause: { median: 220, sigma: 0.5, min: 120, max: 600 } satisfies LogNormalMs,
} as const;
/** The hand resting on the mouse: tiny moves inside the element under the pointer. */
export const MICRO = {
  moves: { min: 2, max: 6 },
  px: { min: 1, max: 6 },
  gapMs: { min: 30, max: 120 },
} as const;
/** Re-reading above: notches up (never more than 3 above the start), back down with this chance. */
export const REREAD = {
  notches: { min: 1, max: 3 },
  maxAbove: 3,
  returnChance: 0.6,
  minOffsetPx: 400,
} as const;
/** Glance mix on a calm page (the rest of 1 is a drift). */
export const GLANCE_MIX = { readLine: 0.55, drift: 0.25, reread: 0.2 } as const;
/** Cap on every driver call idle makes (ms): a slower page ends the episode. */
export const IDLE_CALL_TIMEOUT_MS = 1_000;
/** Cap on restoring the scroll offset before a tool runs (ms). */
export const IDLE_RESTORE_MAX_MS = 1_500;
/** Accuracy of the restored scroll offset (px). */
export const RESTORE_TOLERANCE_PX = 2;

/**
 * Reading selection (D-89; owner request, guarded): pressing on a line of plain text and dragging a
 * few words along it, the way people mark where they are reading. **Off**: the press is a real
 * click on the paragraph, and measured side effects followed (a document `click` listener opened a
 * popup, a non-ARIA "click outside" menu closed, a `beforeunload` page with an armed
 * `dismiss_next_dialog` aborted a later navigation). Built and tested; turned on only by an owner
 * decision.
 */
export const IDLE_SELECTION_ENABLED = false;
/** Chance that an idle episode may select at all (at most once in it). */
export const SELECTION_EPISODE_CHANCE = 0.25;
/** Chance per glance, in an episode that may select, that this glance is the selection. */
export const SELECTION_GLANCE_CHANCE = 0.35;
/** Least time between two selections of one session (ms). */
export const SELECTION_MIN_GAP_MS = 180_000;
/** Drag length along the line (px, uniform): a few words to a short sentence. */
export const SELECTION_DRAG_PX = { min: 50, max: 320 } as const;
/** Pause between arriving on the line and pressing, and between the drag and the release (ms). */
export const SELECTION_SETTLE_MS = { min: 120, max: 420 } as const;

/** One step of a glance. */
export type IdleStep =
  | { readonly kind: 'move'; readonly x: number; readonly y: number; readonly delayMs: number }
  | { readonly kind: 'wheel'; readonly dy: number; readonly delayMs: number }
  | { readonly kind: 'rest'; readonly ms: number };

/** A glance's kind (for tests and debug logs). */
export type GlanceKind = 'read-line' | 'drift' | 'reread' | 'return' | 'micro';

/** One glance: what it is and its steps. */
export interface Glance {
  readonly kind: GlanceKind;
  readonly steps: readonly IdleStep[];
}

/** What the planner knows beyond the view. */
export interface GlanceContext {
  /** Where the pointer is now. */
  readonly pointer: Vector;
  /** The tool the agent ran last (`hover`: micro-moves only, the hovered element stays hovered). */
  readonly lastTool: string;
  /** Pixels per wheel notch. */
  readonly notch: number;
  /** Sum of the wheel deltas idle sent in this gap (negative: the page is above where idle found it). */
  readonly netWheelY: number;
}

/** One draw of a {@link LogNormalMs}. */
export function drawMs(rng: Rng, spec: LogNormalMs): number {
  return Math.round(clamp(logNormal(rng, Math.log(spec.median), spec.sigma), spec.min, spec.max));
}

function pathSteps(rng: Rng, from: Vector, to: Vector): IdleStep[] {
  // The path's first point is where the pointer already is: dropped.
  return humanPath(from, to, rng, IDLE_PATH)
    .slice(1)
    .map((p) => ({ kind: 'move' as const, x: p.x, y: p.y, delayMs: p.delayMs }));
}

function lastPoint(steps: readonly IdleStep[], fallback: Vector): Vector {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.kind === 'move') return { x: step.x, y: step.y };
  }
  return fallback;
}

function pointOnLine(rng: Rng, line: IdleLine, fx: number): Vector {
  return {
    x: line.x + clamp(fx, 0.02, 0.98) * line.w,
    y: line.y + line.h / 2 + uniform(rng, -Math.min(3, line.h / 4), Math.min(3, line.h / 4)),
  };
}

function micro(rng: Rng, pointer: Vector, box: Rect | null): Glance {
  const steps: IdleStep[] = [];
  const area = box ?? { x: pointer.x - 6, y: pointer.y - 6, w: 12, h: 12 };
  let at = pointer;
  const count = uniformInt(rng, MICRO.moves.min, MICRO.moves.max);
  for (let i = 0; i < count; i++) {
    const length = uniform(rng, MICRO.px.min, MICRO.px.max);
    const angle = uniform(rng, 0, 2 * Math.PI);
    const x = clamp(at.x + Math.cos(angle) * length, area.x, area.x + area.w);
    const y = clamp(at.y + Math.sin(angle) * length, area.y, area.y + area.h);
    at = { x, y };
    steps.push({ kind: 'move', x, y, delayMs: uniformInt(rng, MICRO.gapMs.min, MICRO.gapMs.max) });
  }
  return { kind: 'micro', steps };
}

function readLine(rng: Rng, pointer: Vector, lines: readonly IdleLine[]): Glance {
  const line = pick(rng, lines);
  const steps: IdleStep[] = [];
  let fx = uniform(rng, 0.02, 0.3);
  steps.push(...pathSteps(rng, pointer, pointOnLine(rng, line, fx)));
  const hops = uniformInt(rng, READ_LINE.hops.min, READ_LINE.hops.max);
  for (let i = 0; i < hops; i++) {
    const hop = uniform(rng, READ_LINE.hopPx.min, READ_LINE.hopPx.max) / Math.max(1, line.w);
    if (fx + hop > 0.98) break;
    fx += hop;
    steps.push({ kind: 'rest', ms: drawMs(rng, READ_LINE.pause) });
    steps.push(...pathSteps(rng, lastPoint(steps, pointer), pointOnLine(rng, line, fx)));
  }
  return { kind: 'read-line', steps };
}

function drift(rng: Rng, pointer: Vector, lines: readonly IdleLine[]): Glance {
  const line = pick(rng, lines);
  return { kind: 'drift', steps: pathSteps(rng, pointer, pointOnLine(rng, line, rng.next())) };
}

/**
 * Plans one glance.
 *
 * - Not calm, last tool `hover`, or no line to read: micro-moves inside the element under the
 *   pointer, nothing else (an open menu stays open, a hover stays a hover).
 * - Otherwise read-line 0.55, drift 0.25, re-read 0.20. A re-read scrolls only **up**, never more
 *   than {@link REREAD}`.maxAbove` notches above where idle started, and comes back down with chance
 *   0.6; when idle left the page above its start, a re-read glance returns it instead. It needs an
 *   offset of at least 400 px (top-of-page loaders stay untouched); else it becomes a read-line.
 *   Never below the start: idle never reveals content the page has not shown.
 */
export function planGlance(rng: Rng, view: IdleView, ctx: GlanceContext): Glance {
  const pointer = ctx.pointer;
  if (!view.calm || ctx.lastTool === 'hover' || view.lines.length === 0) {
    return micro(rng, pointer, view.pointerBox);
  }
  const roll = rng.next();
  if (roll < GLANCE_MIX.readLine) return readLine(rng, pointer, view.lines);
  if (roll < GLANCE_MIX.readLine + GLANCE_MIX.drift) return drift(rng, pointer, view.lines);
  const mainLines = view.lines.filter((line) => line.main);
  if (mainLines.length === 0) return readLine(rng, pointer, view.lines);
  const onLine = (): IdleStep[] =>
    pathSteps(rng, pointer, pointOnLine(rng, pick(rng, mainLines), rng.next()));
  const above = -ctx.netWheelY;
  if (above > 0) {
    // Idle left the page above where it found it: wheel back down by exactly that, never below.
    return { kind: 'return', steps: [...onLine(), ...wheelSteps(rng, above, ctx.notch)] };
  }
  if (view.scroll.y < REREAD.minOffsetPx) return readLine(rng, pointer, view.lines);
  const notches = uniformInt(
    rng,
    REREAD.notches.min,
    Math.min(REREAD.notches.max, REREAD.maxAbove),
  );
  const steps: IdleStep[] = [...onLine(), ...wheelSteps(rng, -notches * ctx.notch, ctx.notch)];
  if (chance(rng, REREAD.returnChance)) {
    steps.push({ kind: 'rest', ms: drawMs(rng, REREAD_PAUSE_MS) });
    steps.push(...wheelSteps(rng, notches * ctx.notch, ctx.notch));
  }
  return { kind: 'reread', steps };
}

/** Reading pause between a re-read's scroll up and its return. */
export const REREAD_PAUSE_MS: LogNormalMs = { median: 1_400, sigma: 0.5, min: 500, max: 4_000 };

/** Wheel steps for `dy` in notches (exact remainder last), paced like a short flick. */
function wheelSteps(rng: Rng, dy: number, notch: number): IdleStep[] {
  const steps: IdleStep[] = [];
  const sign = Math.sign(dy);
  let left = Math.abs(dy);
  let first = true;
  while (left > 0) {
    const amount = Math.min(notch, left);
    left -= amount;
    steps.push({
      kind: 'wheel',
      dy: sign * amount,
      delayMs: first ? uniformInt(rng, 80, 300) : uniformInt(rng, 35, 140),
    });
    first = false;
  }
  return steps;
}

/** A reading selection: move onto the line, press at `from`, drag along `drag`, release. */
export interface SelectionPlan {
  /** The path onto the press point. */
  readonly approach: readonly IdleStep[];
  readonly from: Vector;
  readonly to: Vector;
  /** Pause on the press point before pressing (ms). */
  readonly settleMs: number;
  /** The drag, along the line, ending at `to`. */
  readonly drag: readonly IdleStep[];
  /** Pause before releasing (ms). */
  readonly releaseMs: number;
}

/** Plans a reading selection on one of the view's selectable lines, or `null` when none is long enough. */
export function planSelection(rng: Rng, view: IdleView, pointer: Vector): SelectionPlan | null {
  const lines = view.lines.filter(
    (line) => line.selectable && line.w >= SELECTION_DRAG_PX.min + 20,
  );
  if (lines.length === 0) return null;
  const line = pick(rng, lines);
  const y = line.y + line.h / 2;
  const length = Math.min(uniform(rng, SELECTION_DRAG_PX.min, SELECTION_DRAG_PX.max), line.w - 16);
  const startX = line.x + 8 + uniform(rng, 0, Math.max(0, line.w - 16 - length));
  const from = { x: startX, y };
  const to = { x: startX + length, y: y + uniform(rng, -1, 1) };
  const drag = humanPath(from, to, rng, { ...IDLE_PATH, spread: { min: 0, max: 2 } })
    .slice(1)
    .map((p) => ({
      kind: 'move' as const,
      x: p.x,
      y: clamp(p.y, line.y + 2, line.y + line.h - 2),
      delayMs: p.delayMs,
    }));
  return {
    approach: pathSteps(rng, pointer, from),
    from,
    to,
    settleMs: uniformInt(rng, SELECTION_SETTLE_MS.min, SELECTION_SETTLE_MS.max),
    drag,
    releaseMs: uniformInt(rng, SELECTION_SETTLE_MS.min / 2, SELECTION_SETTLE_MS.max / 2),
  };
}
