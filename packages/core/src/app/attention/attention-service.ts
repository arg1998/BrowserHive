/** @module app/attention/attention-service — request_attention / get_attention_result / REST resolve semantics over the operator-request broker. */

import type { AttentionOutcome } from '@browserhive/contracts/tools';
import type { OperatorRequestBroker } from '../../domain/operator-requests/broker.ts';
import {
  assertAttentionTransport,
  effectiveAttentionWaitMs,
  effectiveTimeoutMs,
  type ProgressReport,
  waitWithHeartbeats,
} from '../../domain/operator-requests/heartbeat.ts';
import { unknownRequestMessage } from '../../domain/operator-requests/messages.ts';
import type {
  OperatorRequestOutcome,
  OperatorRequestTerminalStatus,
} from '../../domain/operator-requests/types.ts';
import { AppError } from '../../kernel/errors/app-error.ts';
import type { Clock } from '../../ports/clock.ts';
import type { Logger } from '../../ports/logger.ts';
import type { AttentionMode, OperatorRequestKind } from '../../ports/persistence/enums.ts';
import type {
  OperatorRequestFacets,
  OperatorRequestListRow,
} from '../../ports/persistence/operator-requests.ts';
import type { OperatorRequestListQuery, Page } from '../../ports/persistence/queries.ts';
import type { OperatorRequestRecord } from '../../ports/persistence/records.ts';

/** The config keys the service reads (already resolved to ms). */
export interface AttentionConfig {
  readonly transport: 'http' | 'stdio';
  /** Server cap on how long a request may block (`attentionTimeout`). */
  readonly attentionTimeoutMs: number;
  /** Operator floor on `max_wait_seconds` (`minAttentionWait`); `0` disables it. */
  readonly minAttentionWaitMs: number;
}

/** Constructor dependencies of {@link AttentionService}. */
export interface AttentionServiceDeps {
  readonly broker: OperatorRequestBroker;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly config: AttentionConfig;
}

/** `request_attention` input (camelCase). */
export interface AttentionRequestInput {
  readonly reason: string;
  readonly mode: AttentionMode;
  readonly options?: unknown;
  readonly maxWaitSeconds?: number;
  readonly idempotencyKey?: string;
}

/** Per-call context supplied by the tool dispatcher. */
export interface AttentionCallContext {
  /** Caller principal; becomes the request `owner`. */
  readonly principal: string;
  /** The session's slug (feed context). */
  readonly sessionSlug?: string;
  readonly toolEventId?: string;
  readonly pageUrl?: string | null;
  readonly reportProgress?: (report: ProgressReport) => Promise<void>;
  readonly signal?: AbortSignal;
}

/**
 * The kinds `/attention` lists and decides: agents' attention requests and the security intercepts
 * of template sessions (site checks and write approvals, spec 13 §9.3, §9.5, §11.1).
 */
export const ATTENTION_QUEUE_KINDS: readonly OperatorRequestKind[] = [
  'attention',
  'security_intercept',
];

/** The two commands the live-view input gate distinguishes. */
export type LiveViewCommand = 'input' | 'session.set_viewport';

/**
 * Blocking attention semantics for the agent (spec 02 §5) plus the operator side of
 * `GET /attention`, `POST /attention/{id}/resolve` and the live-view input gate.
 */
export class AttentionService {
  private readonly deps: AttentionServiceDeps;

  constructor(deps: AttentionServiceDeps) {
    this.deps = deps;
  }

  /**
   * Opens an attention request and blocks with heartbeats until it settles.
   * @throws `ATTENTION_REQUIRES_HTTP` under stdio (before anything else), `RATE_LIMITED` when the queue is full.
   */
  async request(
    sessionId: string,
    input: AttentionRequestInput,
    ctx: AttentionCallContext,
  ): Promise<AttentionOutcome> {
    assertAttentionTransport(this.deps.config.transport, 'request_attention');
    const maxWaitMs = effectiveAttentionWaitMs(
      input.maxWaitSeconds,
      this.deps.config.minAttentionWaitMs,
    );
    const timeoutMs = effectiveTimeoutMs(maxWaitMs, this.deps.config.attentionTimeoutMs);
    const handle = await this.deps.broker.open({
      kind: 'attention',
      sessionId,
      ...(ctx.sessionSlug !== undefined && { sessionSlug: ctx.sessionSlug }),
      owner: ctx.principal,
      reason: input.reason,
      mode: input.mode,
      tool: 'request_attention',
      ...(ctx.toolEventId !== undefined && { toolEventId: ctx.toolEventId }),
      ...(ctx.pageUrl !== undefined && ctx.pageUrl !== null && { pageUrl: ctx.pageUrl }),
      ...(input.options !== undefined && { options: input.options }),
      ...(input.idempotencyKey !== undefined && { idempotencyKey: input.idempotencyKey }),
      timeoutMs,
      ...(ctx.signal !== undefined && { signal: ctx.signal }),
    });
    return this.block(handle.id, handle.promise, handle.timeoutMs, ctx);
  }

