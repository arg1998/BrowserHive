/** @module infra/browsers/humanize/approach — bringing an off-screen target into view with the wheel, as a person does, instead of `scrollIntoViewIfNeeded` (D-89). */

/**
 * `scrollIntoViewIfNeeded` moves the page with a `scroll` event and no `wheel`: on a long page every
 * humanized click used to arrive as a scroll with no cause, then a curved path. Here the pointer
 * moves over the scroller that clips the target (the document, or the nearest scrolling ancestor),
 * and the wheel turns in notches until the target's centre sits at 30–60 % of the viewport height.
 * At most three rounds; whatever is left (a sticky layout, a carousel with `overflow: hidden`, a
 * page that cancels wheels) falls back to `scrollIntoViewIfNeeded`.
 */

import { sleep as defaultSleep, type Sleep } from './clock.ts';
import {
  type BoundingBox,
  type CursorPage,
  type CursorTracker,
  moveTo,
  scrollBy,
} from './cursor.ts';
import { IDLE_PATH } from './idle.ts';
import { type WheelPoint, wheelTargetOf } from './page-script.ts';
import type { Rng } from './rng.ts';
import { landingFraction } from './wheel.ts';

/** The locator surface {@link bringIntoView} needs. A structural subset of Playwright's. */
export interface ApproachLocator {
  waitFor(options: { state: 'visible'; timeout?: number }): Promise<void>;
  boundingBox(options?: { timeout?: number }): Promise<BoundingBox | null>;
  scrollIntoViewIfNeeded(options?: { timeout?: number }): Promise<void>;
  evaluate<R, A>(
    fn: (el: Element, arg: A) => R,
    arg: A,
    options?: { timeout?: number },
  ): Promise<R>;
}

/** Margin (px) a target box must keep from the viewport's edges to count as in view. */
export const IN_VIEW_MARGIN_PX = 8;
/** Wheel rounds before the native fallback. */
export const APPROACH_ROUNDS = 3;

/** Inputs to {@link bringIntoView}. */
export interface ApproachParams {
  readonly page: CursorPage;
  readonly locator: ApproachLocator;
  readonly tracker: CursorTracker;
  readonly rng: Rng;
  readonly sleep?: Sleep;
  /** The caller's timeout (ms, `0` = none). */
  readonly timeout: number;
  /** Time the wheel may take in total (ms); absent: no budget. */
  readonly budgetMs?: number;
}

/** True when `box` sits in the viewport with the margin (a box taller than it: its top does). */
export function inView(box: BoundingBox, viewport: { width: number; height: number }): boolean {
  const m = IN_VIEW_MARGIN_PX;
  const xOk =
    box.width > viewport.width - 2 * m
      ? box.x >= m && box.x < viewport.width - m
      : box.x >= m && box.x + box.width <= viewport.width - m;
  const yOk =
    box.height > viewport.height - 2 * m
      ? box.y >= m && box.y < viewport.height - m
      : box.y >= m && box.y + box.height <= viewport.height - m;
  return xOk && yOk;
}

/** Polls between reads after a wheel (ms) and how many reads at most. */
export const SCROLL_SETTLE = { pollMs: 34, reads: 8 } as const;

/**
 * The box once the scroll has landed. A wheel's acknowledgement can come before the frame that
 * applies its scroll (measured: a box read right after the last notch was one notch stale), so the
 * box is read until two reads agree.
 */
async function settledBox(
  locator: ApproachLocator,
  timeout: number,
  wait: Sleep,
): Promise<BoundingBox | null> {
  let last = await locator.boundingBox({ timeout });
  for (let i = 1; i < SCROLL_SETTLE.reads && last !== null; i++) {
    await wait(SCROLL_SETTLE.pollMs);
    const next = await locator.boundingBox({ timeout });
    if (next === null) return null;
    if (Math.abs(next.x - last.x) < 0.5 && Math.abs(next.y - last.y) < 0.5) return next;
    last = next;
  }
  return last;
}

/**
 * Brings the target into view by wheel and returns its box, or `null` when it has none (hidden,
 * detached, zero-sized: the caller's native path reports that). Waits for the element to be
 * visible first (Playwright's own wait).
 */
export async function bringIntoView(params: ApproachParams): Promise<BoundingBox | null> {
  const { page, locator, rng } = params;
  const timeout = params.timeout;
  const wait = params.sleep ?? defaultSleep;
  await locator.waitFor({ state: 'visible', timeout });
  let box = await locator.boundingBox({ timeout });
  if (box === null) return null;
  const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
  let budget = params.budgetMs;
  for (let round = 0; round < APPROACH_ROUNDS && !inView(box, viewport); round++) {
    const fraction = landingFraction(rng);
    const dy =
      box.y >= IN_VIEW_MARGIN_PX && box.y + box.height <= viewport.height - IN_VIEW_MARGIN_PX
        ? 0
        : box.height > viewport.height
          ? box.y - viewport.height * 0.15
          : box.y + box.height / 2 - viewport.height * fraction;
    const dx =
      box.x >= IN_VIEW_MARGIN_PX && box.x + box.width <= viewport.width - IN_VIEW_MARGIN_PX
        ? 0
        : box.x + box.width / 2 - viewport.width / 2;
    const axes: ('x' | 'y')[] = [
      ...(dy !== 0 ? (['y'] as const) : []),
      ...(dx !== 0 ? (['x'] as const) : []),
    ];
    if (axes.length === 0) break;
    const pointer = params.tracker.get(page, viewport, rng);
    const target: WheelPoint = await locator.evaluate(
      wheelTargetOf,
      { axes, pointer: { x: Math.round(pointer.x), y: Math.round(pointer.y) } },
      { timeout },
    );
    if (target.point === null) break;
    if (target.point.x !== Math.round(pointer.x) || target.point.y !== Math.round(pointer.y)) {
      await moveTo(page, params.tracker, target.point, {
        rng,
        sleep: wait,
        path: IDLE_PATH,
      });
    }
    const started = Date.now();
    await scrollBy(page, dx, dy, {
      rng,
      sleep: wait,
      ...(budget !== undefined && { budgetMs: Math.max(0, budget) }),
    });
    if (budget !== undefined) budget -= Date.now() - started;
    const before = box;
    box = await settledBox(locator, timeout, wait);
    if (box === null) return null;
    // The wheel moved nothing (the page cancels wheels, or the scroller is at its end).
    if (Math.abs(box.y - before.y) < 1 && Math.abs(box.x - before.x) < 1) break;
  }
  if (!inView(box, viewport)) {
    await locator.scrollIntoViewIfNeeded({ timeout });
    box = await locator.boundingBox({ timeout });
  }
  return box;
}
