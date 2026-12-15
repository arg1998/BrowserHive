/** @module infra/persistence/retention — one retention pass over the retention classes of spec 03 §7.1 (including the notification outbox history, D-34). */

import { type Kysely, sql } from 'kysely';
import type { Clock } from '../../ports/clock.ts';
import type { Logger } from '../../ports/logger.ts';
import type {
  RetentionFailure,
  RetentionPolicy,
  RetentionResult,
} from '../../ports/persistence/maintenance.ts';
import { withSpan } from './dialect/spans.ts';
import type { DB } from './generated/db.d.ts';
import { asNumber } from './repositories/common.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Rounds of the byte-cap loop before giving up, so a sweep always terminates even when deletes free no space. */
const MAX_BYTE_CAP_ROUNDS = 64;
/** `incremental_vacuum` chunks issued per sweep at most. */
const MAX_VACUUM_CHUNKS = 16;
/**
 * Rows moved to the artifact outbox per statement. bun:sqlite cannot bind 65 536 parameters or more
 * in one statement (the count wraps), so an unbounded batch (a first pass after a long outage, or a
 * lowered `retentionDays`) failed the step every pass while the cascade from `tool_calls` dropped
 * the screenshot rows and orphaned their files (measured: 20 000 screenshots).
 */
export const RETENTION_BATCH_ROWS = 1000;

/** Collaborators of {@link sweepRetention}. */
export interface RetentionContext {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Current size of the database file in bytes. */
  databaseSize(): Promise<number>;
  /** `PRAGMA incremental_vacuum(N)`. */
  incrementalVacuum(pages: number): Promise<void>;
}

class Sweep {
  readonly pruned: Record<string, number> = {};
  readonly failures: RetentionFailure[] = [];
  artifacts = 0;

  constructor(private readonly ctx: RetentionContext) {}

  /** Runs one isolated step; a failure is recorded and never propagates. */
  async step(name: string, fn: () => Promise<number>): Promise<void> {
    try {
      const n = await fn();
      this.pruned[name] = (this.pruned[name] ?? 0) + n;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.failures.push({ step: name, message });
      this.ctx.logger.warn('retention step failed', { step: name, error: message });
    }
  }

  async deleteWhere(
    table:
      | 'tool_calls'
      | 'pages'
      | 'events'
      | 'resource_samples'
      | 'logs'
      | 'template_probes'
      | 'template_refusals'
      | 'vault_access'
      | 'blocked_requests'
      | 'auth_events'
      | 'operator_actions'
      | 'notification_actions'
      | 'site_guard_hits',
    col: string,
    cutoff: number,
  ): Promise<number> {
    const result =
      await sql`DELETE FROM ${sql.table(table)} WHERE ${sql.ref(col)} < ${cutoff}`.execute(
        this.ctx.db,
      );
    return Number(result.numAffectedRows ?? 0n);
  }

  /** Telemetry rows older than `cutoff`; screenshots go through the outbox in the same transaction. */
  async pruneTelemetry(cutoff: number): Promise<void> {
    await this.step('screenshots', async () => {
      let total = 0;
      for (;;) {
        const moved = await this.ctx.db.transaction().execute(async (trx) => {
          const shots = await trx
            .selectFrom('screenshots')
            .select(['event_id', 'path', 'session_id'])
            .where('ts', '<', cutoff)
            .limit(RETENTION_BATCH_ROWS)
            .execute();
          if (shots.length === 0) return 0;
          const now = this.ctx.clock.now();
          await trx
            .insertInto('artifact_outbox')
            .values(
              shots.map((s) => ({
                kind: 'screenshot',
                path: s.path,
                session_id: s.session_id,
                enqueued_at: now,
              })),
            )
            .execute();
          await trx
            .deleteFrom('screenshots')
            .where(
              'event_id',
              'in',
              shots.map((s) => s.event_id),
            )
            .execute();
          return shots.length;
        });
        total += moved;
        this.artifacts += moved;
        if (moved < RETENTION_BATCH_ROWS) return total;
      }
    });
    await this.step('tool_calls', () => this.deleteWhere('tool_calls', 'ts', cutoff));
    await this.step('pages', () => this.deleteWhere('pages', 'ts', cutoff));
    await this.step('events', () => this.deleteWhere('events', 'occurred_at', cutoff));
    await this.step('resource_samples', () => this.deleteWhere('resource_samples', 'ts', cutoff));
    await this.step('logs', () => this.deleteWhere('logs', 'ts', cutoff));
    // Template probes are telemetry (spec 13 §11.10).
    await this.step('template_probes', () => this.deleteWhere('template_probes', 'at', cutoff));
  }

