/** @module interface/mcp/tools/sealed-reading-encodings.test — the reading tools in a sealed template session, through the full dispatcher (review of PR #105, F1): get_text, get_content and snapshot redact a cookie value in every escaped or encoded form a page holds it in (lower-case percent-encoding, the `\u003d` and `\/` JSON escapes, Chromium's serializer escaping `&` but not `"` or `'`), and repeated or straddling copies at every page cut. */

import { afterEach, describe, expect, it } from 'bun:test';
import { FakeSessionView } from '../../../../test/helpers/fake-session-view.ts';
import { fakeCookie } from '../../../../test/helpers/fake-template-host.ts';
import { createToolHarness, type ToolHarness } from '../../../../test/helpers/fake-transport.ts';
import { extendHandle } from '../../../../test/helpers/tool-fakes.ts';
import { executeTool } from '../../../../test/helpers/tool-run.ts';

let h: ToolHarness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

/**
 * A cookie value of the template's site: long enough to count as a possible secret. Built at run
 * time so no secret-shaped literal is committed (gitleaks scans every commit).
 */
const SECRET = ['mailbox', 'session', 'value', 'q'.repeat(8), '7'.repeat(8)].join('-');

/** A sealed live template session on `site-a.test` whose jar holds `jarValue`. */
async function sealedSession(
  harness: ToolHarness,
  jarValue: string,
): Promise<{ id: string; view: FakeSessionView }> {
  const view = new FakeSessionView('mail-00000001');
  extendHandle(view, harness.script);
  harness.script.cookies = [
    { ...fakeCookie('.site-a.test', 'sid', jarValue) },
    { ...fakeCookie('.other.test', 'theme', 'dark-theme-value-0123456789') },
  ];
  const session = await harness.services.sessions.createVirtual(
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

/** True when `text` holds any 6-character piece of `secret`. */
function leaksOf(secret: string, text: string): boolean {
  for (let i = 0; i + 6 <= secret.length; i += 1) {
    if (text.includes(secret.slice(i, i + 6))) return true;
  }
  return false;
}

const tools = [
  {
    tool: 'get_text',
    field: 'text',
    set: (harness: ToolHarness, _v: FakeSessionView, body: string) => {
      harness.script.readText = body;
    },
  },
  {
    tool: 'get_content',
    field: 'html',
    set: (_harness: ToolHarness, v: FakeSessionView, body: string) => {
      v.firstPage.script.html = body;
    },
  },
  {
    tool: 'snapshot',
    field: 'tree',
    set: (harness: ToolHarness, _v: FakeSessionView, body: string) => {
      harness.script.aria = body;
    },
  },
] as const;

/** Every page `tool` returns for `body` in a sealed session whose jar holds `value`, from offset 0 along `next_offset`. */
async function readAll(
  value: string,
  body: string,
  tool: (typeof tools)[number],
  maxChars: number,
): Promise<string[]> {
  const harness = await createToolHarness();
  h = harness;
  const { id, view } = await sealedSession(harness, value);
  tool.set(harness, view, body);
  const chunks: string[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const { value: result } = await executeTool(harness, tool.tool, {
      session_id: id,
      max_chars: maxChars,
      offset,
    });
    const page = result as Page;
    const chunk = page[tool.field];
    if (typeof chunk !== 'string') throw new Error(`${tool.tool} returned no ${tool.field}`);
    chunks.push(chunk);
    offset = page.next_offset;
    if (chunks.length > 50) throw new Error('paging made no progress');
  }
  await harness.close();
  h = null;
  return chunks;
}

describe('repeated and straddling sealed values, every cut', () => {
  for (const tool of tools) {
    it(`${tool.tool}: three copies, cuts 7..70`, async () => {
      const body = `ab${SECRET}${SECRET} middle "${SECRET}" end`;
      for (let cut = 7; cut <= 70; cut += 9) {
        const chunks = await readAll(SECRET, body, tool, cut);
        for (const c of chunks) expect(leaksOf(SECRET, c)).toBe(false);
        expect(leaksOf(SECRET, chunks.join(''))).toBe(false);
      }
    });
  }
});

/** A base64-like value with `/`, `+` and `=` padding (built from parts for gitleaks). */
const B64 = ['AbCdEf/GhIj+KlMn', 'OpQr/StUv', '=='].join('');
/** Values with `&` next to `"` or `'`, which Chromium's serializer escapes only in part. */
const TAIL = ['Zq9xW2', 'vB7mK4'].join('');
const AMPQ = `tok&en"${TAIL}`;
const AMPAPOS = `tok&en'${TAIL}`;

const encodedCases: { name: string; value: string; body: string; piece: string }[] = [
  {
    name: 'URL-encoded (upper hex)',
    value: B64,
    body: `see ?t=${encodeURIComponent(B64)} x`,
    piece: encodeURIComponent(B64).slice(0, 16),
  },
  {
    name: 'URL-encoded (lower hex)',
    value: B64,
    body: `see ?t=${encodeURIComponent(B64).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())} x`,
    piece: 'OpQr%2fStUv',
  },
  {
    name: 'JSON \\u003d escaping of =',
    value: B64,
    body: `{"t":"${B64.replace(/=/g, '\\u003d')}"}`,
    piece: 'GhIj+KlMn',
  },
  {
    name: 'JSON \\/ escaping of /',
    value: B64,
    body: `{"t":"${B64.replace(/\//g, '\\/')}"}`,
    piece: 'GhIj+KlMn',
  },
  {
    name: 'HTML text node with & and "',
    value: AMPQ,
    body: `<p>${AMPQ.replace(/&/g, '&amp;')}</p>`,
    piece: TAIL,
  },
  {
    name: "HTML attribute with & and '",
    value: AMPAPOS,
    body: `<a title="${AMPAPOS.replace(/&/g, '&amp;')}">x</a>`,
    piece: TAIL,
  },
  {
    name: 'HTML-escaped (all five)',
    value: AMPQ,
    body: `<p>${AMPQ.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}</p>`,
    piece: TAIL,
  },
  {
    name: 'JSON-escaped',
    value: AMPQ,
    body: JSON.stringify({ t: AMPQ }),
    piece: TAIL,
  },
];

describe('sealed values in encoded forms (review of PR #105, F1)', () => {
  for (const c of encodedCases) {
    for (const tool of tools) {
      it(`${tool.tool}: ${c.name}`, async () => {
        const joined = (await readAll(c.value, c.body, tool, 60_000)).join('');
        expect({ joined, leaked: joined.includes(c.piece) }).toEqual({ joined, leaked: false });
      });
    }
  }
});

describe('one read of the sealed values per call (review of PR #105, F2)', () => {
  for (const tool of tools) {
    it(`${tool.tool}: the jar is read once, by the whole-text pass, and the final pass reuses it`, async () => {
      const harness = await createToolHarness();
      h = harness;
      const { id, view } = await sealedSession(harness, SECRET);
      tool.set(harness, view, `x ${SECRET} y`);
      const read = view.cookies.bind(view);
      let reads = 0;
      view.cookies = async (urls) => {
        reads += 1;
        return await read(urls);
      };
      const { value } = await executeTool(harness, tool.tool, { session_id: id });
      expect((value as Page)[tool.field]).toBe('x [sealed] y');
      expect(reads).toBe(1);
    });
  }
});
