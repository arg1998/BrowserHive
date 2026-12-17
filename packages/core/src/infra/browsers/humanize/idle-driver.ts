/** @module infra/browsers/humanize/idle-driver — runs idle reading per session (D-89): armed after a tool call, glances while the agent thinks, stopped and put back before the next call, dropped on operator input. */

/**
 * States per session (spec 11 §2.7):
 *
 * - **off**: nothing runs. Entered on an operator's input (abort: the snapshot is dropped and nothing
 *   is put back, the operator's state is the truth), when the session is closed, when a call ends
 *   with no page to read (`close_session`), when the page stops being eligible, and when any idle
 *   driver call takes over {@link IDLE_CALL_TIMEOUT_MS}.
 * - **armed → active → still**: after the last of the session's calls settles, idle waits
 *   {@link IDLE_START_MS}, then glances with rests between them until {@link IDLE_ACTIVE_CAP_MS} has
 *   passed, then sends nothing until the next call.
 * - **held**: a tool call is running. `hold` stops the glance in flight (the awaited driver call
 *   finishes; every sleep is aborted), puts back what idle changed (the scroll offset, by wheel, to
 *   ±{@link RESTORE_TOLERANCE_PX}; a reading selection, cleared from the isolated world), bounded by
 *   {@link IDLE_RESTORE_MAX_MS}, and only then lets the call run. Concurrent holds share that one
 *   stop. The pointer is not put back (a person does not put the mouse back).
 *
 * **One hand per host.** Sessions of one template share one browser; a person has one hand, so a
 * glance runs only while no other session of the host is in a call or glancing.
 *
 * The glance executor gets the mouse as {@link IdleMouse} (move and wheel only): the type system
 * keeps every glance from pressing anything. The reading selection is the one exception, with its
 * own executor, its own guards (re-checked in the page right before the press) and its own switch
 * ({@link IDLE_SELECTION_ENABLED}).
 */

import { z } from 'zod';
import { serializeError } from '../../../kernel/errors/serialize-error.ts';
import type { Vector } from './bezier.ts';
import type { CursorTracker, Size } from './cursor.ts';
import {
  drawMs,
  GLANCE_REST_MS,
  IDLE_ACTIVE_CAP_MS,
  IDLE_CALL_TIMEOUT_MS,
  IDLE_PATH,
  IDLE_RESTORE_MAX_MS,
  IDLE_SELECTION_ENABLED,
  IDLE_START_MS,
  type IdleStep,
  planGlance,
  planSelection,
  RESTORE_TOLERANCE_PX,
  SELECTION_EPISODE_CHANCE,
  SELECTION_GLANCE_CHANCE,
  SELECTION_MIN_GAP_MS,
  type SelectionPlan,
} from './idle.ts';
import {
  FRAME_SETTLE,
  type IdleView,
  type PageScriptArg,
  pageScriptExpression,
} from './page-script.ts';
import { humanPath } from './path.ts';
import { chance, clamp, type Rng } from './rng.ts';
import { planWheel } from './wheel.ts';

/** The mouse a glance may drive: move and wheel, never a button. */
export interface IdleMouse {
  move(x: number, y: number): Promise<void>;
  wheel(deltaX: number, deltaY: number): Promise<void>;
}

/** The page surface idle needs (a structural subset of Patchright's `Page`). */
export interface IdlePage {
  readonly mouse: IdleMouse & { down(): Promise<void>; up(): Promise<void> };
  viewportSize(): Size | null;
  isClosed(): boolean;
}

/** What a settled call hands idle: the page to read on, and how to re-check that it may. */
export interface IdleNext {
  readonly page: IdlePage;
  /** The tool that just ran (`hover`: micro-moves only). */
  readonly lastTool: string;
  /**
   * A press cannot raise or focus a window (headless, exclusive): a reading selection is allowed.
   * Headed Chrome on Linux activates the window on every press, also over CDP (D-77).
   */
  readonly pressSafe: boolean;
  /** Re-checked before every step: the session is live, humanized, not held, the page active. */
  readonly eligible: () => boolean;
  /** Re-checked before every glance: the page's window is not the operator's (D-77). */
  readonly windowFree: () => Promise<boolean>;
}