  async pruneAudit(cutoff: number): Promise<void> {
    await this.step('vault_access', () => this.deleteWhere('vault_access', 'ts', cutoff));
    await this.step('blocked_requests', () => this.deleteWhere('blocked_requests', 'ts', cutoff));
    // Refused agents (deferred D60): audit of the access rules, by when each client was last refused.
    await this.step('template_refusals', () =>
      this.deleteWhere('template_refusals', 'last_at', cutoff),
    );
    await this.step('auth_events', () => this.deleteWhere('auth_events', 'occurred_at', cutoff));
    await this.step('operator_actions', () =>
      this.deleteWhere('operator_actions', 'occurred_at', cutoff),
    );
    await this.step('notification_actions', () =>
      this.deleteWhere('notification_actions', 'at', cutoff),
    );
    // Site-pack audit (spec 13 §11.10): never byte-pruned. A pending candidate is live state, not
    // history, so it stays until decided.
    await this.step('site_pack_changes', async () => {
      const result = await this.ctx.db
        .deleteFrom('site_pack_changes')
        .where('decision', 'not in', ['available', 'downloaded'])
        .where('created_at', '<', cutoff)
        .executeTakeFirst();
      return Number(result.numDeletedRows);
    });
    await this.step('site_guard_hits', () => this.deleteWhere('site_guard_hits', 'ts', cutoff));
    await this.step('operator_requests', async () => {
      const result = await this.ctx.db
        .deleteFrom('operator_requests')
        .where('status', '<>', 'pending')
        .where('created_at', '<', cutoff)
        .executeTakeFirst();
      return Number(result.numDeletedRows);
    });
  }

  /** Closed, non-archived sessions past the cutoff whose children are all gone. */
  async pruneSessions(cutoff: number): Promise<void> {
    await this.step('sessions', async () => {
      let total = 0;
      for (;;) {
        const moved = await this.ctx.db.transaction().execute(async (trx) => {
          const rows = await trx
            .selectFrom('sessions as s')
            .select('s.session_id')
            .where('s.closed_at', 'is not', null)
            .where('s.closed_at', '<', cutoff)
            .where('s.archived_at', 'is', null)
            .where(
              sql<boolean>`NOT EXISTS (SELECT 1 FROM tool_calls c WHERE c.session_id = s.session_id)`,
            )
            .where(
              sql<boolean>`NOT EXISTS (SELECT 1 FROM pages c WHERE c.session_id = s.session_id)`,
            )
            .where(
              sql<boolean>`NOT EXISTS (SELECT 1 FROM vault_access c WHERE c.session_id = s.session_id)`,
            )
            .where(
              sql<boolean>`NOT EXISTS (SELECT 1 FROM blocked_requests c WHERE c.session_id = s.session_id)`,
            )
            .where(
              sql<boolean>`NOT EXISTS (SELECT 1 FROM operator_requests c WHERE c.session_id = s.session_id)`,
            )
            .where(
              sql<boolean>`NOT EXISTS (SELECT 1 FROM events c WHERE c.session_id = s.session_id)`,
            )
            .limit(RETENTION_BATCH_ROWS)
            .execute();
          if (rows.length === 0) return 0;
          const ids = rows.map((r) => r.session_id);
          const now = this.ctx.clock.now();
          await trx
            .insertInto('artifact_outbox')
            .values(
              ids.map((id) => ({
                kind: 'session_dir',
                path: `sessions/${id}`,
                session_id: id,
                enqueued_at: now,
              })),
            )
            .execute();
          // Guard hits are audit and outlive their session (spec 13 §11.10); explicit so it does not
          // depend on `foreign_keys` being on (the FK says `ON DELETE SET NULL` too).
          await trx
            .updateTable('site_guard_hits')
            .set({ session_id: null })
            .where('session_id', 'in', ids)
            .execute();
          await trx.deleteFrom('sessions').where('session_id', 'in', ids).execute();
          return ids.length;
        });
        total += moved;
        this.artifacts += moved;
        if (moved < RETENTION_BATCH_ROWS) return total;
      }
    });
  }

