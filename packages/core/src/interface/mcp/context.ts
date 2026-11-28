/** @module interface/mcp/context — ToolCallContext (spec 02 §2.2), RuntimeFacts and the ToolServices record the composition root builds. */

import type { RequestPrincipal } from '../../domain/auth/principal.ts';
import type { ProgressReport } from '../../domain/operator-requests/heartbeat.ts';
import type { SessionClientInfo } from '../../domain/session/client-info.ts';
import type { Session } from '../../domain/session/session.ts';
import type { RequestContext } from '../../kernel/context.ts';
import { AppError } from '../../kernel/errors/app-error.ts';
import type { Logger } from '../../ports/logger.ts';
import type { ToolServices } from './services.ts';

export type { RuntimeFacts } from './runtime.ts';

/** Per-call context handed to every tool handler. */
export interface ToolCallContext {
  readonly principal: RequestPrincipal;
  /** MCP session's connection record, or `null` (stdio, in-memory). */
  readonly connectionId: string | null;
  /** What the MCP client said about itself (`clientInfo` + `X-BH-*` headers); `null` when nothing. */
  readonly client: SessionClientInfo | null;
  readonly request: RequestContext;
  /** `e-<ulid>`, minted before the handler; used by screenshot archival. */
  readonly eventId: string;
  readonly tool: string;
  /** Forwards `notifications/progress`; a no-op when the client sent no progress token. */
  readonly reportProgress: (report: ProgressReport) => Promise<void>;
  /** Whether the client supplied a progress token (heartbeats only make sense when it did). */
  readonly progressEnabled: boolean;
  /** Aborted on `notifications/cancelled` or transport close. */
  readonly signal: AbortSignal;
  /** Child logger bound to tool/session/event ids. */
  readonly log: Logger;
  readonly services: ToolServices;
  /** The session resolved by the ownership policy, or `null` for tools that name none. */
  readonly session: Session | null;
  /**
   * Runs the site gate of a template session's call again (the sign-in pause, the security hold,
   * the pack's stops and guards) right before the browser acts after a wait inside the handler
   * (`entry-warmup`, spec 13 §9.4); `null` before the gate ran or for a call on no session.
   */
  readonly siteRecheck: (() => Promise<void>) | null;
  /**
   * The sealed-session scrubber of the resolved session (`null`: not sealed), for a handler that
   * cuts text before the dispatcher redacts it (`get_content`'s size cap: a cut through a secret
   * would leave its start unredacted). Absent in contexts built without a dispatcher. The values
   * are read once per call: the dispatcher's final pass reuses the same scrubber.
   */
  readonly sealedScrubber?: () => Promise<((text: string) => string) | null>;
}

/** The session the ownership policy resolved. @throws `INTERNAL_ERROR` when the policy did not run. */
export function requireSession(ctx: ToolCallContext): Session {
  if (ctx.session === null) {
    throw new AppError(
      'INTERNAL_ERROR',
      { ref: ctx.request.requestId ?? ctx.eventId },
      { message: `tool '${ctx.tool}' reached its handler without the session ownership policy` },
    );
  }
  return ctx.session;
}
