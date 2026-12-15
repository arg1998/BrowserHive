/**
 * @module test/persistence/retention-large-batch.test — a retention pass over more expired rows than
 * one bun:sqlite statement can bind (65 536 parameters): screenshots and empty closed sessions.
 */

import { afterEach, beforeEach, expect, it } from 'bun:test';
import { SqliteMaintenanceService } from '../../src/infra/persistence/maintenance.ts';
import { sessionRecord } from './helpers.ts';
import { openMemory, type TestDb } from './setup.ts';

const DAY = 86_400_000;
const NOW = 1_700_000_000_000;
const OLD = NOW - 10 * DAY;
const ROWS = 20_000;
const policy = { retentionDays: 7, retentionBytes: 1024 ** 3, auditRetentionDays: 90 };

let t: TestDb;
let maintenance: SqliteMaintenanceService;
beforeEach(async () => {
  t = await openMemory();
  t.clock.set(NOW);
  maintenance = new SqliteMaintenanceService({
    handle: t.handle,
    clock: t.clock,
    logger: t.logger,
    appVersion: 'test',
  });
});
afterEach(async () => {
  await t.close();
});

function outboxCount(kind: string): number {
  const row = t.handle.raw
    .query('SELECT COUNT(*) AS c FROM artifact_outbox WHERE kind = ?')
    .get(kind) as { c: number };
  return row.c;
}

it('moves every expired screenshot to the outbox, however many expire at once', async () => {
  await t.repos.sessions.insert(
    sessionRecord({
      sessionId: 'old-00000001',
      createdAt: OLD,
      closedAt: OLD + 1,
      closedReason: 'user',
      state: 'closed',
    }),
  );
  const raw = t.handle.raw;
  const call = raw.prepare(
    `INSERT INTO tool_calls (event_id, session_id, tool, args_json, ok, result_size_bytes, duration_ms, ts, seq)
     VALUES (?, 'old-00000001', 'screenshot', '{}', 1, 0, 1, ?, ?)`,
  );
  const shot = raw.prepare(
    `INSERT INTO screenshots (event_id, session_id, path, kind, content_type, width, height, size_bytes, ts)
     VALUES (?, 'old-00000001', ?, 'tool', 'image/jpeg', 1, 1, 1, ?)`,
  );
  raw.transaction(() => {
    for (let i = 0; i < ROWS; i++) {
      call.run(`tc-${i}`, OLD, i);
      shot.run(`tc-${i}`, `sessions/old-00000001/screenshots/tc-${i}.jpg`, OLD);
    }
  })();

  const result = await maintenance.retentionSweep(policy);

  expect(result.failures).toEqual([]);
  expect(result.prunedRows['screenshots']).toBe(ROWS);
  // Every file is queued for deletion; none is orphaned by the cascade from `tool_calls`.
  expect(outboxCount('screenshot')).toBe(ROWS);
});

it('deletes every expired empty session, however many expire at once', async () => {
  const raw = t.handle.raw;
  const insert = raw.prepare(
    `INSERT INTO sessions (session_id, slug, owner, channel, headless, persistence_mode, stealth, fingerprint, humanize,
       state, created_at, last_activity_at, lease_expires_at, closed_at, closed_reason, config_json)
     VALUES (?, 'old', 'local', 'chromium', 1, 'memory', 1, 0, 0, 'closed', ?, ?, ?, ?, 'user', '{}')`,
  );
  raw.transaction(() => {
    for (let i = 0; i < ROWS; i++) {
      insert.run(`old-${String(i).padStart(8, '0')}`, OLD, OLD, OLD, OLD + 1);
    }
  })();

  const result = await maintenance.retentionSweep(policy);

  expect(result.failures).toEqual([]);
  expect(result.prunedRows['sessions']).toBe(ROWS);
  expect(outboxCount('session_dir')).toBe(ROWS);
});