  /**
   * Closed MCP connection rows past the cutoff that no remaining session points at. A session keeps
   * its connection row for as long as the session row lives (archived sessions included), so its
   * client metadata never disappears before it does; open connections are never pruned.
   */
  async pruneConnections(cutoff: number): Promise<void> {
    await this.step('mcp_connections', async () => {
      const result = await this.ctx.db
        .deleteFrom('mcp_connections')
        .where('closed_at', 'is not', null)
        .where('closed_at', '<', cutoff)
        .where(
          sql<boolean>`NOT EXISTS (SELECT 1 FROM sessions s WHERE s.connection_id = mcp_connections.connection_id)`,
        )
        .executeTakeFirst();
      return Number(result.numDeletedRows);
    });
  }

  async pruneNotifications(seenCutoff: number, unseenCutoff: number): Promise<void> {
    await this.step('notifications', async () => {
      const result = await this.ctx.db
        .deleteFrom('notifications')
        .where((eb) =>
          eb.or([
            // Reports keep their history for the Reports tab whatever their inbox state (D-45).
            eb.and([
              eb.or([eb('category', 'is', null), eb('category', '!=', 'reports')]),
              eb.or([eb('dismissed_at', '<', seenCutoff), eb('read_at', '<', seenCutoff)]),
            ]),
            eb('created_at', '<', unseenCutoff),
          ]),
        )
        .executeTakeFirst();
      return Number(result.numDeletedRows);
    });
  }

  /**
   * Outbox history (D-34): terminal deliveries and settled channel messages older than the cutoff.
   * Work still to do (`pending`, `sending`, `retrying`) and messages with a pending TTL are kept.
   */
  async pruneNotificationDeliveries(cutoff: number): Promise<void> {
    await this.step('notification_deliveries', async () => {
      const result = await this.ctx.db
        .deleteFrom('notification_deliveries')
        .where('status', 'in', ['sent', 'dead', 'suppressed', 'superseded'])
        .where('updated_at', '<', cutoff)
        .executeTakeFirst();
      return Number(result.numDeletedRows);
    });
    await this.step('notification_channel_messages', async () => {
      const result = await this.ctx.db
        .deleteFrom('notification_channel_messages')
        .where('updated_at', '<', cutoff)
        .where((eb) => eb.or([eb('deleted_at', 'is not', null), eb('expires_at', 'is', null)]))
        .executeTakeFirst();
      return Number(result.numDeletedRows);
    });
  }

  /** Act-button tokens (D-41) that expired before `cutoff`, used or not. */
  async pruneActionTokens(cutoff: number): Promise<void> {
    await this.step('notification_action_tokens', async () => {
      const result = await this.ctx.db
        .deleteFrom('notification_action_tokens')
        .where('expires_at', '<', cutoff)
        .executeTakeFirst();
      return Number(result.numDeletedRows);
    });
  }

  async oldestTelemetryTs(): Promise<number | null> {
    const result = await sql<{ m: number | null }>`
      SELECT MIN(ts) AS m FROM (
        SELECT ts FROM tool_calls UNION ALL SELECT ts FROM pages UNION ALL SELECT occurred_at AS ts FROM events
      )`.execute(this.ctx.db);
    const m = result.rows[0]?.m;
    return m === null || m === undefined ? null : asNumber(m);
  }
}

