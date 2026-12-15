/** @module domain/vault/fill-target.test — the fill-target gate (D-58, spec 13 T0e): the password goes only into exactly one password input, the username only into one text-like input; every refusal before the fetch makes zero backend calls */

import { beforeEach, describe, expect, it } from 'bun:test';
import {
  createVaultHarness,
  FakePage,
  FakeTracing,
  fakeElement,
  PASSWORD_INPUT,
  SECRET,
  TEXT_INPUT,
  USER,
  type VaultHarness,
} from './test-support.ts';
import type { VaultPage } from './types.ts';

const FILL = { entryName: 'linkedin', usernameSelector: '#u', passwordSelector: '#p' };
const BLOCKED = { status: 'blocked', redacted: true, reason: 'password_target_invalid' } as const;

let h: VaultHarness;
beforeEach(async () => {
  h = createVaultHarness();
  await h.bind('linkedin', {
    itemName: 'linkedin',
    itemId: 'i1',
    allowedOrigins: ['linkedin.com'],
    authorizedSessionSlugs: ['linkedin-agent'],
  });
});

function loginPage(): FakePage {
  return new FakePage('https://linkedin.com/login');
}

/** The password never reached the page, and nothing was fetched from the backend. */
function expectRefusedBeforeFetch(page: FakePage, field: string, problem: string): void {
  expect(h.backend.calls).toEqual([]);
  expect(page.fills).toEqual([]);
  expect(h.repos.audit.rows).toHaveLength(1);
  expect(h.repos.audit.rows[0]).toMatchObject({
    result: 'blocked',
    reason: 'password_target_invalid',
    originCheck: 'pass',
    details: { phase: 'pre_fetch', field, problem },
  });
}

describe('vault fill-target gate — password selector (refused before the fetch)', () => {
  const cases: readonly [string, readonly object[], string][] = [
    ['a text input (a search box)', [fakeElement({ type: 'search' })], 'not_password_input'],
    ['a plain text input', [TEXT_INPUT], 'not_password_input'],
    ['a textarea', [fakeElement({ localName: 'textarea' })], 'not_password_input'],
    [
      'a contenteditable',
      [fakeElement({ localName: 'div', contentEditable: true })],
      'not_password_input',
    ],
    ['two password inputs', [PASSWORD_INPUT, PASSWORD_INPUT], 'multiple_matches'],
    ['a disabled password input', [fakeElement({ type: 'password', disabled: true })], 'disabled'],
    ['a readonly password input', [fakeElement({ type: 'password', readOnly: true })], 'readonly'],
  ];
  for (const [name, elements, problem] of cases) {
    it(`refuses ${name}`, async () => {
      const page = loginPage();
      page.elements.set('#p', elements);
      expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(BLOCKED);
      expectRefusedBeforeFetch(page, 'password', problem);
    });
  }

  it('fails closed on a page that cannot be inspected (no $$)', async () => {
    const fills: string[] = [];
    const page: VaultPage = {
      url: () => 'https://linkedin.com/login',
      fill: (_selector, value) => {
        fills.push(value);
        return Promise.resolve();
      },
      click: () => Promise.resolve(),
      $eval: (_selector, fn) => Promise.resolve(fn({ form: null })),
    };
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(BLOCKED);
    expect(fills).toEqual([]);
    expect(h.backend.calls).toEqual([]);
    expect(h.repos.audit.rows[0]?.details).toMatchObject({ problem: 'unverifiable' });
  });

  it('fails closed when the inspection throws (bad selector, navigating page)', async () => {
    const page = loginPage();
    page.beforeInspect = () => {
      throw new Error('Unexpected token "<" while parsing selector');
    };
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(BLOCKED);
    expectRefusedBeforeFetch(page, 'password', 'unverifiable');
  });

  it('runs before the dashboard confirm: nobody is asked to approve a refused fill', async () => {
    await h.bind('linkedin', {
      itemName: 'linkedin',
      itemId: 'i1',
      allowedOrigins: ['linkedin.com'],
      authorizedSessionSlugs: ['linkedin-agent'],
      dashboardConfirm: true,
    });
    const page = loginPage();
    page.elements.set('#p', [TEXT_INPUT]);
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(BLOCKED);
    expect(h.confirm.listOpen('vault_confirm')).toEqual([]);
    expect(h.backend.calls).toEqual([]);
  });

  it('never inspects the page for a caller the earlier gates refuse (no selector oracle)', async () => {
    const page = loginPage();
    const r = await h.broker().fill(FILL, h.ctx(page, { slug: 'other-agent' }));
    expect(r.reason).toBe('not_authorized');
    expect(page.inspected).toEqual([]);
    const off = new FakePage('https://evil.com/login');
    expect((await h.broker().fill(FILL, h.ctx(off))).reason).toBe('origin_mismatch');
    expect(off.inspected).toEqual([]);
  });
});