/** Dependencies of {@link IdleController}. */
export interface IdleControllerDeps {
  readonly now: () => number;
  /** Resolves after `ms`, or rejects when `signal` aborts first. */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** The session's idle rng and its cursor tracker (shared with the tools' actions). */
  readonly stateOf: (sessionId: string) => { readonly rng: Rng; readonly tracker: CursorTracker };
  /** Evaluates one of BrowserHive's expressions in the page's isolated world. */
  readonly evaluateIsolated: (page: IdlePage, expression: string) => Promise<unknown>;
  /** Pixels per wheel notch. */
  readonly notch: number;
  /** Test seam: scales the waiting times (start, rests, cap, selection gap). Not configuration. */
  readonly timeScale?: number;
  /**
   * Test seam: a reading selection in every eligible episode (`always`, also while
   * `IDLE_SELECTION_ENABLED` is off) or never. Not configuration.
   */
  readonly selection?: 'always' | 'never';
  readonly debug?: (message: string, fields?: Record<string, unknown>) => void;
}

const RectSchema = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
/** The page answers through the isolated world, but its DOM shapes the values: validated. */
const IdleViewSchema = z.object({
  ready: z.boolean(),
  visible: z.boolean(),
  focused: z.boolean(),
  calm: z.boolean(),
  activeIsBody: z.boolean(),
  selectionEmpty: z.boolean(),
  documentKey: z.string(),
  viewport: z.object({ width: z.number(), height: z.number() }),
  scroll: z.object({
    target: z.enum(['window', 'element']),
    key: z.string(),
    x: z.number(),
    y: z.number(),
  }),
  lines: z.array(RectSchema.extend({ main: z.boolean(), selectable: z.boolean() })).max(24),
  pointerBox: RectSchema.nullable(),
});
const WheelPointSchema = z.object({
  point: z.object({ x: z.number(), y: z.number() }).nullable(),
});

/** A driver call took over {@link IDLE_CALL_TIMEOUT_MS}. */
class IdleTimeout extends Error {}

interface Episode {
  readonly controller: AbortController;
  readonly done: Promise<void>;
}

interface SessionIdle {
  holds: number;
  episode: Episode | null;
  stopping: Promise<void> | null;
  /** The page idle last acted on. */
  page: IdlePage | null;
  /** Wheel deltas idle sent since the last call (what a restore undoes). */
  netWheelY: number;
  /**
   * The document, the main scroller and its offset before idle's first wheel (`null`: idle has not
   * wheeled). A restore wheels only that scroller of that document.
   */
  snapshot: { readonly documentKey: string; readonly scrollKey: string; readonly y: number } | null;
  /** An episode stopped by an operator's input, still finishing its step in flight. */
  draining: Promise<void> | null;
  /** A reading selection idle made is still there. */
  selected: boolean;
  lastSelectionAt: number;
}

/** Runs idle reading for every session of one `PageActions`. */
export class IdleController {
  private readonly deps: IdleControllerDeps;
  private readonly sessions = new Map<string, SessionIdle>();
  /** Tool calls in flight per host key. */
  private readonly hostCalls = new Map<string, number>();
  /** The session glancing on a host key now. */
  private readonly hostGlance = new Map<string, string>();
  private readonly scale: number;

  constructor(deps: IdleControllerDeps) {
    this.deps = deps;
    this.scale = deps.timeScale ?? 1;
  }