/**
 * One pass: age-prune telemetry, audit, sessions and notifications; enforce the byte cap by
 * pruning progressively older telemetry slices; reclaim pages in bounded `incremental_vacuum`
 * chunks. Never throws; failed steps are reported in `failures`.
 */
export async function sweepRetention(
  ctx: RetentionContext,
  policy: RetentionPolicy,
): Promise<RetentionResult> {
  return withSpan('retention.sweep', {}, async (span) => {
    const startedAt = ctx.clock.now();
    const bytesBefore = await ctx.databaseSize().catch(() => 0);
    const sweep = new Sweep(ctx);
    const now = startedAt;
    const telemetryCutoff = now - Math.max(1, policy.retentionDays) * DAY_MS;
    const auditCutoff = now - Math.max(1, policy.auditRetentionDays) * DAY_MS;
    const chunk = Math.max(1, policy.vacuumChunkPages ?? 256);

    await sweep.pruneTelemetry(telemetryCutoff);
    await sweep.pruneAudit(auditCutoff);
    await sweep.pruneSessions(telemetryCutoff);
    await sweep.pruneConnections(telemetryCutoff);
    await sweep.pruneNotifications(
      now - (policy.notificationSeenDays ?? 30) * DAY_MS,
      now - (policy.notificationDays ?? 90) * DAY_MS,
    );
    await sweep.pruneNotificationDeliveries(now - (policy.notificationDeliveryDays ?? 30) * DAY_MS);
    await sweep.pruneActionTokens(now - DAY_MS);
    await sweep.step('idempotency_keys', async () => {
      const result = await ctx.db
        .deleteFrom('idempotency_keys')
        .where('created_at', '<', now - DAY_MS)
        .executeTakeFirst();
      return Number(result.numDeletedRows);
    });

    // Byte cap: advance a cutoff ~20% from the oldest telemetry toward now each round.
    for (let round = 0; round < MAX_BYTE_CAP_ROUNDS; round++) {
      let size = 0;
      try {
        await ctx.incrementalVacuum(chunk);
        size = await ctx.databaseSize();
      } catch (error) {
        sweep.failures.push({ step: 'byte_cap', message: String(error) });
        break;
      }
      if (size <= policy.retentionBytes) break;
      const oldest = await sweep.oldestTelemetryTs().catch(() => null);
      if (oldest === null) break;
      const step = Math.max(1, Math.floor((now - oldest) * 0.2));
      const cutoff = oldest + step >= now ? now + 1 : oldest + step;
      await sweep.pruneTelemetry(cutoff);
      await sweep.pruneSessions(cutoff);
    }

    for (let i = 0; i < MAX_VACUUM_CHUNKS; i++) {
      let freelist = 0;
      try {
        const result = await sql<{
          n: number;
        }>`SELECT freelist_count AS n FROM pragma_freelist_count`.execute(ctx.db);
        freelist = asNumber(result.rows[0]?.n);
        if (freelist === 0) break;
        await ctx.incrementalVacuum(chunk);
      } catch (error) {
        sweep.failures.push({ step: 'incremental_vacuum', message: String(error) });
        break;
      }
    }

    const bytesAfter = await ctx.databaseSize().catch(() => bytesBefore);
    const durationMs = Math.max(0, ctx.clock.now() - startedAt);
    const prunedTotal = Object.values(sweep.pruned).reduce((a, b) => a + b, 0);
    span.setAttribute('browserhive.pruned', prunedTotal);
    span.setAttribute('browserhive.failed', sweep.failures.length);
    ctx.logger.info('retention pass', {
      pruned: prunedTotal,
      artifacts: sweep.artifacts,
      failures: sweep.failures.length,
      bytes_before: bytesBefore,
      bytes_after: bytesAfter,
      duration_ms: durationMs,
    });
    return {
      startedAt,
      durationMs,
      prunedRows: sweep.pruned,
      artifactsEnqueued: sweep.artifacts,
      bytesBefore,
      bytesAfter,
      failures: sweep.failures,
    };
  });
}
