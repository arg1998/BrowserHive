/** @module interface/mcp/tools/sealed-reading.test — the reading tools in a sealed template session (spec 13 §5.4, spec 02 §3.6): get_content, get_text and snapshot redact a sealed value on the whole text before the page cut, so a value cut at a page boundary never reaches the agent in two halves; get_cookies keeps cookie values hidden whatever include_values says; delete_saved_auth reaches only the caller's own saved logins, never a template principal's. */

import { afterEach, describe, expect, it } from 'bun:test';
import { FakeSessionView } from '../../../../test/helpers/fake-session-view.ts';
import { fakeCookie } from '../../../../test/helpers/fake-template-host.ts';
import {
  createToolHarness,
  type ToolHarness,
  textOf,
} from '../../../../test/helpers/fake-transport.ts';
import { extendHandle } from '../../../../test/helpers/tool-fakes.ts';
import { executeTool } from '../../../../test/helpers/tool-run.ts';
import { agentPrincipal } from '../../../domain/auth/principal.ts';

let h: ToolHarness;
afterEach(async () => h.close());

/**
 * A cookie value of the template's site: long enough to count as a possible secret. Built at run
 * time so no secret-shaped literal is committed (gitleaks scans every commit).
 */
const SECRET = ['mailbox', 'session', 'value', 'q'.repeat(8), '7'.repeat(8)].join('-');

/** A sealed live template session on `site-a.test` whose jar holds {@link SECRET}. */
async function sealedSession(): Promise<{ id: string; view: FakeSessionView }> {
  const view = new FakeSessionView('mail-00000001');
  extendHandle(view, h.script);
  h.script.cookies = [
    { ...fakeCookie('.site-a.test', 'sid', SECRET) },
    { ...fakeCookie('.other.test', 'theme', 'dark-theme-value-0123456789') },
  ];
  const session = await h.services.sessions.createVirtual(
    { slug: 'mail' },
    { subject: 'local' },
    {
      template: {
        templateId: 'tp-fixture001',
        name: 'webmail',
        version: null,
        mode: 'live',
        sealed: true,
        sealing: {
          hideCookieValues: true,
          forceDisableEvaluate: true,
          refuseCookieWrites: true,
          refuseStateExport: true,
        },
        sites: [{ site: 'site-a.test', status: 'signed_in' }],
      },
      proxyLabel: null,
      reserve: () => () => undefined,
      acquire: async () => undefined,
      open: async () => view,
    },
  );
  return { id: session.id, view };
}

interface Page {
  readonly total_chars: number;
  readonly truncated: boolean;
  readonly next_offset: number | null;
  readonly [field: string]: unknown;
}

/** Every page of `field`, from offset 0 along `next_offset`. */
async function readAll(
  tool: 'get_content' | 'get_text' | 'snapshot',
  field: 'html' | 'text' | 'tree',
  args: Record<string, unknown>,
): Promise<string[]> {
  const chunks: string[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const { value } = await executeTool(h, tool, { ...args, offset });
    const page = value as Page;
    const chunk = page[field];
    if (typeof chunk !== 'string') throw new Error(`${tool} returned no ${field}`);
    chunks.push(chunk);
    offset = page.next_offset;
    if (chunks.length > 50) throw new Error('paging made no progress');
  }
  return chunks;
}

/** True when `chunk` holds any 6-character piece of {@link SECRET}. */
function leaks(chunk: string): boolean {
  for (let i = 0; i + 6 <= SECRET.length; i += 1) {
    if (chunk.includes(SECRET.slice(i, i + 6))) return true;
  }
  return false;
}

