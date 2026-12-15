/** @module infra/browsers/humanize/actions — the humanize policy layer: humanClick/humanHover/humanType/humanScroll with native fallbacks. */

/**
 * The modules underneath this one are pure geometry and cadence. This is where they meet a real
 * browser, and where the two rules that keep humanization from doing harm are enforced:
 *
 * **1. Never lose Playwright's actionability machinery.** `page.click(selector)` does far more than
 * click: it waits for the element to be attached, visible, stable, enabled, and not covered, retrying
 * as the page settles, and it resolves selectors across frames. Driving `mouse.move`/`down`/`up` at
 * raw coordinates throws all of that away. So the humanized path *runs the native waits first*
 * (`waitFor(visible)` → `boundingBox`), brings an off-screen target into view with the wheel
 * (`approach.ts`, D-89) and only takes over for the final movement. If the element cannot produce a
 * box, the native call runs instead and produces its own — correct — error.
 *
 * **2. Never blow the tool's time budget.** Human cadence costs hundreds of milliseconds per action
 * and, for typing, potentially far more. A tool call that overruns its timeout surfaces as
 * `ELEMENT_NOT_ACTIONABLE` — a *misleading* error blaming the page for a delay we introduced. Every
 * entry point therefore estimates its cost against the caller's timeout and degrades or steps aside
 * before that can happen.
 *
 * `fill` of a text-like field is typed (a value that appears in one `input` event with no key is
 * what Turnstile-style checks reject, F9.5); other fields stay native. `select_option` and
 * `drag_and_drop` only get an approach (the pointer travels to the element first): the select popup
 * is native, and the drag itself stays Playwright's so HTML5 drag events still fire (D-89).
 */

import { type ApproachLocator, bringIntoView } from './approach.ts';
import type { Vector } from './bezier.ts';
import { sleep as defaultSleep, type Sleep } from './clock.ts';
import {
  type BoundingBox,
  type CursorPage,
  type CursorTracker,
  hoverBox,
  type MouseButton,
  moveTo,
  prePressSettle,
  pressHere,
  scrollBy,
} from './cursor.ts';
import { IDLE_PATH } from './idle.ts';
import { pointInsideBox } from './path.ts';
import { reachPressPoint } from './press-target.ts';
import { type Rng, uniformInt } from './rng.ts';
import {
  DEFAULT_TYPING_OPTIONS,
  keyHold,
  performTyping,
  planTyping,
  type TypingKeyboard,
  type TypingOptions,
} from './typing.ts';

/** Longest run of text entered with full human cadence; the remainder is typed at native speed. */
export const MAX_HUMANIZED_CHARS = 400;

/**
 * Fraction of a tool's timeout that humanization may consume. The remainder is left for the page's
 * own work — navigation triggered by the action, validation, re-render — which still has to fit.
 */
export const BUDGET_FRACTION = 0.6;

/**
 * Rough upper bound on one humanized pointer movement. Used only to decide whether to attempt one —
 * the real cost comes from the path model, which caps itself at `PathOptions.maxDurationMs`.
 */
export const POINTER_ESTIMATE_MS = 1_200;

/** The `Locator` surface the policy layer needs. A structural subset of Playwright's. */
export type ActionLocator = ApproachLocator;

/** The `Page` surface the policy layer needs. A structural subset of Playwright's. */
export interface ActionPage extends CursorPage {
  locator(selector: string): { first(): ActionLocator };
  readonly keyboard: TypingKeyboard & {
    down(key: string): Promise<void>;
    up(key: string): Promise<void>;
  };
}

/** Shared inputs to every humanized action. */
export interface ActionContext {
  readonly page: ActionPage;
  readonly tracker: CursorTracker;
  readonly rng: Rng;
  readonly sleep?: Sleep;
  /** The caller's timeout for this tool call, in ms. `0` means "no timeout" in Playwright. */
  readonly timeout: number;
}

/**
 * Resolve an element to a box using Playwright's own waits, or `null` when it has none.
 *
 * A `null` box is not an error here — it is the signal to hand the whole action back to the native
 * path, which will raise the accurate diagnosis (hidden, detached, zero-sized, covered) rather than
 * us guessing at one.
 */
async function resolveBox(context: ActionContext, selector: string): Promise<BoundingBox | null> {
  try {
    const box = await bringIntoView({
      page: context.page,
      locator: context.page.locator(selector).first(),
      tracker: context.tracker,
      rng: context.rng,
      timeout: context.timeout,
      ...(context.sleep !== undefined && { sleep: context.sleep }),
      ...(context.timeout !== 0 && { budgetMs: context.timeout * BUDGET_FRACTION * 0.5 }),
    });
    if (box === null || box.width <= 0 || box.height <= 0) return null;
    return box;
  } catch {
    // Any actionability failure: fall back so the native call reports it in the usual shape.
    return null;
  }
}

