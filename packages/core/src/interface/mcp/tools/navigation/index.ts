/** @module interface/mcp/tools/navigation — navigate, go_back, go_forward, reload, wait_for_url. */

import { AppError } from '../../../../kernel/errors/app-error.ts';
import { requireSession } from '../../context.ts';
import { defineTool, json, type ToolPack } from '../../definition.ts';
import { agentUrlHref, sessionOwnership, urlBlocklist, urlScheme } from '../../policies.ts';
import { gotoCapturingDownload } from '../files/capture.ts';
import { drive, navigation, pageOf, recordNavigation, safeUrl } from '../shared.ts';
import { historyStep } from './history.ts';

/**
 * `navigate`: scheme and blocklist checks before the browser is touched; HTTP 4xx/5xx is a soft failure (`HTTP_<n>`).
 * A URL that answers with a download saves the file into the managed downloads dir instead: the tab
 * keeps its page, so the result carries the unchanged URL, `status: null` and `download`.
 */
export const navigate = defineTool('navigate', {
  policies: [sessionOwnership, urlScheme('url'), urlBlocklist('url')],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const target = {
      url: agentUrlHref(args.url),
      timeoutMs: args.timeout,
      tabId: args.tab_id,
      waitUntil: args.wait_until,
    };
    const outcome = await gotoCapturingDownload(ctx, session, page, target);
    if (outcome.kind === 'download') {
      return json({
        session_id: session.id,
        url: safeUrl(page),
        status: null,
        download: outcome.download,
      });
    }
    const visit = await recordNavigation(ctx, session, page);
    return json(
      { session_id: session.id, url: safeUrl(page), status: outcome.response?.status() ?? null },
      { pageVisit: visit },
    );
  },
});

/** `go_back`: commits first, then waits for `wait_until` without hanging on a back/forward-cache restore (D59). */
export const goBack = defineTool('go_back', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const target = { url: safeUrl(page), timeoutMs: args.timeout, tabId: args.tab_id };
    await navigation(ctx, session, target, () =>
      historyStep(page, (o) => page.goBack(o), args.wait_until, args.timeout, 'goBack'),
    );
    const visit = await recordNavigation(ctx, session, page);
    return json({ session_id: session.id, url: safeUrl(page) }, { pageVisit: visit });
  },
});

/** `go_forward`: as `go_back` (D59). */
export const goForward = defineTool('go_forward', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const target = { url: safeUrl(page), timeoutMs: args.timeout, tabId: args.tab_id };
    await navigation(ctx, session, target, () =>
      historyStep(page, (o) => page.goForward(o), args.wait_until, args.timeout, 'goForward'),
    );
    const visit = await recordNavigation(ctx, session, page);
    return json({ session_id: session.id, url: safeUrl(page) }, { pageVisit: visit });
  },
});

/** `reload`. */
export const reload = defineTool('reload', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const target = { url: safeUrl(page), timeoutMs: args.timeout, tabId: args.tab_id };
    await navigation(ctx, session, target, () =>
      page.reload({ waitUntil: args.wait_until, timeout: args.timeout }),
    );
    const visit = await recordNavigation(ctx, session, page);
    return json({ session_id: session.id, url: safeUrl(page) }, { pageVisit: visit });
  },
});

/**
 * The `{ pattern, flags? }` form of `wait_for_url` as a `RegExp`. A pattern or flags `RegExp` refuses
 * is the caller's input, so it answers `INVALID_ARGUMENTS` on that field, not `INTERNAL_ERROR`.
 */
function urlRegExp(url: { readonly pattern: string; readonly flags?: string | undefined }): RegExp {
  const invalid = (path: 'url.pattern' | 'url.flags', err: unknown): AppError => {
    const message = err instanceof Error ? err.message : 'invalid regular expression';
    return new AppError(
      'INVALID_ARGUMENTS',
      { issues: [{ path, message }] },
      { publicMessage: `${path}: ${message}`, cause: err },
    );
  };
  if (url.flags !== undefined) {
    try {
      new RegExp('', url.flags);
    } catch (err) {
      throw invalid('url.flags', err);
    }
  }
  try {
    return new RegExp(url.pattern, url.flags);
  } catch (err) {
    throw invalid('url.pattern', err);
  }
}

/** `wait_for_url`: string (exact/glob) or `{ pattern, flags? }` compiled to a RegExp; no count bump. */
export const waitForUrl = defineTool('wait_for_url', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const matcher = typeof args.url === 'string' ? args.url : urlRegExp(args.url);
    const what = `url to match ${typeof args.url === 'string' ? args.url : `/${args.url.pattern}/`}`;
    await drive(ctx, { what, timeoutMs: args.timeout, sessionId: session.id }, () =>
      page.waitForURL(matcher, { timeout: args.timeout }),
    );
    return json({ session_id: session.id, url: safeUrl(page) });
  },
});

/** The navigation pack. */
export const navigationPack: ToolPack = {
  id: 'navigation',
  tools: [navigate, goBack, goForward, reload, waitForUrl],
};
