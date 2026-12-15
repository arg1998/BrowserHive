/** @module ports/page-actions — driver-side page helpers the tool layer needs but may not import from `infra/browsers`: main-world evaluate, humanize decorators, driver error classification. */

import type { Page } from 'patchright';
import type { AppError } from '../kernel/errors/app-error.ts';

/** Shared inputs of every humanized pointer action. */
export interface PointerActionInput {
  readonly page: Page;
  /** The caller's timeout for this tool call in ms (`0` = no timeout). */
  readonly timeout: number;
  readonly selector: string;
  /** The exact native Playwright call to run when humanization cannot or should not proceed. */
  readonly native: () => Promise<void>;
}

/** `click` decorator input. */
export interface HumanClickInput extends PointerActionInput {
  readonly button?: 'left' | 'right' | 'middle';
  readonly clickCount?: number;
  readonly modifiers?: readonly string[];
  readonly position?: { readonly x: number; readonly y: number };
}

/** `type_text` decorator input. */
export interface HumanTypeInput extends PointerActionInput {
  readonly text: string;
  /** Focuses the field the way a person would (a humanized click). */
  readonly focus: () => Promise<void>;
  /** Progress callback (typed, total) for long texts. */
  readonly onProgress?: (typed: number, total: number) => void;
}

/** `fill` decorator input. */
export interface HumanFillInput extends PointerActionInput {
  readonly value: string;
  /** Progress callback (typed, total) for long values. */
  readonly onProgress?: (typed: number, total: number) => void;
}

/** What a settled tool call hands idle reading (D-89): the page, and how to re-check it may read. */
export interface IdleArm {
  readonly page: Page;
  /** The tool that just ran (`hover`: idle only rests the hand on the hovered element). */
  readonly lastTool: string;
  /** A press can neither raise nor focus a window (exclusive, headless): reading selection allowed. */
  readonly pressSafe: boolean;
  /** Re-checked before every idle step: live, humanized, not held by a site, the page still active. */
  readonly eligible: () => boolean;
  /** Re-checked before every glance: the page's window is not the operator's (D-77). */
  readonly windowFree: () => Promise<boolean>;
}

/** `scroll(mode='by')` decorator input. */
export interface HumanScrollInput {
  readonly page: Page;
  readonly deltaX: number;
  readonly deltaY: number;
  /** Move the pointer here first (a scroll container's visible centre): the wheel scrolls what is under it. */
  readonly at?: { readonly x: number; readonly y: number };
  /** Time the wheel may take (ms); the rest is returned. */
  readonly budgetMs?: number;
}

/** What the caller knows about a failed driver call (fills the detail slots the prose lacks). */
export interface DriverErrorContext {
  readonly selector?: string;
  readonly url?: string;
  readonly timeoutMs?: number;
  readonly tabId?: string;
  readonly sessionId?: string;
  /** Human label of the awaited condition (`selector '#x' to be visible`, `load state`). */
  readonly what?: string;
}

/** A BrowserHive-owned DOM read (never agent code, so the evaluate gate does not apply). */
export interface PageReadRequest {
  /** `text`: the readable-text walk (`get_text`); `outer_html`: the element's `outerHTML`. */
  readonly kind: 'text' | 'outer_html';
  /** Driver selector; the first match is read. Omitted: the default root (text) or the document. */
  readonly selector?: string;
  /** Budget of the read in ms (`0` = no timeout). */
  readonly timeoutMs: number;
}

/** Outcome of a {@link PageReadRequest}. `world` says where it ran (`main` only as a fallback). */
export type PageReadResult =
  | { readonly found: false }
  | { readonly found: true; readonly value: string; readonly world: 'isolated' | 'main' };

/**
 * The page-interaction seam between `interface/mcp/tools` and `infra/browsers`. Composition
 * implements it with `evaluateMainWorld`, the humanize layer (one seeded rng and cursor tracker per
 * session) and `classifyDriverError`; tests implement it with pass-through fakes.
 */
