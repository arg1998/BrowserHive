/** @module interface/mcp/tools/vault — vault_list_available, vault_fill (delegating to VaultService; failures are returned statuses). */

import { TEMPLATE_VAULT_NOTE } from '@browserhive/contracts/tools';
import { safeCurrentUrl } from '../../../../app/sessions/metadata.ts';
import type { Session } from '../../../../domain/session/session.ts';
import type { VaultField, VaultPage } from '../../../../domain/vault/types.ts';
import type { ElementHandle, Page } from '../../../../ports/page-types.ts';
import { requireSession } from '../../context.ts';
import { defineTool, json, type ToolPack } from '../../definition.ts';
import { sessionOwnership, vaultEnabled } from '../../policies.ts';
import { pageOf } from '../shared.ts';

/**
 * Adapts a Playwright page to the broker's `VaultPage` (callbacks pass straight through). `$$`
 * hands the broker element handles: it checks and types into the same element (spec 02 §3.13).
 * There is deliberately no `keyboard`/`focus` here: page-level keystrokes follow focus into a
 * document that navigated after the check, so humanized vault typing falls back to the pinned fill.
 */
export function vaultPage(page: Page): VaultPage {
  return {
    url: () => page.url(),
    fill: (selector, value, options) => page.fill(selector, value, options),
    click: (selector, options) => page.click(selector, options),
    // A locator wait: no element handle is left behind for the page to hold.
    waitForSelector: (selector, options) =>
      page.locator(selector).first().waitFor({ state: 'visible', timeout: options.timeout }),
    waitForTimeout: (ms) => page.waitForTimeout(ms),
    $eval: (selector, fn) => page.$eval(selector, fn),
    $$: async (selector) => (await page.$$(selector)).map(vaultField),
  };
}

/** Narrows a Playwright element handle to the broker's {@link VaultField}. */
export function vaultField(handle: ElementHandle): VaultField {
  return {
    evaluate: (fn) => handle.evaluate(fn),
    ownerFrame: () => handle.ownerFrame(),
    fill: (value, options) => handle.fill(value, options),
    dispose: () => handle.dispose(),
  };
}

/**
 * The session's launch harness and declared name (D-48). Never the per-call identity: a client that
 * renames itself mid-session still meets the rules as the harness that launched the session.
 */
function launchHarness(session: Session): {
  harness: string | null;
  harnessDeclared: string | null;
} {
  const client = session.request.client;
  return { harness: client?.harness ?? null, harnessDeclared: client?.harnessDeclared ?? null };
}

/** `vault_list_available`: scoped to the session's real page; `url` is the honesty probe. */
export const vaultListAvailable = defineTool('vault_list_available', {
  requires: { vault: true },
  policies: [vaultEnabled, sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    // A template session never fills: no entry is offered (spec 13 §5.5).
    if (session.template !== null) {
      return json({
        entries: [],
        scope: 'page' as const,
        scoped_to: null,
        note: TEMPLATE_VAULT_NOTE,
      });
    }
    const result = await ctx.services.vault.listAvailable(
      { principal: ctx.principal.subject, slug: session.slug, ...launchHarness(session) },
      {
        currentUrl: safeCurrentUrl(session) ?? '',
        sessionId: session.id,
        toolEventId: ctx.eventId,
        ...(args.url !== undefined && { declaredUrl: args.url }),
      },
      ctx.signal,
    );
    return json({
      entries: result.entries.map((e) => ({
        entry_name: e.entryName,
        allowed_origins: [...e.allowedOrigins],
        redact_username: e.redactUsername,
        require_no_evaluate: e.requireNoEvaluate,
      })),
      scope: result.scope,
      scoped_to: result.scopedTo,
      ...(result.mismatch !== undefined && {
        mismatch: { declared: result.mismatch.declared, actual: result.mismatch.actual },
      }),
      ...(result.note !== undefined && { note: result.note }),
    });
  },
});

/** `vault_fill`: one-shot atomic credential injection; non-success is a returned status. */
export const vaultFill = defineTool('vault_fill', {
  requires: { vault: true },
  policies: [vaultEnabled, sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const result = await ctx.services.vault.fill(
      {
        entryName: args.entry_name,
        usernameSelector: args.username_selector,
        passwordSelector: args.password_selector,
        ...(args.submit_selector !== undefined && { submitSelector: args.submit_selector }),
        ...(args.after_submit_wait_ms !== undefined && {
          afterSubmitWaitMs: args.after_submit_wait_ms,
        }),
        ...(args.clear_after_fill !== undefined && { clearAfterFill: args.clear_after_fill }),
        ...(args.tab_id !== undefined && { tabId: args.tab_id }),
      },
      {
        session: {
          sessionId: session.id,
          slug: session.slug,
          disableEvaluate: session.request.disableEvaluate,
          vaultEnabled: session.request.vaultEnabled,
          humanize: session.request.humanize,
          ...launchHarness(session),
          template: session.template !== null,
        },
        page: vaultPage(page),
        tracing: session.view?.host.tracing ?? null,
        principal: ctx.principal.subject,
        toolEventId: ctx.eventId,
        signal: ctx.signal,
      },
    );
    return json({
      status: result.status,
      redacted: true as const,
      ...(result.reason !== undefined && { reason: result.reason }),
    });
  },
});

/** The vault pack. */
export const vaultPack: ToolPack = {
  id: 'vault',
  tools: [vaultListAvailable, vaultFill],
};