/** Field states that never pass Playwright's `visible` wait. */
const NEVER_VISIBLE: readonly [string, readonly object[], string][] = [
  ['nothing', [], 'no_match'],
  ['a hidden password input', [fakeElement({ type: 'password', visible: false })], 'hidden'],
  [
    'a visibility:hidden password input',
    [fakeElement({ type: 'password', styleVisible: false })],
    'hidden',
  ],
];

describe('vault fill — waiting for the password field', () => {
  it('fills a login form the page inserts 1 s after load', async () => {
    const page = loginPage();
    page.elements.delete('#u');
    page.elements.delete('#p');
    setTimeout(() => {
      page.elements.set('#u', [TEXT_INPUT]);
      page.elements.set('#p', [PASSWORD_INPUT]);
    }, 1000);
    const started = performance.now();
    const r = await h.broker({ fieldEntryTimeoutMs: 5000 }).fill(FILL, h.ctx(page));
    expect(r).toEqual({ status: 'success', redacted: true });
    expect(performance.now() - started).toBeGreaterThanOrEqual(900);
    expect(page.waits).toEqual(['#p']);
    expect(page.fills).toEqual([
      ['#u', USER],
      ['#p', SECRET],
    ]);
  });

  for (const [name, elements] of NEVER_VISIBLE) {
    it(`answers auth_failed / fill_failed, as main did, for ${name}, with zero backend calls`, async () => {
      const page = loginPage();
      page.elements.set('#p', elements);
      const r = await h.broker().fill(FILL, h.ctx(page));
      expect(r).toEqual({ status: 'auth_failed', redacted: true, reason: 'fill_failed' });
      expect(h.backend.calls).toEqual([]);
      expect(page.fills).toEqual([]);
      expect(page.inspected).toEqual([]);
      expect(h.repos.audit.rows).toHaveLength(1);
      expect(h.repos.audit.rows[0]).toMatchObject({
        result: 'auth_failed',
        reason: 'fill_failed',
        originCheck: 'pass',
        details: { phase: 'pre_fetch', field: 'password' },
      });
      expect(String(h.repos.audit.rows[0]?.details?.['detail'])).toContain('Timeout');
    });
  }

  for (const [name, elements, problem] of NEVER_VISIBLE) {
    it(`a page that cannot wait leaves ${name} to the gate (blocked, ${problem})`, async () => {
      const page = loginPage();
      Object.defineProperty(page, 'waitForSelector', { value: undefined });
      page.elements.set('#p', elements);
      expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(BLOCKED);
      expectRefusedBeforeFetch(page, 'password', problem);
    });
  }

  it('the pre-fill re-checks never wait', async () => {
    const page = loginPage();
    expect((await h.broker().fill(FILL, h.ctx(page))).status).toBe('success');
    expect(page.waits).toEqual(['#p']);
  });
});

describe('vault fill-target gate — username selector', () => {
  const cases: readonly [string, readonly object[], string][] = [
    ['a password input', [PASSWORD_INPUT], 'not_text_input'],
    ['a hidden input', [fakeElement({ type: 'hidden' })], 'not_text_input'],
    ['a checkbox', [fakeElement({ type: 'checkbox' })], 'not_text_input'],
    ['a submit button', [fakeElement({ type: 'submit' })], 'not_text_input'],
    ['a textarea', [fakeElement({ localName: 'textarea' })], 'not_text_input'],
    [
      'a contenteditable',
      [fakeElement({ localName: 'div', contentEditable: true })],
      'not_text_input',
    ],
    ['two inputs', [TEXT_INPUT, TEXT_INPUT], 'multiple_matches'],
  ];
  for (const [name, elements, problem] of cases) {
    it(`refuses ${name}`, async () => {
      const page = loginPage();
      page.elements.set('#u', elements);
      expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(BLOCKED);
      expectRefusedBeforeFetch(page, 'username', problem);
    });
  }

  it('accepts every text-like input type', async () => {
    for (const type of ['text', 'email', 'tel', 'search', 'url', 'number']) {
      h = createVaultHarness();
      await h.bind('linkedin', {
        itemName: 'linkedin',
        itemId: 'i1',
        allowedOrigins: ['linkedin.com'],
        authorizedSessionSlugs: ['linkedin-agent'],
      });
      const page = loginPage();
      page.elements.set('#u', [fakeElement({ type })]);
      expect((await h.broker().fill(FILL, h.ctx(page))).status).toBe('success');
    }
  });

  it('a username selector that matches nothing is refused once a username is to be typed', async () => {
    const page = loginPage();
    page.elements.delete('#u');
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(BLOCKED);
    expect(page.fills).toEqual([]);
    expect(h.repos.audit.rows[0]?.details).toMatchObject({
      phase: 'pre_fill',
      field: 'username',
      problem: 'no_match',
    });
  });

  it('…and is ignored for an entry without a username (only the password is typed)', async () => {
    h.backend.setCredential('i1', { username: '', password: SECRET });
    const page = loginPage();
    page.elements.delete('#u');
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual({ status: 'success', redacted: true });
    expect(page.fills).toEqual([['#p', SECRET]]);
  });
});