  /**
   * Re-attaches to a request by id (same principal): an attention request, or a security intercept
   * of the principal's template session (spec 13 §9.5). Settled ⇒ immediate; pending ⇒ blocks with
   * heartbeats; unknown or another principal's ⇒ `rejected` with the unknown-request message.
   * @throws `ATTENTION_REQUIRES_HTTP` under stdio.
   */
  async result(requestId: string, ctx: AttentionCallContext): Promise<AttentionOutcome> {
    assertAttentionTransport(this.deps.config.transport, 'get_attention_result');
    const row = await this.deps.broker.get(requestId);
    const outcome =
      row === null || row.owner !== ctx.principal || !ATTENTION_QUEUE_KINDS.includes(row.kind)
        ? null
        : await this.deps.broker.result(requestId);
    if (outcome === null) {
      return {
        status: 'rejected',
        message: unknownRequestMessage(requestId),
        resolved_at: this.deps.clock.now(),
        request_id: requestId,
      };
    }
    const timeoutMs =
      row !== null && row.deadlineAt !== null ? row.deadlineAt - row.createdAt : null;
    return this.block(requestId, Promise.resolve(outcome), timeoutMs, ctx);
  }

  /** Operator resolve (`decision: 'resolve'`). */
  resolve(requestId: string, by: string, message?: string): Promise<OperatorRequestTerminalStatus> {
    return this.decide(requestId, 'resolved', by, message);
  }

  /**
   * One item of `POST /attention/bulk`. Security intercepts are refused: a held sign-out, account,
   * credential or destructive write, or a site check, is decided one at a time where its method,
   * URL, guard and kind are shown (spec 13 §9.3; review PR #83 S-H2).
   * @throws `VALIDATION_FAILED` for a security intercept, else as {@link resolve}/{@link reject}.
   */
  async decideInBulk(
    requestId: string,
    decision: 'resolve' | 'reject',
    by: string,
    message?: string,
  ): Promise<OperatorRequestTerminalStatus> {
    const row = await this.deps.broker.get(requestId);
    if (row?.kind === 'security_intercept') {
      throw new AppError(
        'VALIDATION_FAILED',
        {
          issues: [
            {
              path: 'request_ids',
              message: 'a site check or write approval is decided on its own, not in bulk',
              code: 'security_intercept',
            },
          ],
        },
        { publicMessage: `Request '${requestId}' is a security intercept: decide it on its own.` },
      );
    }
    return decision === 'resolve'
      ? this.resolve(requestId, by, message)
      : this.reject(requestId, by, message);
  }

  /** Operator reject (`decision: 'reject'`). */
  reject(requestId: string, by: string, message?: string): Promise<OperatorRequestTerminalStatus> {
    return this.decide(requestId, 'rejected', by, message);
  }

  /** Open attention requests and security intercepts, oldest first (dashboard queue). */
  listOpen(): readonly OperatorRequestRecord[] {
    return this.deps.broker.listOpen(ATTENTION_QUEUE_KINDS);
  }

  /** Number of open attention requests and security intercepts (`open_count`). */
  openCount(): number {
    return this.deps.broker.openCount(ATTENTION_QUEUE_KINDS);
  }

  /** `GET /attention` / `GET /sessions/{id}/attention`: attention requests and security intercepts. */
  history(query: OperatorRequestListQuery): Promise<Page<OperatorRequestListRow>> {
    const { kind: _kind, ...rest } = query;
    return this.deps.broker.history({ ...rest, kinds: ATTENTION_QUEUE_KINDS });
  }

