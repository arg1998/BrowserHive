/** @module interface/mcp/dispatcher — the one pipeline every tool call runs through: resolve → span + request context → parse → policies → execute → map error → classify → shape → redact → observe exactly once (spec 02 §2.3). */

import { ERROR_REGISTRY } from '@browserhive/contracts/errors';
import { UNKNOWN_HARNESS } from '@browserhive/contracts/harness';
import type { ToolName } from '@browserhive/contracts/tools';
import { isSpanContextValid, SpanStatusCode, type Tracer, trace } from '@opentelemetry/api';
import type { z } from 'zod';
import type { RequestPrincipal } from '../../domain/auth/principal.ts';
import type { ProgressReport } from '../../domain/operator-requests/heartbeat.ts';
import type { SessionClientInfo } from '../../domain/session/client-info.ts';
import type { Session } from '../../domain/session/session.ts';
import { type RequestContext, runWithRequestContext } from '../../kernel/context.ts';
import { AppError } from '../../kernel/errors/app-error.ts';
import { serializeError } from '../../kernel/errors/serialize-error.ts';
import type { Logger } from '../../ports/logger.ts';
import type { ToolCallContext } from './context.ts';
import type { PolicyContext, ToolFacts, ToolResult } from './definition.ts';
import type { ResolvedIdentity } from './identity.ts';
import { withIdle } from './idle-hook.ts';
import { exceedsInputElements, MAX_TOOL_INPUT_ELEMENTS } from './input-limit.ts';
import { publishObservation, type TerminalOutcome } from './observe.ts';
import type { ToolRegistry } from './registry.ts';
import { SealedRedaction } from './sealed-redaction.ts';
import type { ToolServices } from './services.ts';
import {
  firstText,
  publicMessageOf,
  redactShaped,
  type ShapedResult,
  shapedSize,
  shapeError,
  shapeSuccess,
  toAppError,
} from './shape.ts';
import { siteGate } from './site-gate.ts';
import { classifyToolOutcome } from './tool-outcome.ts';
import { parentContextFromMeta } from './trace-meta.ts';
import { WINDOW_RAISING_TOOLS } from './window-raising.ts';

/** Span name of one tool call (spec 10 §6). */
export const TOOL_SPAN = 'mcp.tool_call';

/** Constructor dependencies of {@link ToolDispatcher}. */
export interface ToolDispatcherDeps {
  readonly services: ToolServices;
  readonly registry: ToolRegistry;
  readonly logger: Logger;
  /** Defaults to `trace.getTracer('browserhive')`. */
  readonly tracer?: Tracer;
}

/** Per-call transport facts the server hands the dispatcher. */
export interface DispatchCall {
  readonly principal: RequestPrincipal;
  readonly connectionId: string | null;
  /** Self-reported client identity; absent or `null` when unknown. */
  readonly client?: SessionClientInfo | null;
  /** The identity resolved for this call (02 §1.4); absent when the server has none (tests, embedders). */
  readonly identity?: ResolvedIdentity;
  /** The request's `_meta` (trace parent, progress token). */
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly signal: AbortSignal;
  /** Sends `notifications/progress`; absent when the client supplied no progress token. */
  readonly sendProgress?: (report: ProgressReport) => Promise<void>;
}

/** Span attributes of the caller's identity (10 §6); `model` only when one was reported. */
export function identityAttributes(identity: ResolvedIdentity | undefined): Record<string, string> {
  if (identity === undefined) return {};
  return {
    'browserhive.harness': identity.harness,
    'browserhive.harness_source': identity.harnessSource,
    ...(identity.model !== null && { 'browserhive.model': identity.model }),
  };
}

function issuePath(path: readonly PropertyKey[]): string {
  return path.length === 0 ? 'input' : path.map((p) => String(p)).join('.');
}