describe('vault fill-target gate — re-checked immediately before each value', () => {
  it('catches a password input swapped for a text input between the check and the fill', async () => {
    const page = loginPage();
    page.beforeInspect = (selector, count) => {
      if (selector === '#p' && count === 2) page.elements.set('#p', [TEXT_INPUT]);
    };
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(BLOCKED);
    expect(page.fills.some(([, value]) => value === SECRET)).toBe(false);
    expect(page.fills.some(([, value]) => value === USER)).toBe(false);
    expect(h.repos.audit.rows).toHaveLength(1);
    expect(h.repos.audit.rows[0]?.details).toMatchObject({
      reason: 'password_target_invalid',
      phase: 'pre_fill',
      field: 'password',
      problem: 'not_password_input',
    });
  });

  it('catches a swap while the username is typed, and clears the username', async () => {
    const page = loginPage();
    page.beforeInspect = (selector, count) => {
      if (selector === '#p' && count === 3) page.elements.set('#p', [TEXT_INPUT]);
    };
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(BLOCKED);
    expect(page.fills).toEqual([
      ['#u', USER],
      ['#u', ''],
    ]);
    expect(h.repos.audit.rows[0]?.details).toMatchObject({ phase: 'pre_fill', field: 'password' });
  });

  it('still resumes the trace chunk after a pre-fill refusal', async () => {
    const page = loginPage();
    page.beforeInspect = (selector, count) => {
      if (selector === '#p' && count === 2) page.elements.set('#p', [TEXT_INPUT]);
    };
    const tracing = new FakeTracing();
    expect(await h.broker().fill(FILL, h.ctx(page, { tracing }))).toEqual(BLOCKED);
    expect(tracing.calls).toEqual(['pause', 'resume']);
  });
});

describe('vault fill-target gate — the fields must be on an allowed origin', () => {
  const MISMATCH = {
    status: 'origin_mismatch',
    redacted: true,
    reason: 'origin_mismatch',
  } as const;

  it('refuses a page that navigated to another origin after the origin gate, before anything is typed', async () => {
    const page = loginPage();
    // Right after the pre-fetch check: the next check (before the username) finds the page gone.
    page.afterInspect = (selector, count) => {
      if (selector === '#u' && count === 1) page.goto('https://evil.example/login?token=t');
    };
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(MISMATCH);
    expect(page.fills).toEqual([]);
    expect(h.repos.audit.rows).toHaveLength(1);
    // page_url is what gate 4 read; field_origin is where the page was when the fields were
    // checked (the origin only, never the path or query).
    expect(h.repos.audit.rows[0]).toMatchObject({
      result: 'origin_mismatch',
      originCheck: 'fail',
      pageUrl: 'https://linkedin.com/login',
      details: {
        phase: 'pre_fill',
        field: 'page',
        problem: 'off_origin',
        field_origin: 'https://evil.example',
      },
    });
  });

  it('refuses a navigation while the username is typed; the username reached only the allowed page', async () => {
    const page = loginPage();
    page.beforeInspect = (selector, count) => {
      if (selector === '#p' && count === 3) page.goto('https://evil.example/login');
    };
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(MISMATCH);
    // The username was typed before the navigation; its clear targets the pinned element, whose
    // document is gone, so nothing is typed into the new page.
    expect(page.fills).toEqual([['#u', USER]]);
    expect(page.liveHandles).toBe(0);
  });

  it('refuses a page on another origin even when the fields sit in a frame on an allowed origin', async () => {
    const page = loginPage();
    page.frameUrls.set('#p', 'https://linkedin.com/embedded-login');
    page.frameUrls.set('#u', 'https://linkedin.com/embedded-login');
    page.afterInspect = (selector, count) => {
      if (selector === '#u' && count === 1) page.goto('https://evil.example/framing');
    };
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(MISMATCH);
    expect(page.fills).toEqual([]);
    expect(h.repos.audit.rows[0]?.details).toMatchObject({
      phase: 'pre_fill',
      field: 'page',
      problem: 'off_origin',
      field_origin: 'https://evil.example',
    });
  });

  it('refuses a selector that reaches into a frame on another origin, before the fetch', async () => {
    const page = loginPage();
    const framed = 'iframe >> internal:control=enter-frame >> #p';
    page.elements.set(framed, [PASSWORD_INPUT]);
    page.frameUrls.set(framed, 'https://ads.example/frame');
    expect(await h.broker().fill({ ...FILL, passwordSelector: framed }, h.ctx(page))).toEqual(
      MISMATCH,
    );
    expect(h.backend.calls).toEqual([]);
    expect(page.fills).toEqual([]);
    expect(h.repos.audit.rows[0]).toMatchObject({
      result: 'origin_mismatch',
      pageUrl: 'https://linkedin.com/login',
      details: {
        phase: 'pre_fetch',
        field: 'password',
        problem: 'off_origin',
        field_origin: 'https://ads.example',
      },
    });
    expect(page.liveHandles).toBe(0);
  });

  it('refuses a username field in a frame on another origin', async () => {
    const page = loginPage();
    page.frameUrls.set('#u', 'https://ads.example:8443/frame');
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(MISMATCH);
    expect(h.backend.calls).toEqual([]);
    expect(h.repos.audit.rows[0]?.details).toMatchObject({
      field: 'username',
      field_origin: 'https://ads.example:8443',
    });
  });

  it('refuses a field in an about:blank frame, recording only the scheme', async () => {
    const page = loginPage();
    page.frameUrls.set('#p', 'about:blank');
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(MISMATCH);
    expect(h.repos.audit.rows[0]?.details).toMatchObject({
      field: 'password',
      field_origin: 'about:',
    });
  });

  it('fills a form in a frame on an allowed origin', async () => {
    const page = loginPage();
    page.frameUrls.set('#p', 'https://linkedin.com/embedded-login');
    page.frameUrls.set('#u', 'https://linkedin.com/embedded-login');
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual({ status: 'success', redacted: true });
  });
});