describe('reading tools in a sealed session: the value is sealed before the page cut', () => {
  const prefix = 'x'.repeat(40);
  const body = `${prefix} ${SECRET} tail`;
  // Pages of 50 characters: unredacted, the first page ends 9 characters into the value and the
  // second starts with the rest, so neither half matches the value on its own.
  const cut = prefix.length + 10;

  const cases = [
    {
      tool: 'get_text',
      field: 'text',
      script: (view: FakeSessionView) => {
        void view;
        h.script.readText = body;
      },
    },
    {
      tool: 'get_content',
      field: 'html',
      script: (view: FakeSessionView) => {
        view.firstPage.script.html = body;
      },
    },
    {
      tool: 'snapshot',
      field: 'tree',
      script: (view: FakeSessionView) => {
        void view;
        h.script.aria = body;
      },
    },
  ] as const;

  for (const { tool, field, script } of cases) {
    it(`${tool}: a sealed value straddling the page boundary appears in neither page`, async () => {
      h = await createToolHarness();
      const { id, view } = await sealedSession();
      script(view);
      const chunks = await readAll(tool, field, { session_id: id, max_chars: cut });
      expect(chunks.length).toBeGreaterThan(1);
      for (const chunk of chunks)
        expect({ chunk, leaks: leaks(chunk) }).toEqual({ chunk, leaks: false });
      // The offsets index the sealed text: the pages put back together are exactly it.
      expect(chunks.join('')).toBe(`${prefix} [sealed] tail`);
    });
  }

  it('the same reads in an ordinary session return the value as it is', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    h.script.cookies = [{ ...fakeCookie('.site-a.test', 'sid', SECRET) }];
    h.script.readText = body;
    const chunks = await readAll('get_text', 'text', { session_id: id, max_chars: cut });
    expect(chunks.join('')).toBe(body);
  });
});

describe('get_cookies in a sealed session', () => {
  it('include_values: true cannot reveal values: the template sites, values empty, sealed: true', async () => {
    h = await createToolHarness();
    const { id } = await sealedSession();
    for (const include_values of [true, false, undefined]) {
      const { value } = await executeTool(h, 'get_cookies', {
        session_id: id,
        ...(include_values !== undefined && { include_values }),
      });
      expect(value).toEqual({
        cookies: [{ ...fakeCookie('.site-a.test', 'sid', SECRET), value: '' }],
        sealed: true,
      });
    }
  });

  it('an ordinary session still honours include_values both ways', async () => {
    h = await createToolHarness();
    const id = await h.launch();
    h.script.cookies = [{ ...fakeCookie('.site-a.test', 'sid', SECRET) }];
    const full = await executeTool(h, 'get_cookies', { session_id: id, include_values: true });
    expect(full.value).toEqual({ cookies: [fakeCookie('.site-a.test', 'sid', SECRET)] });
    const names = await executeTool(h, 'get_cookies', { session_id: id, include_values: false });
    expect(names.value).toEqual({
      cookies: [{ ...fakeCookie('.site-a.test', 'sid', SECRET), value: '' }],
    });
  });
});

describe('delete_saved_auth and template principals', () => {
  it("an agent with a sealed session deletes only its own saved logins, never a template:<id> principal's", async () => {
    h = await createToolHarness();
    // A login saved under the synthetic principal of a template's vault re-login (`template:<id>`,
    // reserved: no agent token can take it), in its own per-principal directory.
    const relogin = await h.connect(agentPrincipal('template:tp-fixture001', {}));
    const other = await h.launch({ slug: 'relogin' }, relogin);
    await executeTool(h, 'save_storage_state', { session_id: other, name: 'work' }, relogin);
    const { id } = await sealedSession();
    // The sealed session cannot export its state into a saved login at all.
    expect(
      textOf(await h.call('save_storage_state', { session_id: id, name: 'work' })),
    ).toStartWith('[SESSION_SEALED]');
    expect(textOf(await h.call('delete_saved_auth', { name: 'work' }))).toBe(
      "[AUTH_STATE_NOT_FOUND] No saved auth snapshot named 'work'. Use list_saved_auths to see what is available.",
    );
    const kept = (await executeTool(h, 'list_saved_auths', {}, relogin)).value as {
      name: string;
    }[];
    expect(kept.map((e) => e.name)).toEqual(['work']);
  });
});