/** True when a movement of this estimated cost fits inside the caller's budget. */
export function withinBudget(estimateMs: number, timeout: number): boolean {
  // Playwright treats `0` as "no timeout"; there is nothing to overrun.
  return timeout === 0 || estimateMs <= timeout * BUDGET_FRACTION;
}

/** Inputs to {@link humanClick}. */
export interface HumanClickParams extends ActionContext {
  readonly selector: string;
  readonly button?: MouseButton;
  readonly clickCount?: number;
  readonly modifiers?: readonly string[];
  readonly position?: { readonly x: number; readonly y: number };
  /** The exact native call to run instead, if humanization cannot or should not proceed. */
  readonly native: () => Promise<void>;
}

/**
 * Humanized click: curved approach, off-centre landing point, held press.
 *
 * Modifiers are pressed around the humanized click rather than passed to a native call, so
 * `Control+click` keeps both the modifier semantics and the human path.
 */
export async function humanClick(params: HumanClickParams): Promise<void> {
  if (!withinBudget(POINTER_ESTIMATE_MS, params.timeout)) return params.native();
  const box = await resolveBox(params, params.selector);
  if (box === null) return params.native();
  // Never press on the wrong element: the landing point is hit-tested first (`press-target.ts`).
  const at = await reachPressPoint({
    page: params.page,
    locator: params.page.locator(params.selector).first(),
    tracker: params.tracker,
    rng: params.rng,
    timeout: params.timeout,
    box,
    first:
      params.position === undefined
        ? pointInsideBox(box, params.rng)
        : { x: box.x + params.position.x, y: box.y + params.position.y },
    fixed: params.position !== undefined,
    settle: () => prePressSettle(params.rng),
    ...(params.sleep !== undefined && { sleep: params.sleep }),
  });
  if (at === null) return params.native();

  const modifiers = params.modifiers ?? [];
  for (const modifier of modifiers) await params.page.keyboard.down(modifier);
  try {
    await pressHere(params.page, {
      rng: params.rng,
      ...(params.sleep !== undefined && { sleep: params.sleep }),
      ...(params.button !== undefined && { button: params.button }),
      ...(params.clickCount !== undefined && { clickCount: params.clickCount }),
    });
  } finally {
    // Release in reverse order, and always — a stuck modifier would poison every later keystroke.
    for (const modifier of [...modifiers].reverse()) await params.page.keyboard.up(modifier);
  }
}

/** Inputs to {@link humanHover}. */
export interface HumanHoverParams extends ActionContext {
  readonly selector: string;
  readonly native: () => Promise<void>;
}

/** Humanized hover: the same curved approach, without the press. */
export async function humanHover(params: HumanHoverParams): Promise<void> {
  if (!withinBudget(POINTER_ESTIMATE_MS, params.timeout)) return params.native();
  const box = await resolveBox(params, params.selector);
  if (box === null) return params.native();
  await hoverBox(params.page, params.tracker, box, {
    rng: params.rng,
    ...(params.sleep !== undefined && { sleep: params.sleep }),
  });
}

/** Inputs to {@link humanType}. */
export interface HumanTypeParams extends ActionContext {
  readonly selector: string;
  readonly text: string;
  /** Focus the field the way the caller's tool normally would (usually a click). */
  readonly focus: () => Promise<void>;
  /** Native fallback for the whole operation. */
  readonly native: () => Promise<void>;
  readonly typing?: Partial<TypingOptions>;
  /** Called as characters are entered, so a long type can report progress to the MCP client. */
  readonly onProgress?: (typed: number, total: number) => void;
}

/**
 * Humanized typing: focus the field, then enter text with log-normal inter-key cadence, word and
 * sentence pauses, and the occasional corrected typo.
 *
 * Two bounds keep this from becoming a liability on long input. Text beyond
 * {@link MAX_HUMANIZED_CHARS} is entered at native speed — the behavioural signal is carried by the
 * opening characters, and there is no defensible reason to spend two minutes on a paragraph. And the
 * plan is fitted to the remaining time budget, so a slow cadence compresses uniformly rather than
 * running out the tool's clock.
 */