describe('vault fill — the value goes to the element the last check pinned', () => {
  const FILL_FAILED = { status: 'auth_failed', redacted: true, reason: 'fill_failed' } as const;

  it('a navigation right after the pre-password check passed types nothing into the new page', async () => {
    const page = loginPage();
    page.afterInspect = (selector, count) => {
      if (selector === '#p' && count === 3) page.goto('https://evil.example/login');
    };
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(FILL_FAILED);
    // The username went to the allowed page before the navigation; the password went nowhere.
    expect(page.fills).toEqual([['#u', USER]]);
    expect(h.repos.audit.rows).toHaveLength(1);
    expect(h.repos.audit.rows[0]).toMatchObject({
      result: 'auth_failed',
      reason: 'fill_failed',
      details: { detail: 'Error: Element is not attached to the DOM' },
    });
    expect(page.liveHandles).toBe(0);
  });

  it('a navigation right after the pre-username check passed types neither value', async () => {
    const page = loginPage();
    page.afterInspect = (selector, count) => {
      if (selector === '#u' && count === 2) page.goto('https://evil.example/login');
    };
    expect(await h.broker().fill(FILL, h.ctx(page))).toEqual(FILL_FAILED);
    expect(page.fills).toEqual([]);
    expect(page.liveHandles).toBe(0);
  });

  it('the humanize typer types through the pinned element too', async () => {
    const typed: [string, string][] = [];
    const page = loginPage();
    page.afterInspect = (selector, count) => {
      if (selector === '#p' && count === 3) page.goto('https://evil.example/login');
    };
    const broker = h.broker({
      typer: async (pinned, selector, value) => {
        typed.push([selector, value]);
        await pinned.fill(selector, value);
      },
    });
    expect(await broker.fill(FILL, h.ctx(page, { humanize: true }))).toEqual(FILL_FAILED);
    // Clear, then type, into the username; the password's clear already rejects.
    expect(page.fills).toEqual([
      ['#u', ''],
      ['#u', USER],
    ]);
    expect(typed).toEqual([['#u', USER]]);
  });

  it('releases every handle it pinned after a fill', async () => {
    const page = loginPage();
    expect((await h.broker().fill(FILL, h.ctx(page))).status).toBe('success');
    expect(page.liveHandles).toBe(0);
  });
});

describe('vault fill-target gate — an ordinary login form', () => {
  it('fills, after checking both fields before the fetch and again before each value', async () => {
    const page = loginPage();
    const r = await h.broker().fill({ ...FILL, submitSelector: '#go' }, h.ctx(page));
    expect(r).toEqual({ status: 'success', redacted: true });
    expect(page.fills).toEqual([
      ['#u', USER],
      ['#p', SECRET],
    ]);
    expect(page.clicks).toEqual(['#go']);
    // pre-fetch: password, username; pre-username: password, username; pre-password: password.
    expect(page.inspected).toEqual(['#p', '#u', '#p', '#u', '#p']);
    expect(h.backend.calls.filter((c) => c.startsWith('getEntry'))).toHaveLength(1);
    expect(h.repos.audit.rows[0]).toMatchObject({ result: 'success' });
  });
});