/** Builds `INVALID_ARGUMENTS` from zod issues; text is `<first issue path>: <message>`. */
export function invalidArguments(error: z.ZodError): AppError<'INVALID_ARGUMENTS'> {
  const issues = error.issues.map((i) => ({ path: issuePath(i.path), message: i.message }));
  const first = issues[0] ?? { path: 'input', message: 'invalid arguments' };
  return new AppError(
    'INVALID_ARGUMENTS',
    { issues },
    { publicMessage: `${first.path}: ${first.message}` },
  );
}

/** `INVALID_ARGUMENTS` for arguments over {@link MAX_TOOL_INPUT_ELEMENTS}. */
function tooManyInputElements(): AppError<'INVALID_ARGUMENTS'> {
  const message = `arguments contain more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`;
  return new AppError(
    'INVALID_ARGUMENTS',
    { issues: [{ path: 'input', message }] },
    { publicMessage: `input: ${message}` },
  );
}

function stringField(value: unknown, key: string): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const field: unknown = Object.getOwnPropertyDescriptor(value, key)?.value;
  return typeof field === 'string' ? field : null;
}

/** The dispatcher. One instance per server; stateless apart from per-session sequence numbers. */
export class ToolDispatcher {
  private readonly deps: ToolDispatcherDeps;
  private readonly tracer: Tracer;
  private readonly log: Logger;
  private readonly seqs = new Map<string, number>();
  private readonly sealed: SealedRedaction;

  constructor(deps: ToolDispatcherDeps) {
    this.deps = deps;
    this.sealed = new SealedRedaction(deps.services.clock);
    this.tracer = deps.tracer ?? trace.getTracer('browserhive');
    this.log = deps.logger.child({ module: 'mcp.dispatcher' });
  }

  /** The registry this dispatcher serves. */
  get registry(): ToolRegistry {
    return this.deps.registry;
  }

  /** True when `name` is a registered tool (unknown names are protocol errors, not tool results). */
  has(name: string): name is ToolName {
    return this.deps.registry.get(name) !== undefined;
  }

  /** Runs one call to a terminal, shaped, redacted result. Never throws. */
  dispatch(name: ToolName, rawArgs: unknown, call: DispatchCall): Promise<ShapedResult> {
    const services = this.deps.services;
    const eventId = services.ids.eventId();
    const ts = services.clock.now();
    const parent = parentContextFromMeta(call.meta);
    return this.tracer.startActiveSpan(
      TOOL_SPAN,
      {
        attributes: {
          'browserhive.tool': name,
          'browserhive.event_id': eventId,
          'browserhive.principal': call.principal.subject,
          ...identityAttributes(call.identity),
        },
      },
      parent,
      async (span) => {
        const spanContext = span.spanContext();
        const valid = isSpanContextValid(spanContext);
        const request: RequestContext = {
          traceId: spanContext.traceId,
          spanId: spanContext.spanId,
          requestId: eventId,
          eventId,
          principal: call.principal.subject,
          transport: services.runtime.transport,
        };
        try {
          const outcome = await runWithRequestContext(request, () =>
            this.run(name, rawArgs, call, { eventId, ts, request }),
          );
          span.setAttributes({
            'browserhive.ok': outcome.ok,
            'browserhive.result_bytes': outcome.resultSizeBytes,
            ...(outcome.sessionId !== null && { 'browserhive.session_id': outcome.sessionId }),
            ...(outcome.tabId !== null && { 'browserhive.tab_id': outcome.tabId }),
            ...(outcome.errorCode !== null && { 'browserhive.error_code': outcome.errorCode }),
          });
          if (!outcome.ok) span.setStatus({ code: SpanStatusCode.ERROR });
          publishObservation(services, this.log, {
            ...outcome,
            traceId: valid ? spanContext.traceId : null,
            spanId: valid ? spanContext.spanId : null,
          });
          return outcome.shaped;
        } finally {
          span.end();
        }
      },
    );
  }

