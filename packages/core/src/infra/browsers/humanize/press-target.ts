/** @module infra/browsers/humanize/press-target — never press on the wrong element (D-89): before a humanized press the landing point is hit-tested in the isolated world; a covered point is replaced by a free one, the pointer steps off what covers it, and after bounded tries the call goes native. */

/**
 * A curved path can cross something that opens on hover (a navigation menu) whose open list then
 * covers the target: pressing at the planned point would activate the menu item instead (measured on
 * the `/humanize` fixture, 1 run in ~15). Playwright's native click checks the hit target before it
 * presses and retries; the humanized press must not do less.
 */

import { sleep as defaultSleep, type Sleep } from './clock.ts';
import { type BoundingBox, type CursorPage, type CursorTracker, moveTo } from './cursor.ts';
import { IDLE_PATH } from './idle.ts';
import type { Rng } from './rng.ts';

/** Presses tried before handing the call to the native path. */
export const PRESS_ATTEMPTS = 3;
/** Pause after stepping off a covering element, for a hover menu to close (ms). */
export const COVER_CLEAR_MS = 250;
/** A box that moved more than this (px) since the point was planned is followed before the press. */
export const MOVED_PX = 1;

/** What {@link pressProbe} answers. Offsets are relative to the target's own box. */
export interface PressProbe {
  /** The point hits the target (or an element inside it). */
  readonly ok: boolean;
  /** A point inside the target that does hit it (inset 15 %), or `null` when none does. */
  readonly free: { readonly ox: number; readonly oy: number } | null;
  /** The box of what covers the point, or `null` when nothing covers it. */
  readonly cover: {
    readonly ox: number;
    readonly oy: number;
    readonly w: number;
    readonly h: number;
  } | null;
}

/**
 * Runs on the target element (a `locator.evaluate`, isolated world, the element's own frame). Self-
 * contained. The point is given relative to the element's box, so a frame's offset does not matter.
 */
export function pressProbe(
  el: Element,
  arg: { readonly ox: number; readonly oy: number },
): PressProbe {
  const root = el.getRootNode();
  const scope: { elementFromPoint(x: number, y: number): Element | null } =
    root instanceof ShadowRoot ? root : el.ownerDocument;
  const r = el.getBoundingClientRect();
  const hits = (x: number, y: number): Element | null => scope.elementFromPoint(x, y);
  const inside = (hit: Element | null): boolean => hit !== null && (hit === el || el.contains(hit));
  const hit = hits(r.left + arg.ox, r.top + arg.oy);
  if (inside(hit)) return { ok: true, free: null, cover: null };
  let free: { ox: number; oy: number } | null = null;
  for (const fy of [0.5, 0.3, 0.7, 0.15, 0.85]) {
    for (const fx of [0.5, 0.3, 0.7, 0.15, 0.85]) {
      if (free !== null) break;
      if (inside(hits(r.left + r.width * fx, r.top + r.height * fy))) {
        free = { ox: r.width * fx, oy: r.height * fy };
      }
    }
  }
  const c = hit?.getBoundingClientRect() ?? null;
  return {
    ok: false,
    free,
    cover: c === null ? null : { ox: c.left - r.left, oy: c.top - r.top, w: c.width, h: c.height },
  };
}

/** The locator surface the check needs. */
export interface ProbeLocator {
  evaluate<R, A>(
    fn: (el: Element, arg: A) => R,
    arg: A,
    options?: { timeout?: number },
  ): Promise<R>;
  boundingBox(options?: { timeout?: number }): Promise<BoundingBox | null>;
}

/** Inputs to {@link reachPressPoint}. */
export interface ReachParams {
  readonly page: CursorPage;
  readonly locator: ProbeLocator;
  readonly tracker: CursorTracker;
  readonly rng: Rng;
  readonly sleep?: Sleep;
  readonly timeout: number;
  readonly box: BoundingBox;
  /** The first point to try (viewport coordinates). */
  readonly first: { readonly x: number; readonly y: number };
  /** The caller fixed the point (`click` `position`): no other point may be chosen. */
  readonly fixed: boolean;
  /** Pause on the point before the check (the settle before a press). */
  readonly settle: () => number;
}

/**
 * Moves onto the target and makes sure the point hits it. Returns the point when a press there lands
 * on the target, or `null` when it stays covered after {@link PRESS_ATTEMPTS} (or cannot be checked):
 * the caller then runs the native call, never a press.
 */
export async function reachPressPoint(
  params: ReachParams,
): Promise<{ readonly x: number; readonly y: number } | null> {
  const wait = params.sleep ?? defaultSleep;
  const move = (to: { x: number; y: number }, path?: typeof IDLE_PATH) =>
    moveTo(params.page, params.tracker, to, {
      rng: params.rng,
      sleep: wait,
      ...(path !== undefined && { path }),
    });
  let box = params.box;
  let point = params.first;
  for (let attempt = 0; attempt < PRESS_ATTEMPTS; attempt++) {
    await move(point);
    await wait(params.settle());
    // The check below is relative to the element's box, so it cannot see the element move: a box
    // read before a scroll landed (one notch stale on macOS CI, measured) passed it and the press
    // missed. Read the box again; when it moved, follow it with the same offset and check there.
    const now = await params.locator.boundingBox({ timeout: params.timeout }).catch(() => null);
    if (now === null) return null;
    if (Math.abs(now.x - box.x) > MOVED_PX || Math.abs(now.y - box.y) > MOVED_PX) {
      point = { x: now.x + (point.x - box.x), y: now.y + (point.y - box.y) };
      box = now;
      continue;
    }
    let probe: PressProbe;
    try {
      probe = await params.locator.evaluate(
        pressProbe,
        { ox: point.x - box.x, oy: point.y - box.y },
        { timeout: params.timeout },
      );
    } catch {
      return null;
    }
    if (probe.ok) return point;
    if (attempt === PRESS_ATTEMPTS - 1) break;
    if (probe.cover !== null) {
      // Step off what covers the point (a hover menu stays open while the pointer is on it):
      // just past the side of the cover nearest to the pointer, then give it a moment to close.
      const c = probe.cover;
      const left = box.x + c.ox;
      const top = box.y + c.oy;
      const exits = [
        { x: left - 12, y: point.y, d: point.x - left },
        { x: left + c.w + 12, y: point.y, d: left + c.w - point.x },
        { x: point.x, y: top - 12, d: point.y - top },
        { x: point.x, y: top + c.h + 12, d: top + c.h - point.y },
      ].sort((a, b) => a.d - b.d);
      const viewport = params.page.viewportSize() ?? { width: 1280, height: 720 };
      const exit = exits.find(
        (e) => e.x >= 0 && e.y >= 0 && e.x < viewport.width && e.y < viewport.height,
      );
      if (exit !== undefined) await move(exit, IDLE_PATH);
      await wait(COVER_CLEAR_MS);
    }
    const fresh = await params.locator.boundingBox({ timeout: params.timeout }).catch(() => null);
    if (fresh === null) return null;
    box = fresh;
    if (params.fixed) {
      point = {
        x: box.x + (params.first.x - params.box.x),
        y: box.y + (params.first.y - params.box.y),
      };
    } else if (probe.free !== null) {
      point = { x: box.x + probe.free.ox, y: box.y + probe.free.oy };
    } else {
      // Nothing was free (all of it covered): after stepping off, try the middle portion again.
      point = {
        x: box.x + box.width * (0.3 + 0.4 * params.rng.next()),
        y: box.y + box.height * (0.3 + 0.4 * params.rng.next()),
      };
    }
  }
  return null;
}
