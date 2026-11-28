/** @module contracts/test/http/relogin-queue.test — `POST …/relogin` `queue` (D37): a REST equivalent of the notification's Re-login button, window re-logins only. */
import { describe, expect, it } from 'bun:test';
import { StartReloginRequest } from '../../src/http/index.ts';

describe('StartReloginRequest queue (D37)', () => {
  it('defaults to false and is accepted with a window re-login', () => {
    expect(StartReloginRequest.parse({ site_id: 'site-a.test' }).queue).toBe(false);
    expect(StartReloginRequest.parse({ site_id: 'site-a.test', queue: true })).toEqual({
      site_id: 'site-a.test',
      method: 'window',
      let_agents_continue: false,
      queue: true,
    });
  });

  it('is refused with vault or let_agents_continue', () => {
    expect(
      StartReloginRequest.safeParse({ site_id: 'site-a.test', method: 'vault', queue: true })
        .success,
    ).toBe(false);
    expect(
      StartReloginRequest.safeParse({
        site_id: 'site-a.test',
        let_agents_continue: true,
        queue: true,
      }).success,
    ).toBe(false);
  });
});