  private async run(
    name: ToolName,
    rawArgs: unknown,
    call: DispatchCall,
    ids: { eventId: string; ts: number; request: RequestContext },
  ): Promise<Omit<TerminalOutcome, 'traceId' | 'spanId'> & { shaped: ShapedResult }> {
    const services = this.deps.services;
    const registry = this.deps.registry;
    const definition = registry.get(name);
    const log = this.deps.logger.child({ module: 'mcp.tools', tool: name, eventId: ids.eventId });
    const holder: { session: Session | null; recheck: (() => Promise<void>) | null } = {
      session: null,
      recheck: null,
    };
    let facts: ToolFacts | undefined;
    let shaped: ShapedResult;
    let ok = true;
    let errorCode: string | null = null;
    let errorMessage: string | null = null;
    let resultSessionId: string | null = null;
    const noProgress = async (): Promise<void> => undefined;
    // One read of the sealed values (cookie jar and the sites' storage) per call: a reading tool's
    // whole-text pass (`paged`) and the final pass below share it (review of PR #105, F2).
    let sealedRead: {
      readonly session: Session;
      readonly scrubber: Promise<((text: string) => string) | null>;
    } | null = null;
    const sealedScrubberOf = (
      session: Session | null,
    ): Promise<((text: string) => string) | null> => {
      if (session === null) return this.sealed.scrubberFor(null);
      if (sealedRead === null || sealedRead.session !== session) {
        sealedRead = { session, scrubber: this.sealed.scrubberFor(session) };
      }
      return sealedRead.scrubber;
    };
    const ctx: PolicyContext = {
      principal: call.principal,
      connectionId: call.connectionId,
      client: call.client ?? null,
      request: ids.request,
      eventId: ids.eventId,
      tool: name,
      reportProgress: call.sendProgress ?? noProgress,
      progressEnabled: call.sendProgress !== undefined,
      signal: call.signal,
      log,
      services,
      get session() {
        return holder.session;
      },
      attachSession(resolved) {
        holder.session = resolved;
      },
      get siteRecheck() {
        return holder.recheck;
      },
      sealedScrubber: () => sealedScrubberOf(holder.session),
    };
    try {
      if (definition === undefined || !registry.isAvailable(name)) {
        const requires = registry.requirementOf(name);
        throw new AppError(
          'TOOL_NOT_AVAILABLE',
          { tool: name, requires },
          {
            publicMessage: `Tool '${name}' is not available on this server (requires ${requires}).`,
          },
        );
      }
      // Counted before validation, which is what a huge input would make expensive (02 §2.3, D-46).
      if (exceedsInputElements(rawArgs)) throw tooManyInputElements();
      const schema = registry.inputOf(name);
      let args: unknown;
      if (schema !== undefined) {
        const parsed = schema.safeParse(rawArgs ?? {});
        if (!parsed.success) throw invalidArguments(parsed.error);
        args = parsed.data;
      }
      const argRecord =
        typeof args === 'object' && args !== null ? Object.fromEntries(Object.entries(args)) : {};
      for (const policy of definition.policies) await policy.apply(ctx, argRecord);
      const site = holder.session;
      const gate = siteGate(services, {
        tool: name,
        args: argRecord,
        session: site,
        signal: call.signal,
      });
      await gate();
      if (site !== null) holder.recheck = gate;
      const handlerCtx: ToolCallContext = ctx;
      // The registry pairs each name with its own definition; the parsed args came from that
      // definition's schema, so the widened handler receives exactly its contract's input.
      const handler = definition.handler as (
        c: ToolCallContext,
        a: unknown,
      ) => Promise<ToolResult<unknown>>;
      // Headed windows kept minimized (D-77): a tool that can restore a window keeps it minimized.
      const around = WINDOW_RAISING_TOOLS.has(name)
        ? site?.view?.aroundAction?.bind(site.view)
        : undefined;
      // Idle reading (D-89) stops and puts back what it changed before the call, inside the site
      // strategies (it keeps reading during a dwell wait) and outside the window keeper.
      const invoke = () =>
        withIdle(services, site, name, () =>
          around !== undefined
            ? around(() => handler(handlerCtx, args))
            : handler(handlerCtx, args),
        );
      // Before-action strategies of site packs wrap the handler (a turn is released when it
      // settles); a call that waited for one passes the gate again before it acts.
      const actions = services.siteActions;
      const result =
        actions !== undefined && site !== null
          ? await actions.around(
              { tool: name, args: argRecord, session: site, signal: call.signal },
              invoke,
              gate,
            )
          : await invoke();
      facts = result.facts;
      const value = result.kind === 'json' ? result.value : result.structured;
      // Only ids of sessions that exist are recorded (tool_calls.session_id references sessions).
      const closed =
        typeof value === 'object' &&
        value !== null &&
        Object.getOwnPropertyDescriptor(value, 'closed')?.value === true;
      if (name === 'launch_session' || (name === 'close_session' && closed)) {
        resultSessionId = stringField(value, 'session_id');
      }
      const soft = classifyToolOutcome(name, value);
      if (soft !== null) {
        errorCode = soft.code;
        errorMessage = soft.message;
      }
      shaped = shapeSuccess(result, definition.output);
    } catch (err) {
      ok = false;
      const error = toAppError(err, ids.eventId);
      if (error.code === 'INTERNAL_ERROR') {
        log.error('tool failed', { err: serializeError(err) });
      }
      errorCode = error.code;
      errorMessage =
        error.message === ERROR_REGISTRY[error.code].title ? publicMessageOf(error) : error.message;
      shaped = shapeError(error, services.runtime.transport);
      facts = undefined;
    }
    const resolved = holder.session;
    const sessionId = resolved?.id ?? resultSessionId;
    // A sealed template session's results never carry a cookie value of its template (spec 13 §5.4).
    // A result about the caller's sessions without one attached (`list_sessions`, `launch_session`)
    // is scrubbed with the values of every sealed session the caller owns.
    const sealedScrub =
      resolved !== null
        ? await sealedScrubberOf(resolved)
        : await this.sealed.scrubberForAll(
            services.sessions.listAll().filter((s) => s.request.owner === call.principal.subject),
          );
    const scrub = (text: string): string => {
      const scrubbed = services.redaction.scrubText(sessionId, text);
      return sealedScrub === null ? scrubbed : sealedScrub(scrubbed);
    };
    shaped = redactShaped(shaped, scrub);
    if (errorMessage !== null) errorMessage = scrub(errorMessage);
    const tabArg = stringField(rawArgs, 'tab_id');
    const tabId = facts?.pageVisit?.tabId ?? tabArg ?? resolved?.tabs.activeTabId() ?? null;
    // `toolCalls`/`errors` are counted from the published `tool.called` (app/sessions/session-counters).
    const durationMs = Math.max(0, services.clock.now() - ids.ts);
    const harness = call.identity?.harness ?? UNKNOWN_HARNESS;
    log.info('tool called', {
      ok,
      durationMs,
      harness,
      ...(errorCode !== null && { errorCode }),
    });
    return {
      shaped,
      eventId: ids.eventId,
      tool: name,
      sessionId,
      tabId,
      connectionId: call.connectionId,
      principal: call.principal.subject,
      harness,
      rawArgs,
      ok,
      errorCode,
      errorMessage,
      resultText: firstText(shaped),
      resultSizeBytes: shapedSize(shaped),
      ts: ids.ts,
      durationMs,
      seq: sessionId === null ? 0 : this.nextSeq(sessionId),
      telemetry: definition?.telemetry ?? { captureArgs: 'full', captureResult: 'full' },
      facts,
    };
  }

  private nextSeq(sessionId: string): number {
    const next = (this.seqs.get(sessionId) ?? 0) + 1;
    this.seqs.set(sessionId, next);
    return next;
  }
}
