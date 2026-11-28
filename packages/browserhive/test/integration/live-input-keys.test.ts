/** @module test/integration/live-input-keys.test — takeover keys reach the page as the dashboard sends them: a click focuses a field, letters type, Backspace deletes, Enter submits the form (spec 04 §12.3.1). */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { bootServer, type RunningServer } from '../../src/composition/index.ts';
import { bootInputFor, type CapturedOutput, tempDir } from '../composition/support.ts';

let dir: ReturnType<typeof tempDir>;
let server: RunningServer;
let output: CapturedOutput;
let base = '';
let cookie = '';
let pages: ReturnType<typeof Bun.serve> | undefined;

/** A field at the top-left corner whose form puts the submitted value in the title. */
const FORM = `<!doctype html><title>form</title>
<style>body{margin:0} input{position:absolute;left:0;top:0;width:300px;height:40px;margin:0}</style>
<form onsubmit="event.preventDefault(); document.title = 'submitted:' + this.q.value">
<input name="q" autocomplete="off"></form>`;

function seeded(pattern: RegExp): string {
  const match = pattern.exec(output.out.join('\n'));
  if (match?.[1] === undefined) throw new Error(`banner lacks ${pattern}`);
  return match[1];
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

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${base}/api/v1${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', origin: base, cookie, ...init.headers },
  });
}

async function waitFor<T>(probe: () => Promise<T | null>, timeoutMs = 10_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() > until) throw new Error('condition not met in time');
    await Bun.sleep(100);
  }
}

/** A key press as the dashboard's `keyInput` builds it (text for printable keys and Enter). */
function press(key: string, code: string, vk?: number): unknown[] {
  const text = key.length === 1 ? key : key === 'Enter' ? '\r' : undefined;
  const common = {
    type: 'key',
    key,
    code,
    modifiers: 0,
    ...(vk !== undefined && { windowsVirtualKeyCode: vk }),
  };
  return [
    { ...common, action: 'keyDown', ...(text !== undefined && { text }) },
    { ...common, action: 'keyUp' },
  ];
}

beforeAll(async () => {
  pages = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(FORM, { headers: { 'content-type': 'text/html' } }),
  });
  dir = tempDir('bh-live-keys-');
  const input = bootInputFor(dir.path, {
    admin: true,
    auth: 'off',
    defaultHeadless: true,
    minAttentionWait: 0,
  });
  output = input.output;
  server = await bootServer(input);
  base = server.url ?? '';
  const password = seeded(/first-run password: (\S+)/);
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ password }),
  });
  expect(login.status).toBe(200);
  cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const change = await api('/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ current_password: password, new_password: 'live-keys-password-42' }),
  });
  expect(change.status).toBe(200);
});

afterAll(async () => {
  await server.stop();
  pages?.stop(true);
  dir.cleanup();
});

describe('takeover keyboard input', () => {
  it('types into a field, Backspace deletes, Enter submits the form', async () => {
    const client = new Client({ name: 'live-keys-test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`)) as unknown as Transport,
    );
    const launched = textOf(
      await client.callTool({ name: 'launch_session', arguments: { slug: 'live-keys' } }),
    );
    const sessionId =
      typeof launched === 'object' && launched !== null && 'session_id' in launched
        ? String(launched.session_id)
        : '';
    expect(sessionId).not.toBe('');
    await client.callTool({
      name: 'navigate',
      arguments: { session_id: sessionId, url: `http://127.0.0.1:${pages?.port}/form` },
    });

    const pending = client.callTool(
      {
        name: 'request_attention',
        arguments: { session_id: sessionId, reason: 'type the code', mode: 'takeover' },
      },
      undefined,
      { timeout: 120_000 },
    );
    const requestId = await waitFor(async () => {
      const res = await api(`/attention?status=pending&session_id=${sessionId}`);
      const body = (await res.json()) as { data?: { request_id?: string }[] };
      return body.data?.[0]?.request_id ?? null;
    });

    const send = async (inputs: unknown[]) => {
      const res = await api(`/sessions/${sessionId}/input`, {
        method: 'POST',
        body: JSON.stringify({ inputs }),
      });
      expect(await res.json()).toEqual({ accepted: inputs.length, rejected: [] });
    };
    // Click the field, type "abcd", delete the "d", submit.
    await send([
      { type: 'mouse', action: 'mousePressed', x: 20, y: 20, button: 'left', clickCount: 1 },
      { type: 'mouse', action: 'mouseReleased', x: 20, y: 20, button: 'left', clickCount: 1 },
    ]);
    await send([
      ...press('a', 'KeyA', 65),
      ...press('b', 'KeyB', 66),
      ...press('c', 'KeyC', 67),
      ...press('d', 'KeyD', 68),
    ]);
    await send(press('Backspace', 'Backspace', 8));
    await send(press('Enter', 'Enter', 13));

    const submitted = (value: string) =>
      waitFor(async () => {
        const tabs = textOf(
          await client.callTool({ name: 'list_tabs', arguments: { session_id: sessionId } }),
        );
        const first = Array.isArray(tabs) ? (tabs[0] as { title?: string } | undefined) : undefined;
        return first?.title === `submitted:${value}` ? first.title : null;
      });
    expect(await submitted('abc')).toBe('submitted:abc');

    // A client that sends Enter without its text (an older dashboard, a REST caller) submits too:
    // the server adds the `\r`.
    await send([
      ...press('x', 'KeyX', 88),
      { type: 'key', action: 'keyDown', key: 'Enter', code: 'Enter' },
    ]);
    expect(await submitted('abcx')).toBe('submitted:abcx');

    const resolved = await api(`/attention/${requestId}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'resolve', message: 'done' }),
    });
    expect(resolved.status).toBe(200);
    await pending;
    await client.callTool({ name: 'close_session', arguments: { session_id: sessionId } });
    await client.close();
  });
});