export async function humanType(params: HumanTypeParams): Promise<void> {
  const options = { ...DEFAULT_TYPING_OPTIONS, ...params.typing };
  // Split on code points, not UTF-16 code units: a `slice` at the boundary can cut an astral
  // character (an emoji, most non-BMP scripts) into two lone surrogates, which are then typed as
  // separate keystrokes and land in the field as replacement characters.
  const codePoints = [...params.text];
  const humanized = codePoints.slice(0, MAX_HUMANIZED_CHARS).join('');
  const remainder = codePoints.slice(MAX_HUMANIZED_CHARS).join('');

  // A tiny budget cannot fit even a compressed cadence; do not pretend otherwise.
  const budget = params.timeout === 0 ? undefined : params.timeout * BUDGET_FRACTION;
  if (budget !== undefined && budget < options.intervalBounds.min * humanized.length * 0.25) {
    return params.native();
  }

  await params.focus();

  const wait = params.sleep ?? defaultSleep;
  const total = params.text.length;
  const plan = planTyping(humanized, params.rng, options, budget);
  await performTyping(params.page.keyboard, plan, wait, (completed, planLength) => {
    // Progress notifications keep a long type alive against the MCP client's response ceiling.
    // Reported against the caller's character count, since that is what they asked for; the plan is
    // longer than the text whenever it contains a typo correction.
    if (completed % 20 !== 0) return;
    params.onProgress?.(Math.round((completed / planLength) * humanized.length), total);
  });

  if (remainder.length > 0) await params.page.keyboard.type(remainder);
  params.onProgress?.(total, total);
}

/** Estimated wall-clock cost of humanizing `text`, for callers that must size a timeout up front. */
export function estimateTypingMs(text: string, overrides: Partial<TypingOptions> = {}): number {
  const options = { ...DEFAULT_TYPING_OPTIONS, ...overrides };
  const humanized = Math.min(text.length, MAX_HUMANIZED_CHARS);
  return Math.round(humanized * options.medianIntervalMs * 1.2);
}

/** Inputs to {@link humanScroll}. */
export interface HumanScrollParams {
  readonly page: ActionPage;
  readonly rng: Rng;
  readonly sleep?: Sleep;
  readonly deltaX: number;
  readonly deltaY: number;
  /** The cursor, moved along a human path to `at` first when given. */
  readonly tracker?: CursorTracker;
  /** Where the wheel must land (a scroll container): the pointer moves there first. */
  readonly at?: Vector;
  /** Time the wheel may take (ms); the rest is returned for a native scroll. */
  readonly budgetMs?: number;
}

/**
 * Humanized relative scroll, via real wheel events in fixed-size notches (`wheel.ts`). Returns what
 * was not wheeled (over 60 notches or the budget) for the caller to scroll natively.
 *
 * Worth calling out because it fixes an existing tell rather than only softening one: the native
 * implementation calls `window.scrollBy()`, so the document moves while **no `wheel` event is ever
 * dispatched**. A page listening for `wheel` sees scrolling with no cause.
 */
export async function humanScroll(
  params: HumanScrollParams,
): Promise<{ readonly x: number; readonly y: number }> {
  if (params.at !== undefined && params.tracker !== undefined) {
    await moveTo(params.page, params.tracker, params.at, {
      rng: params.rng,
      path: IDLE_PATH,
      ...(params.sleep !== undefined && { sleep: params.sleep }),
    });
  }
  return await scrollBy(params.page, params.deltaX, params.deltaY, {
    rng: params.rng,
    ...(params.sleep !== undefined && { sleep: params.sleep }),
    ...(params.budgetMs !== undefined && { budgetMs: params.budgetMs }),
  });
}

/** Field types `fill` types into when humanized; every other input type stays native. */
export const TYPED_INPUT_TYPES: ReadonlySet<string> = new Set([
  '',
  'text',
  'search',
  'email',
  'url',
  'tel',
  'password',
  'number',
]);

/** What {@link humanFill} reads of the target (isolated world). */
export interface FillTarget {
  /** A text-like `input`, a `textarea`, or contenteditable, enabled and writable. */
  readonly typed: boolean;
  /** The field already holds text (selected and replaced first). */
  readonly hasValue: boolean;
  /** The `type` of an `<input>` (lower case), or `null` for a textarea or contenteditable. */
  readonly inputType: string | null;
}

/**
 * True when typing `value` would not do what native `fill` does, so `fill` stays native:
 * - a line break into an `<input>`: typed, it is an Enter that can submit the form, where native
 *   `fill` drops it;
 * - `input[type=number]` with a value that is not a number: native `fill` refuses it ("Cannot type
 *   text into input[type=number]", Playwright's own check), typed keys would leave the field empty
 *   and report success.
 */
export function fillStaysNative(target: FillTarget, value: string): boolean {
  if (target.inputType === null) return false;
  if (/[\r\n]/.test(value)) return true;
  if (target.inputType === 'number') {
    const trimmed = value.trim();
    return trimmed !== value || (trimmed !== '' && Number.isNaN(Number(trimmed)));
  }
  return false;
}