  /** Status/mode facet counts of `GET /attention` (disjunctive per dimension). */
  facets(query: OperatorRequestListQuery): Promise<OperatorRequestFacets> {
    const { kind: _kind, ...rest } = query;
    return this.deps.broker.facets({ ...rest, kinds: ATTENTION_QUEUE_KINDS });
  }

  /** Any open attention request for the session, optionally of one mode. */
  hasOpenAttention(sessionId: string, mode?: AttentionMode): boolean {
    return this.deps.broker.hasOpen(
      sessionId,
      (r) => r.kind === 'attention' && (mode === undefined || r.mode === mode),
    );
  }

  /**
   * Live-view input rule (spec 03 §6.3, D-10, amended by spec 13 §9.5): `input` is accepted only
   * while a `takeover` attention request or a `takeover` security intercept (a site check) is open;
   * `session.set_viewport` is never gated.
   */
  isInputPermitted(sessionId: string, command: LiveViewCommand): boolean {
    if (command === 'session.set_viewport') return true;
    return this.deps.broker.hasOpen(
      sessionId,
      (r) => ATTENTION_QUEUE_KINDS.includes(r.kind) && r.mode === 'takeover',
    );
  }

  /** @throws `INPUT_NOT_PERMITTED` when {@link isInputPermitted} is false. */
  assertInputPermitted(sessionId: string, command: LiveViewCommand): void {
    if (this.isInputPermitted(sessionId, command)) return;
    throw new AppError(
      'INPUT_NOT_PERMITTED',
      { session_id: sessionId },
      {
        publicMessage: `Input is not permitted on session '${sessionId}': no takeover attention request is open.`,
      },
    );
  }

  // --- internals ------------------------------------------------------------------------------

  private async block(
    requestId: string,
    promise: Promise<OperatorRequestOutcome>,
    timeoutMs: number | null,
    ctx: AttentionCallContext,
  ): Promise<AttentionOutcome> {
    const outcome = await waitWithHeartbeats(promise, {
      clock: this.deps.clock,
      ...(ctx.reportProgress !== undefined && { reportProgress: ctx.reportProgress }),
      totalMs: timeoutMs,
      onClientGone: async () => {
        this.deps.logger.debug('attention client gone', { request_id: requestId });
        await this.deps.broker.cancel(requestId);
      },
    });
    return toAttentionOutcome(outcome);
  }

  private async decide(
    requestId: string,
    status: 'resolved' | 'rejected',
    by: string,
    message: string | undefined,
  ): Promise<OperatorRequestTerminalStatus> {
    // One broker holds every kind: a vault confirmation is settled only through its own route and
    // scope (`vault:confirm`), never as an attention request (`attention:resolve`).
    const row = await this.deps.broker.get(requestId);
    if (row === null || !ATTENTION_QUEUE_KINDS.includes(row.kind)) {
      throw new AppError('NOT_FOUND', {});
    }
    const result = await this.deps.broker.resolve(
      requestId,
      { status, ...(message !== undefined && { message }) },
      by,
    );
    if (result.ok) return result.outcome.status;
    if (result.status === null) throw new AppError('NOT_FOUND', {});
    throw new AppError(
      'ATTENTION_NOT_OPEN',
      { request_id: requestId, status: result.status },
      { publicMessage: `Attention request '${requestId}' is not open (status: ${result.status}).` },
    );
  }
}

/**
 * What the agent learns about who answered: a chat actor (`telegram:<user id>`, D-41) is reduced to
 * its platform, because the agent is untrusted (D-09) and never learns the operator's chat identity.
 */
export function agentVisibleActor(resolvedBy: string): string {
  const match = /^(telegram|discord|ntfy):/.exec(resolvedBy);
  return match?.[1] ?? resolvedBy;
}

/** Projects a broker outcome onto the tool shape (`message`/`resolved_by` omitted when absent). */
export function toAttentionOutcome(outcome: OperatorRequestOutcome): AttentionOutcome {
  return {
    status: outcome.status,
    ...(outcome.message !== null && { message: outcome.message }),
    ...(outcome.resolvedBy !== null && { resolved_by: agentVisibleActor(outcome.resolvedBy) }),
    resolved_at: outcome.resolvedAt,
    request_id: outcome.requestId,
  };
}