  /**
   * A tool call of `sessionId` starts: stop idle and put back what it changed. Resolves once the
   * call may run; never rejects. Concurrent holds share one stop.
   */
  hold(sessionId: string, hostKey: string): Promise<void> {
    const s = this.state(sessionId);
    s.holds++;
    this.hostCalls.set(hostKey, (this.hostCalls.get(hostKey) ?? 0) + 1);
    if (s.stopping === null) {
      s.stopping = this.stopAndRestore(sessionId, s).finally(() => {
        s.stopping = null;
      });
    }
    return s.stopping;
  }

  /** The call ended; at the session's last one, idle arms on `next` (`null`: stays off). */
  release(sessionId: string, hostKey: string, next: IdleNext | null): void {
    // Every release pairs one hold: the host's count goes down even when the session was forgotten
    // meanwhile (closed or crashed during the call), or the template would never idle again.
    const calls = (this.hostCalls.get(hostKey) ?? 1) - 1;
    if (calls <= 0) this.hostCalls.delete(hostKey);
    else this.hostCalls.set(hostKey, calls);
    const s = this.sessions.get(sessionId);
    if (s === undefined) return;
    s.holds = Math.max(0, s.holds - 1);
    if (s.holds > 0 || next === null) return;
    this.arm(sessionId, s, hostKey, next);
  }

  /** An operator acted (takeover input): stop at once and drop what would be put back. */
  abort(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (s === undefined) return;
    const episode = s.episode;
    if (episode !== null) {
      episode.controller.abort();
      // The next call still waits for the step in flight (≤ 1 s), but puts nothing back.
      s.draining = episode.done;
    }
    s.episode = null;
    s.netWheelY = 0;
    s.snapshot = null;
    s.selected = false;
  }

  /** The session is gone. */
  forget(sessionId: string): void {
    this.abort(sessionId);
    this.sessions.delete(sessionId);
    for (const [key, owner] of this.hostGlance)
      if (owner === sessionId) this.hostGlance.delete(key);
  }

  /** True while an episode is running for `sessionId` (tests and diagnostics). */
  active(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.episode != null;
  }

  private state(sessionId: string): SessionIdle {
    let s = this.sessions.get(sessionId);
    if (s === undefined) {
      s = {
        holds: 0,
        episode: null,
        stopping: null,
        page: null,
        netWheelY: 0,
        snapshot: null,
        selected: false,
        lastSelectionAt: Number.NEGATIVE_INFINITY,
        draining: null,
      };
      this.sessions.set(sessionId, s);
    }
    return s;
  }

  private scaled(ms: number): number {
    return Math.max(1, Math.round(ms * this.scale));
  }

  private arm(sessionId: string, s: SessionIdle, hostKey: string, next: IdleNext): void {
    s.episode?.controller.abort();
    const controller = new AbortController();
    const episode: Episode = {
      controller,
      done: this.run(sessionId, s, hostKey, next, controller.signal)
        .catch((err: unknown) => {
          if (!controller.signal.aborted)
            this.deps.debug?.('idle stopped', { err: serializeError(err) });
        })
        .finally(() => {
          if (this.hostGlance.get(hostKey) === sessionId) this.hostGlance.delete(hostKey);
          if (s.episode === episode) s.episode = null;
        }),
    };
    s.episode = episode;
  }

  private async stopAndRestore(sessionId: string, s: SessionIdle): Promise<void> {
    const episode = s.episode;
    if (episode !== null) {
      episode.controller.abort();
      await episode.done;
    }
    const draining = s.draining;
    if (draining !== null) {
      await draining;
      s.draining = null;
    }
    const page = s.page;
    if (page !== null && !page.isClosed() && (s.netWheelY !== 0 || s.selected)) {
      const controller = new AbortController();
      const done = new AbortController();
      this.deps.sleep(IDLE_RESTORE_MAX_MS, done.signal).then(
        () => controller.abort(),
        () => undefined,
      );
      try {
        await this.restore(sessionId, s, page, controller.signal);
      } catch (err) {
        this.deps.debug?.('idle restore incomplete', { err: serializeError(err) });
      } finally {
        done.abort();
      }
    }
    s.netWheelY = 0;
    s.snapshot = null;
    s.selected = false;
  }

