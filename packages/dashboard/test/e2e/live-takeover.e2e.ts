/** @module dashboard/test/e2e/live-takeover.e2e — takeover typing in the live view against a running daemon: an agent asks for a takeover, the operator clicks a field in the live page (which captures the keyboard), types, deletes with Backspace and submits with Enter; the agent's page sees the value (spec 04 §12.3.1); desktop only (a touch press does not capture); skips cleanly without a daemon */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { expect, type Page, test } from '@playwright/test';

const baseUrl = process.env['BROWSERHIVE_E2E_URL'];
const seedPassword = process.env['BROWSERHIVE_E2E_PASSWORD'];
const rotatedPassword = `${seedPassword ?? ''}-rotated-e2e`;

/** A large field at the page's top-left whose form puts the submitted value in the title. */
const FORM = `<!doctype html><title>form</title>
<style>body{margin:0} input{position:absolute;left:0;top:0;width:640px;height:160px;margin:0;font-size:48px}</style>
<form onsubmit="event.preventDefault(); document.title = 'submitted:' + this.q.value">
<input name="q" autocomplete="off"></form>`;

/** Signs in over REST with the seed or the rotated password (rotating the seed when needed). */
async function signIn(page: Page): Promise<void> {
  const headers = { origin: baseUrl ?? '' };
  for (const password of [seedPassword ?? '', rotatedPassword]) {
    const response = await page.request.post('/api/v1/auth/login', { data: { password }, headers });
    if (!response.ok()) continue;
    const body = (await response.json()) as { must_change_password?: boolean };
    if (body.must_change_password === true) {
      const changed = await page.request.post('/api/v1/auth/change-password', {
        data: { current_password: password, new_password: rotatedPassword },
        headers,
      });
      if (!changed.ok()) throw new Error(`seed rotation failed: ${changed.status()}`);
      const again = await page.request.post('/api/v1/auth/login', {
        data: { password: rotatedPassword },
        headers,
      });
      if (!again.ok()) throw new Error(`sign-in after rotation failed: ${again.status()}`);
    }
    return;
  }
  throw new Error('sign-in failed with both the seed and the rotated password');
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>): unknown {
  const content = Array.isArray(result.content) ? result.content : [];
  const first: unknown = content[0];
  const text =
    typeof first === 'object' && first !== null && 'text' in first && typeof first.text === 'string'
      ? first.text
      : 'null';
  return JSON.parse(text);
}

test.describe('live view takeover', () => {
  test.skip(
    baseUrl === undefined || seedPassword === undefined,
    'BROWSERHIVE_E2E_URL / BROWSERHIVE_E2E_PASSWORD not set',
  );

  let site: Server | undefined;
  let client: Client | undefined;
  test.afterEach(async () => {
    await client?.close().catch(() => undefined);
    await new Promise<void>((resolve) => (site ? site.close(() => resolve()) : resolve()));
  });

  test('clicking the page captures the keyboard: typing, Backspace and Enter reach the page', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name === 'phone', 'a touch press does not capture the keyboard');
    site = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(FORM);
    });
    await new Promise<void>((resolve) => site?.listen(0, '127.0.0.1', resolve));
    const { port } = site.address() as AddressInfo;

    client = new Client({ name: 'live-takeover-e2e', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)) as unknown as Transport,
    );
    const agent = client;
    const launched = textOf(
      await agent.callTool({ name: 'launch_session', arguments: { slug: 'live-keys' } }),
    ) as { session_id?: string };
    const sessionId = String(launched.session_id);
    await agent.callTool({
      name: 'navigate',
      arguments: { session_id: sessionId, url: `http://127.0.0.1:${port}/form` },
    });
    const pending = agent.callTool(
      {
        name: 'request_attention',
        arguments: { session_id: sessionId, reason: 'type the code', mode: 'takeover' },
      },
      undefined,
      { timeout: 120_000 },
    );

    await signIn(page);
    // `live=1` opens the live view without `takeover=1`, which would arm the capture itself.
    await page.goto(`/sessions/${sessionId}?live=1`);
    const live = page.getByRole('region', { name: 'Live view' });
    await expect(live.getByTestId('live-status')).toHaveText('Live', { timeout: 20_000 });
    const capture = live.getByRole('switch', { name: 'Capture keyboard' });
    await expect(capture).toHaveAttribute('aria-checked', 'false');
    await expect(live.getByText('Click the page to drive the pointer and type.')).toBeVisible();

    // The field covers the top-left of the page; click inside it, then type.
    const canvas = live.getByRole('img', { name: 'Live view of live-keys' });
    const box = await canvas.boundingBox();
    if (box === null) throw new Error('no canvas box');
    await canvas.click({ position: { x: box.width * 0.1, y: box.height * 0.05 } });
    await expect(capture).toHaveAttribute('aria-checked', 'true');
    await expect(canvas).toBeFocused();
    await page.keyboard.type('abcd', { delay: 30 });
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');

    await expect
      .poll(
        async () => {
          const tabs = textOf(
            await agent.callTool({ name: 'list_tabs', arguments: { session_id: sessionId } }),
          );
          return Array.isArray(tabs) ? (tabs[0] as { title?: string } | undefined)?.title : null;
        },
        { timeout: 10_000 },
      )
      .toBe('submitted:abc');

    // Shift+Esc gives the keyboard back to the dashboard; the next click takes it again.
    await page.keyboard.press('Shift+Escape');
    await expect(capture).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('x');
    await canvas.click({ position: { x: box.width * 0.2, y: box.height * 0.05 } });
    await expect(capture).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('End');
    await page.keyboard.type('y');
    await page.keyboard.press('Enter');
    await expect
      .poll(
        async () => {
          const tabs = textOf(
            await agent.callTool({ name: 'list_tabs', arguments: { session_id: sessionId } }),
          );
          return Array.isArray(tabs) ? (tabs[0] as { title?: string } | undefined)?.title : null;
        },
        { timeout: 10_000 },
      )
      .toBe('submitted:abcy');

    const open = await page.request.get(`/api/v1/attention?status=pending&session_id=${sessionId}`);
    const rows = ((await open.json()) as { data?: { request_id?: string }[] }).data ?? [];
    const requestId = rows[0]?.request_id ?? '';
    const resolved = await page.request.post(`/api/v1/attention/${requestId}/resolve`, {
      data: { decision: 'resolve', message: 'done' },
      headers: { origin: baseUrl ?? '' },
    });
    expect(resolved.ok()).toBe(true);
    await pending;
    await agent.callTool({ name: 'close_session', arguments: { session_id: sessionId } });
  });
});
