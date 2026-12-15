/** @module contracts/tools/shared — parameter primitives and constants shared by every tool pack */
import { z } from 'zod';
import type { ToolAnnotations } from './types.ts';

/** Milliseconds; `0` = no timeout. 30 s default matches the Playwright default. */
export const Timeout = z.number().int().nonnegative().default(30_000);

/** Every page-targeting tool accepts an optional tab id; omitted ⇒ the active tab. */
export const TabId = z.string().optional();

/** A non-empty selector, with a stable validation message. */
export const Selector = z.string().min(1, 'selector must be non-empty');

/** Playwright's `waitUntil` enum, reused across navigation entry points. */
export const WaitUntil = z.enum(['load', 'domcontentloaded', 'networkidle', 'commit']);
/** Union of {@link WaitUntil} values. */
export type WaitUntil = z.infer<typeof WaitUntil>;

/** Codes every session-bound tool can raise via the ownership/lease lookup. */
export const SESSION_ERRORS = [
  'SESSION_NOT_FOUND',
  'SESSION_DEAD',
  'SESSION_ACCESS_DENIED',
] as const;

/**
 * Codes every navigation and interaction tool can raise in a template session (spec 13 §12):
 * the site pack hold (`SITE_OPERATOR_PENDING`), `serialize-site` pacing (`TEMPLATE_BUSY`) and the
 * agents' pause while the operator signs in (`TEMPLATE_UNAVAILABLE` `paused`, D-60, deferred D35).
 */
export const TEMPLATE_SITE_ERRORS = [
  'SITE_OPERATOR_PENDING',
  'TEMPLATE_BUSY',
  'TEMPLATE_UNAVAILABLE',
] as const;

/**
 * Codes of a tool whose driver calls on a tab go through the driver-error classifier (spec 10
 * §1.5): the tab closed under the call (`PAGE_CLOSED`), or the browser is gone or a target closed
 * with no tab resolved (`BROWSER_CRASHED`).
 */
export const PAGE_ERRORS = ['PAGE_CLOSED', 'BROWSER_CRASHED'] as const;

/** Semver of first appearance for the 43 tools of the first release. */
export const SINCE = '0.1.0';

/**
 * The `[sealed]` sentence of the page-reading tools' descriptions (workload test 2026-11-17: an
 * agent read a `[sealed]` URL as a failed navigation). Wording rule of spec 13 §5.
 */
export const SEALED_TEXT_NOTE =
  'In a template session, text equal to a stored sign-in value that could be a secret (a cookie ' +
  'or site-data value) reads [sealed]; only that text is replaced, and URLs, numbers, language ' +
  'and time-zone names are shown as they are.';

/** The `get_cookies` sentence for sealed template sessions (spec 13 §5.4). */
export const SEALED_COOKIES_NOTE =
  'In a template session whose cookie values are hidden, every value is empty and the result ' +
  'carries sealed: true.';

/**
 * Build a {@link ToolAnnotations} record positionally (readOnly, destructive, idempotent,
 * openWorld), matching the RO/D/I/OW columns of spec 02 §3.
 */
export function annotations(
  readOnlyHint: boolean,
  destructiveHint: boolean,
  idempotentHint: boolean,
  openWorldHint: boolean,
): ToolAnnotations {
  return { readOnlyHint, destructiveHint, idempotentHint, openWorldHint };
}

/** Result of the `ok: true` acknowledgement tools that echo the selector. */
export const SelectorAck = z.object({
  session_id: z.string(),
  selector: z.string(),
  ok: z.literal(true),
});

/**
 * A file saved into the managed downloads dir (`<data-dir>/sessions/<id>/downloads/`): the absolute
 * path, the filename the server suggested, and the byte size. `download_file` returns these fields;
 * `navigate` and `new_tab` return them under `download` when the URL answered with a download.
 */
export const SavedDownload = z.object({
  saved_to: z.string(),
  suggested_name: z.string(),
  size: z.number(),
});