  /** Bounds one driver call by {@link IDLE_CALL_TIMEOUT_MS}. */
  private async bounded<T>(call: Promise<T>): Promise<T> {
    const cancel = new AbortController();
    const timeout = this.deps.sleep(IDLE_CALL_TIMEOUT_MS, cancel.signal).then(() => {
      throw new IdleTimeout('idle driver call timed out');
    });
    timeout.catch(() => undefined);
    try {
      return await Promise.race([call, timeout]);
    } finally {
      cancel.abort();
    }
  }

  private async script(page: IdlePage, arg: PageScriptArg): Promise<unknown> {
    return await this.bounded(this.deps.evaluateIsolated(page, pageScriptExpression(arg)));
  }

  private async readView(page: IdlePage, pointer: Vector | null): Promise<IdleView | null> {
    const parsed = IdleViewSchema.safeParse(
      await this.script(page, {
        op: 'view',
        pointer: pointer === null ? null : { x: Math.round(pointer.x), y: Math.round(pointer.y) },
      }),
    );
    return parsed.success ? parsed.data : null;
  }

  private pointerOf(sessionId: string, page: IdlePage): Vector {
    const { tracker, rng } = this.deps.stateOf(sessionId);
    return tracker.get(page, page.viewportSize() ?? { width: 1280, height: 720 }, rng);
  }

  private hostBusy(hostKey: string, sessionId: string): boolean {
    if ((this.hostCalls.get(hostKey) ?? 0) > 0) return true;
    const glancing = this.hostGlance.get(hostKey);
    return glancing !== undefined && glancing !== sessionId;
  }

  private async run(
    sessionId: string,
    s: SessionIdle,
    hostKey: string,
    next: IdleNext,
    signal: AbortSignal,
  ): Promise<void> {
    const { rng } = this.deps.stateOf(sessionId);
    const sleep = (ms: number): Promise<void> => this.deps.sleep(ms, signal);
    await sleep(this.scaled(drawMs(rng, IDLE_START_MS)));
    const began = this.deps.now();
    const cap = this.scaled(drawMs(rng, IDLE_ACTIVE_CAP_MS));
    const page = next.page;
    const forced = this.deps.selection;
    const selectChance = (p: number): boolean =>
      forced === 'always' ? true : forced === 'never' ? false : chance(rng, p);
    let maySelect =
      (IDLE_SELECTION_ENABLED || forced === 'always') &&
      next.pressSafe &&
      selectChance(SELECTION_EPISODE_CHANCE) &&
      this.deps.now() - s.lastSelectionAt >= this.scaled(SELECTION_MIN_GAP_MS);
    while (!signal.aborted && this.deps.now() - began < cap) {
      if (page.isClosed() || !next.eligible() || !(await this.bounded(next.windowFree()))) return;
      if (signal.aborted) return;
      if (this.hostBusy(hostKey, sessionId)) {
        await sleep(this.scaled(drawMs(rng, GLANCE_REST_MS)));
        continue;
      }
      this.hostGlance.set(hostKey, sessionId);
      try {
        const view = await this.readView(page, this.pointerOf(sessionId, page));
        if (signal.aborted) return;
        if (view?.ready && view.visible && view.focused) {
          s.page = page;
          if (
            s.snapshot !== null &&
            (s.snapshot.documentKey !== view.documentKey ||
              s.snapshot.scrollKey !== view.scroll.key)
          ) {
            // The page navigated by itself, or its main scroller changed (a modal locked the
            // document): there is nothing of idle's to put back.
            s.snapshot = null;
            s.netWheelY = 0;
            s.selected = false;
          }
          const select =
            maySelect &&
            view.calm &&
            next.lastTool !== 'hover' &&
            view.activeIsBody &&
            view.selectionEmpty &&
            selectChance(SELECTION_GLANCE_CHANCE)
              ? planSelection(rng, view, this.pointerOf(sessionId, page))
              : null;
          if (select !== null) {
            maySelect = false;
            s.lastSelectionAt = this.deps.now();
            await this.select(sessionId, s, page, select, view, signal, next.eligible);
          } else {
            const glance = planGlance(rng, view, {
              pointer: this.pointerOf(sessionId, page),
              lastTool: next.lastTool,
              notch: this.deps.notch,
              netWheelY: s.netWheelY,
            });
            this.deps.debug?.('idle glance', { kind: glance.kind, steps: glance.steps.length });
            await this.perform(
              sessionId,
              s,
              page,
              page.mouse,
              glance.steps,
              view,
              signal,
              next.eligible,
            );
            if (!next.eligible()) return;
          }
        }
      } finally {
        if (this.hostGlance.get(hostKey) === sessionId) this.hostGlance.delete(hostKey);
      }
      await sleep(this.scaled(drawMs(rng, GLANCE_REST_MS)));
    }
  }