/** Runs on the element (isolated world): whether `fill` may type into it. Self-contained. */
export function fillTargetOf(el: Element, types: readonly string[]): FillTarget {
  const html = el as HTMLElement;
  if (el instanceof HTMLInputElement) {
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    const ok = types.includes(type) && !el.disabled && !el.readOnly;
    return { typed: ok, hasValue: el.value.length > 0, inputType: type };
  }
  if (el instanceof HTMLTextAreaElement) {
    return { typed: !el.disabled && !el.readOnly, hasValue: el.value.length > 0, inputType: null };
  }
  if (html.isContentEditable) {
    return { typed: true, hasValue: (html.textContent ?? '').length > 0, inputType: null };
  }
  return { typed: false, hasValue: false, inputType: null };
}

/** Inputs to {@link humanFill}. */
export interface HumanFillParams extends ActionContext {
  readonly selector: string;
  readonly value: string;
  /** Native `fill` (non-text fields, and when humanization cannot proceed). */
  readonly native: () => Promise<void>;
  readonly onProgress?: (typed: number, total: number) => void;
}

/**
 * Humanized `fill` of a text-like field: a humanized click to focus, `ControlOrMeta+A` (held) when
 * the field has text, then the value typed with human cadence (typing replaces the selection), or
 * `Backspace` for an empty value. Any other field, a field that cannot be read, or a budget too small
 * stays on native `fill`. The final value is what was typed: a page that reformats keys (an input
 * mask) sees them as it would from a person.
 */
export async function humanFill(params: HumanFillParams): Promise<void> {
  let target: FillTarget;
  try {
    target = await params.page
      .locator(params.selector)
      .first()
      .evaluate(fillTargetOf, [...TYPED_INPUT_TYPES], { timeout: params.timeout });
  } catch {
    return params.native();
  }
  if (!target.typed || fillStaysNative(target, params.value)) return params.native();
  const wait = params.sleep ?? defaultSleep;
  const focus = async (): Promise<void> => {
    await humanClick({
      ...params,
      native: async () => {
        throw new Error('field not clickable');
      },
    });
    if (target.hasValue) {
      await wait(uniformInt(params.rng, 120, 380));
      await params.page.keyboard.press('ControlOrMeta+A', { delay: keyHold(params.rng) });
    }
  };
  if (params.value === '') {
    if (!target.hasValue) return;
    try {
      await focus();
    } catch {
      return params.native();
    }
    await wait(uniformInt(params.rng, 90, 260));
    await params.page.keyboard.press('Backspace', { delay: keyHold(params.rng) });
    return;
  }
  let focused = false;
  try {
    await humanType({
      ...params,
      text: params.value,
      focus: async () => {
        await focus();
        focused = true;
      },
      native: params.native,
    });
  } catch (err) {
    // The click could not land (covered, moved): native `fill` reports the page's real state.
    if (!focused) return params.native();
    throw err;
  }
}

/** Inputs to {@link approachPoint}. */
export interface ApproachPointParams extends ActionContext {
  readonly selector: string;
}

/**
 * Brings the element into view by wheel and moves the pointer to a point inside it, without
 * pressing (`select_option`, `drag_and_drop`). Returns the point relative to the element's box with
 * a step count (8–20) for a drag from it, or `null` when the element has no box (the native call that follows reports why). Never throws.
 */
export async function approachPoint(
  params: ApproachPointParams,
): Promise<{ readonly x: number; readonly y: number; readonly steps: number } | null> {
  if (!withinBudget(POINTER_ESTIMATE_MS, params.timeout)) return null;
  const box = await resolveBox(params, params.selector);
  if (box === null) return null;
  let point: { readonly x: number; readonly y: number } | null;
  try {
    // A point that hits the element, so the native drag starts on it (not on a covering menu).
    point = await reachPressPoint({
      page: params.page,
      locator: params.page.locator(params.selector).first(),
      tracker: params.tracker,
      rng: params.rng,
      timeout: params.timeout,
      box,
      first: pointInsideBox(box, params.rng),
      fixed: false,
      settle: () => 0,
      ...(params.sleep !== undefined && { sleep: params.sleep }),
    });
  } catch {
    return null;
  }
  if (point === null) return null;
  const now =
    (await params.page
      .locator(params.selector)
      .first()
      .boundingBox()
      .catch(() => null)) ?? box;
  return { x: point.x - now.x, y: point.y - now.y, steps: uniformInt(params.rng, 8, 20) };
}

/** A key hold for `press_key` (spec 02 §7 `KEY_HOLD_MS`). */
export function pressHold(rng: Rng): number {
  return keyHold(rng);
}

/** Re-exported so callers can drive a bare movement (e.g. resyncing after a takeover). */
export { moveTo };
