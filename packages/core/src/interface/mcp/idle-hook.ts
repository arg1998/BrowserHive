/** @module interface/mcp/idle-hook — idle reading around tool calls (D-89, spec 11 §2.7): every page-touching call of a session holds idle (it stops and puts back what it changed) and, once the session's last call settles, arms it again on the session's active page. */

import type { ToolName } from '@browserhive/contracts/tools';
import type { Session } from '../../domain/session/session.ts';
import type { IdleArm } from '../../ports/page-actions.ts';
import type { Page } from '../../ports/page-types.ts';
import type { ToolServices } from './services.ts';
import { humanizedFor } from './tools/interaction/act.ts';

/**
 * Tools that touch no page: they neither stop idle reading nor restart its wait (a person glancing
 * at their notes keeps reading).
 */
export const IDLE_TRANSPARENT_TOOLS: ReadonlySet<string> = new Set([
  'session_info',
  'list_tabs',
  'get_cookies',
  'list_saved_auths',
  'vault_list_available',
  'get_attention_result',
] as const satisfies readonly ToolName[]);

/** One hand per browser: the template id of a template session, else the session id. */
export function hostKeyOf(session: Session): string {
  return session.template?.templateId ?? session.id;
}

function activePage(services: ToolServices, session: Session): Page | null {
  try {
    return services.sessions.page(session);
  } catch {
    return null;
  }
}

/**
 * What idle reads on after `tool`, or `null` (closing, not live, no page). Its `eligible` re-checks,
 * before every idle step: the session is live, humanized on the page (stealth on), not held by a
 * site intercept, the page is still its active one and open; `windowFree`, before every glance: the
 * page's window is not one the operator restored by hand nor on a host with a sign-in open (D-77).
 */
export function idleArmFor(services: ToolServices, session: Session, tool: string): IdleArm | null {
  if (tool === 'close_session' || session.state.kind !== 'live') return null;
  const page = activePage(services, session);
  if (page === null || page.isClosed()) return null;
  return {
    page,
    lastTool: tool,
    pressSafe: session.template === null && session.request.headless,
    eligible: () => {
      if (session.state.kind !== 'live' || page.isClosed()) return false;
      if (activePage(services, session) !== page) return false;
      if (!humanizedFor(services, session, page)) return false;
      return (services.siteHolds?.holdOf(session.id) ?? null) === null;
    },
    windowFree: async () => {
      const view = session.view;
      if (view?.operatorWindow === undefined) return true;
      return !(await view.operatorWindow(page));
    },
  };
}

/**
 * Runs one tool call of `session` with idle reading held: it stops (and its scroll offset and any
 * reading selection are put back) before `run`, and arms again after the session's last call. A
 * call without a session, or one of {@link IDLE_TRANSPARENT_TOOLS}, runs as is.
 */
export async function withIdle<T>(
  services: ToolServices,
  session: Session | null,
  tool: ToolName,
  run: () => Promise<T>,
): Promise<T> {
  if (session === null || IDLE_TRANSPARENT_TOOLS.has(tool)) return await run();
  const actions = services.pageActions;
  const hostKey = hostKeyOf(session);
  await actions.idleHold(session.id, hostKey);
  try {
    return await run();
  } finally {
    let next: IdleArm | null = null;
    try {
      next = idleArmFor(services, session, tool);
    } catch {
      next = null;
    }
    actions.idleRelease(session.id, hostKey, next);
  }
}