  /** Runs a glance's steps. `mouse` is {@link IdleMouse}: no button can be pressed here. */
  private async perform(
    sessionId: string,
    s: SessionIdle,
    page: IdlePage,
    mouse: IdleMouse,
    steps: readonly IdleStep[],
    view: IdleView,
    signal: AbortSignal,
    eligible: () => boolean,
  ): Promise<void> {
    const { tracker } = this.deps.stateOf(sessionId);
    const viewport = page.viewportSize() ?? view.viewport;
    for (const step of steps) {
      if (signal.aborted || !eligible()) return;
      if (step.kind === 'rest') {
        await this.deps.sleep(step.ms, signal);
      } else if (step.kind === 'move') {
        if (step.delayMs > 0) await this.deps.sleep(step.delayMs, signal);
        const x = clamp(step.x, 0, viewport.width - 1);
        const y = clamp(step.y, 0, viewport.height - 1);
        await this.bounded(mouse.move(x, y));
        tracker.set(page, { x, y });
      } else {
        if (step.delayMs > 0) await this.deps.sleep(step.delayMs, signal);
        s.snapshot ??= {
          documentKey: view.documentKey,
          scrollKey: view.scroll.key,
          y: view.scroll.y,
        };
        // Counted before it is sent: a wheel whose call times out still lands, and is put back.
        s.netWheelY += step.dy;
        await this.bounded(mouse.wheel(0, step.dy));
      }
    }
  }

  /**
   * The reading selection: onto the line, re-check in the page that the press lands on plain text
   * of one paragraph with nothing focused and nothing selected, press, drag along the line, release.
   * The release always runs once the press did.
   */
  private async select(
    sessionId: string,
    s: SessionIdle,
    page: IdlePage,
    plan: SelectionPlan,
    view: IdleView,
    signal: AbortSignal,
    eligible: () => boolean,
  ): Promise<void> {
    await this.perform(sessionId, s, page, page.mouse, plan.approach, view, signal, eligible);
    await this.deps.sleep(plan.settleMs, signal);
    if (!eligible()) return;
    const ok = await this.script(page, {
      op: 'probe-selection',
      from: { x: Math.round(plan.from.x), y: Math.round(plan.from.y) },
      to: { x: Math.round(plan.to.x), y: Math.round(plan.to.y) },
    });
    if (ok !== true || signal.aborted) {
      this.deps.debug?.('idle selection skipped');
      return;
    }
    const { tracker } = this.deps.stateOf(sessionId);
    await this.bounded(page.mouse.move(plan.from.x, plan.from.y));
    tracker.set(page, plan.from);
    await this.bounded(page.mouse.down());
    s.selected = true;
    try {
      for (const step of plan.drag) {
        if (step.kind !== 'move') continue;
        if (step.delayMs > 0) await this.deps.sleep(step.delayMs, signal);
        await this.bounded(page.mouse.move(step.x, step.y));
        tracker.set(page, { x: step.x, y: step.y });
      }
      await this.deps.sleep(plan.releaseMs, signal);
    } finally {
      await this.bounded(page.mouse.up());
    }
    this.deps.debug?.('idle selection');
  }