export interface PageActions {
  /**
   * Evaluates a JavaScript **expression string** in the page's main world regardless of driver
   * (Patchright isolates `evaluate` by default; `isolatedEvaluate` comes from the session handle).
   */
  evaluate(page: Page, isolatedEvaluate: boolean, expression: string): Promise<unknown>;
  /**
   * Runs one of BrowserHive's own DOM reads in an isolated world where the driver allows it, so page
   * scripts can neither observe nor alter it (spec 02 §3.6). `found: false` when `selector` matches
   * nothing.
   */
  readPage(
    page: Page,
    isolatedEvaluate: boolean,
    request: PageReadRequest,
  ): Promise<PageReadResult>;
  /** Humanized click (curved path, dwell); falls back to `native` when it cannot proceed. */
  humanClick(sessionId: string, input: HumanClickInput): Promise<void>;
  /** Humanized hover. */
  humanHover(sessionId: string, input: PointerActionInput): Promise<void>;
  /** Humanized typing (log-normal cadence, corrected typos). */
  humanType(sessionId: string, input: HumanTypeInput): Promise<void>;
  /**
   * Humanized relative scroll via real wheel notches. Resolves with what was not wheeled (over 60
   * notches or the budget), for the caller to scroll natively.
   */
  humanScroll(
    sessionId: string,
    input: HumanScrollInput,
  ): Promise<{ readonly x: number; readonly y: number }>;
  /** Humanized `fill`: typed into text-like fields, native for every other field. */
  humanFill(sessionId: string, input: HumanFillInput): Promise<void>;
  /** A key hold (ms) for a humanized `press_key`. */
  keyHoldMs(sessionId: string): number;
  /**
   * Brings the element into view by wheel and moves the pointer onto it without pressing
   * (`select_option`, `drag_and_drop`). The point relative to the element's box and a step count
   * (8–20) for a drag that starts there, or `null` (the native call that follows reports why).
   * Never throws.
   */
  approach(
    sessionId: string,
    input: Omit<PointerActionInput, 'native'>,
  ): Promise<{ readonly x: number; readonly y: number; readonly steps: number } | null>;
  /** `scroll(mode='selector')` humanized: by wheel, `native` for what the wheel cannot reach. */
  humanScrollIntoView(sessionId: string, input: PointerActionInput): Promise<void>;
  /** A point whose wheel scrolls the document (not an inner scroller, not a link); `null`: none. */
  documentWheelPoint(
    sessionId: string,
    page: Page,
  ): Promise<{ readonly x: number; readonly y: number } | null>;
  /**
   * A tool call of the session starts (D-89): idle reading stops and what it changed is put back
   * (scroll offset, a reading selection). Resolves when the call may run; never rejects.
   * `hostKey`: the template id for a template session (one hand per browser), else the session id.
   */
  idleHold(sessionId: string, hostKey: string): Promise<void>;
  /** The call ended: at the session's last one, idle arms on `next` (`null`: stays off). */
  idleRelease(sessionId: string, hostKey: string, next: IdleArm | null): void;
  /** Operator input: idle stops at once and puts nothing back (the operator's state is the truth). */
  idleAbort(sessionId: string): void;
  /** Estimated wall-clock cost of humanizing `text`, so a caller can size its timeout. */
  estimateTypingMs(text: string): number;
  /**
   * Records a pointer position the agent did not produce (an operator's takeover input), so the
   * next humanized move starts from where the cursor really is.
   */
  observeExternalMove(sessionId: string, page: Page, x: number, y: number): void;
  /** Drops the cursor mirror of `page` (after a viewport resize). */
  invalidateCursor(sessionId: string, page: Page): void;
  /** Releases per-session humanize state (idle reading included) once the session is gone. */
  forgetSession(sessionId: string): void;
  /** Maps a Playwright error onto a registry `AppError`, or `null` when the prose matches no row. */
  classifyError(err: unknown, context: DriverErrorContext): AppError | null;
}
