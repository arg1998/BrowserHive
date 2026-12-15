/** @module interface/mcp/tools/interaction/act — actionability mapping and humanize gating shared by the interaction tools. */

import type { Session } from '../../../../domain/session/session.ts';
import type { Page } from '../../../../ports/page-types.ts';
import type { ToolCallContext } from '../../context.ts';
import type { ToolServices } from '../../services.ts';
import { drive, safeUrl } from '../shared.ts';

/*
 * Humanization is opt-in per session; when off every interaction tool runs its exact native
 * Playwright call. When on (spec 02 §3.5, D-89): `click`, `hover`, `type_text`, `fill` (text-like
 * fields), `press_key` (held keys) and `scroll` (every mode, by wheel) are humanized;
 * `select_option` and `drag_and_drop` get an approach only (the select popup and the drag mechanics
 * stay native: a synthetic mouse sequence does not reliably produce HTML5 drag events).
 */

/**
 * True when the session types and points with human cadence on `page`: the session's `humanize`,
 * or the site's pack forcing it (`humanize-input`, `stealth-profile.humanize`; spec 13 §9.4).
 */
export function humanized(ctx: ToolCallContext, session: Session, page: Page): boolean {
  return humanizedFor(ctx.services, session, page);
}

/** {@link humanized} from the services alone (idle reading re-checks it between calls). */
export function humanizedFor(services: ToolServices, session: Session, page: Page): boolean {
  if (session.request.humanize) return true;
  return services.siteActions?.forcesHumanize(session, safeUrl(page)) ?? false;
}

/** Whether `evaluate` must opt out of Patchright's isolated world for this session. */
export function isolatedEvaluate(session: Session): boolean {
  return session.view?.host.capabilities.isolatedEvaluate ?? false;
}

/**
 * Runs a page action and maps an actionability/timeout failure onto `ELEMENT_NOT_ACTIONABLE`
 * (selector + first line of the driver detail) — in the interaction tools only.
 */
export function act<T>(
  ctx: ToolCallContext,
  session: Session,
  selector: string,
  timeoutMs: number,
  run: () => Promise<T>,
): Promise<T> {
  return drive(ctx, { selector, timeoutMs, sessionId: session.id }, run);
}