  /**
   * The view once the scroll has landed: a wheel's acknowledgement comes before the main frame that
   * applies it, which can come 200 ms later on a slow host (macOS CI, measured; two reads 34 ms apart
   * then agree on the stale offset). So the page renders two frames first (`FRAME_SETTLE`), then the
   * view is read until two reads agree.
   */
  private async settledView(page: IdlePage, signal: AbortSignal): Promise<IdleView | null> {
    await this.script(page, { op: 'frames', ...FRAME_SETTLE }).catch(() => undefined);
    let last = await this.readView(page, null);
    for (let i = 1; i < 8 && last !== null && !signal.aborted; i++) {
      await this.deps.sleep(34, signal);
      const next = await this.readView(page, null);
      if (next === null || next.scroll.y === last.scroll.y) return next;
      last = next;
    }
    return last;
  }

  /** Clears idle's selection and wheels the main scroller back to where idle found it. */
  private async restore(
    sessionId: string,
    s: SessionIdle,
    page: IdlePage,
    signal: AbortSignal,
  ): Promise<void> {
    if (s.selected) {
      await this.script(page, { op: 'clear-selection' });
      s.selected = false;
    }
    const snapshot = s.snapshot;
    if (s.netWheelY === 0 || snapshot === null || signal.aborted) return;
    const { rng, tracker } = this.deps.stateOf(sessionId);
    const pointer = this.pointerOf(sessionId, page);
    const view = await this.settledView(page, signal);
    if (view === null || view.documentKey !== snapshot.documentKey) return;
    // Another scroller is the main one now (a modal set `overflow: hidden` on the document): never
    // wheel the new one by the old one's distance.
    if (view.scroll.key !== snapshot.scrollKey) return;
    const delta = snapshot.y - view.scroll.y;
    if (Math.abs(delta) <= RESTORE_TOLERANCE_PX) return;
    const at = WheelPointSchema.safeParse(
      await this.script(page, {
        op: 'wheel-point',
        scroller: 'main',
        pointer: { x: Math.round(pointer.x), y: Math.round(pointer.y) },
      }),
    );
    const point = at.success ? at.data.point : null;
    if (point === null) return;
    if (point.x !== Math.round(pointer.x) || point.y !== Math.round(pointer.y)) {
      const path = humanPath(pointer, point, rng, { ...IDLE_PATH, maxDurationMs: 350 });
      for (const step of path.slice(1)) {
        if (signal.aborted) return;
        if (step.delayMs > 0) await this.deps.sleep(step.delayMs, signal);
        await this.bounded(page.mouse.move(step.x, step.y));
        tracker.set(page, { x: step.x, y: step.y });
      }
    }
    const plan = planWheel(0, delta, rng, { notch: this.deps.notch, fast: true });
    for (const step of plan.steps) {
      if (signal.aborted) return;
      if (step.delayMs > 0) await this.deps.sleep(step.delayMs, signal);
      await this.bounded(page.mouse.wheel(step.dx, step.dy));
    }
    const after = await this.settledView(page, signal);
    if (after === null || after.documentKey !== snapshot.documentKey) return;
    if (after.scroll.key !== snapshot.scrollKey) return;
    const error = snapshot.y - after.scroll.y;
    if (Math.abs(error) > RESTORE_TOLERANCE_PX && !signal.aborted) {
      await this.bounded(page.mouse.wheel(0, error));
    }
    const final = await this.settledView(page, signal);
    if (final !== null && Math.abs(snapshot.y - final.scroll.y) > RESTORE_TOLERANCE_PX) {
      this.deps.debug?.('idle restore off', { want: snapshot.y, got: final.scroll.y });
    }
  }
}
