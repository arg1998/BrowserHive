/** @module composition/phases/domain-notifications.test — notification screenshots are pruned soon after start, not only a whole prune interval later (spec 03 §9.5, D-36). */

import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerConfig } from '@browserhive/contracts/config';
import { createLogger, createSystemClock, type Repositories } from '@browserhive/core/runtime';
import {
  IMAGE_FIRST_PRUNE_DELAY_MS,
  IMAGE_KEEP_MS,
  IMAGE_PRUNE_INTERVAL_MS,
  type NotificationPartsInput,
  notificationParts,
} from './domain-notifications.ts';

let dir = '';
afterEach(async () => {
  if (dir !== '') await rm(dir, { recursive: true, force: true });
});

function harness(dataDir: string, now: number) {
  const timers: { kind: 'schedule' | 'every'; ms: number; fn: () => void; live: boolean }[] = [];
  const add = (kind: 'schedule' | 'every') => (fn: () => void, ms: number) => {
    const timer = { kind, ms, fn, live: true };
    timers.push(timer);
    return () => {
      timer.live = false;
    };
  };
  const undo: (() => void | Promise<void>)[] = [];
  const clock = { ...createSystemClock(), now: () => now };
  const input: NotificationPartsInput = {
    config: { dataDir } as ServerConfig,
    repos: {} as Repositories,
    clock,
    ids: { opaque: (n: number) => 'x'.repeat(n) } as unknown as NotificationPartsInput['ids'],
    logger: createLogger({ level: 'error', format: 'json', clock, stream: { write: () => true } }),
    operators: { attention: null, vault: null } as unknown as NotificationPartsInput['operators'],
    timers: { schedule: add('schedule'), every: add('every') },
    undo,
  };
  return { timers, undo, parts: notificationParts(input) };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 5));
}

describe('notification screenshot pruning', () => {
  it('prunes a few minutes after start, then every interval', async () => {
    dir = await mkdtemp(join(tmpdir(), 'bh-notif-images-'));
    const images = join(dir, 'notifications', 'images');
    await mkdir(images, { recursive: true });
    const now = Date.now();
    const old = join(images, 'nimg-aaaaaaaaaaaaaaaa.jpg');
    await writeFile(old, 'old');
    const aged = new Date(now - IMAGE_KEEP_MS - 60_000);
    await utimes(old, aged, aged);
    await writeFile(join(images, 'nimg-bbbbbbbbbbbbbbbb.jpg'), 'new');

    const { timers, undo, parts } = harness(dir, now);
    const first = timers.find((t) => t.kind === 'schedule' && t.ms === IMAGE_FIRST_PRUNE_DELAY_MS);
    const repeat = timers.find((t) => t.kind === 'every' && t.ms === IMAGE_PRUNE_INTERVAL_MS);
    expect(first).toBeDefined();
    expect(repeat).toBeDefined();
    expect(IMAGE_FIRST_PRUNE_DELAY_MS).toBeLessThan(IMAGE_PRUNE_INTERVAL_MS);

    first?.fn();
    await settle();
    expect(await readdir(images)).toEqual(['nimg-bbbbbbbbbbbbbbbb.jpg']);

    // Stopping cancels both timers.
    parts.stopImagePrune();
    expect(first?.live).toBe(false);
    expect(repeat?.live).toBe(false);
    for (const fn of undo) await fn();
  });
});
