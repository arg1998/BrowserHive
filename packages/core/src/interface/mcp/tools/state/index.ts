/** @module interface/mcp/tools/state — get_cookies, set_cookies, set_viewport, set_extra_http_headers. */

import type { Session } from '../../../../domain/session/session.ts';
import { AppError, isAppError } from '../../../../kernel/errors/app-error.ts';
import type { CookieInput, SessionView } from '../../../../ports/browser-driver.ts';
import { requireSession } from '../../context.ts';
import { defineTool, json, type ToolPack } from '../../definition.ts';
import { sessionOwnership } from '../../policies.ts';
import { assertUnsealed, sealedCookies } from '../sealing.ts';
import { drive, firstLine, pageOf } from '../shared.ts';
import { clampToAssertedDisplay, splitIdentityHeaders } from './headers.ts';

/** The session's view; cookies and headers go through it, never the host's context (spec 13 §3.13). */
function viewOf(session: Session): SessionView {
  const view = session.view;
  if (view === null) {
    throw new AppError(
      'SESSION_NOT_LIVE',
      { session_id: session.id },
      { publicMessage: `Session '${session.id}' is not live.` },
    );
  }
  return view;
}

/**
 * `get_cookies`: full values go to the agent; the observation records shape only (D-20).
 * `include_values: false` empties every `value` and changes nothing else. It can only withhold
 * values, never grant them: a sealed template session gets its sites' cookies without values and
 * `sealed: true` (spec 13 §5.4) before `include_values` is looked at, so `include_values: true`
 * changes nothing there.
 */
export const getCookies = defineTool('get_cookies', {
  policies: [sessionOwnership],
  telemetry: { captureResult: 'size' },
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const view = viewOf(session);
    const urls = args.urls;
    const cookies = await drive(ctx, { sessionId: session.id }, () => view.cookies(urls));
    const sealed = sealedCookies(session, cookies);
    if (sealed !== null) return json({ cookies: sealed, sealed: true as const });
    const keep = args.include_values;
    return json({ cookies: cookies.map((c) => (keep ? { ...c } : { ...c, value: '' })) });
  },
});

/**
 * `set_cookies`: Playwright's cookie validation surfaces as `INVALID_ARGUMENTS` (was raw). Refused in
 * a sealed template session (`SESSION_SEALED`, spec 13 §5.4).
 */
export const setCookies = defineTool('set_cookies', {
  policies: [sessionOwnership],
  telemetry: { captureArgs: 'shape' },
  async handler(ctx, args) {
    const session = requireSession(ctx);
    assertUnsealed(session, 'set_cookies');
    const view = viewOf(session);
    try {
      // The loose cookie schema forwards Playwright's full cookie surface; Playwright validates it.
      await view.addCookies(args.cookies as unknown as readonly CookieInput[]);
    } catch (err) {
      if (isAppError(err)) throw err;
      const classified = ctx.services.pageActions.classifyError(err, { sessionId: session.id });
      if (classified !== null && classified.code === 'BROWSER_CRASHED') throw classified;
      const message = firstLine(err).replace(/^browserContext\.addCookies:\s*/, '');
      throw new AppError(
        'INVALID_ARGUMENTS',
        { issues: [{ path: 'cookies', message }] },
        { publicMessage: `cookies: ${message}`, cause: err },
      );
    }
    return json({ added: args.cookies.length });
  },
});

/** `set_viewport`: clamped to the asserted display (and, on a headed template, the window resized); invalidates the humanize cursor mirror. */
export const setViewport = defineTool('set_viewport', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const { width, height, clamped } = clampToAssertedDisplay(
      session.identity,
      args.width,
      args.height,
    );
    await drive(ctx, { sessionId: session.id }, () => page.setViewportSize({ width, height }));
    // A headed template's window follows, or the page is letterboxed in it (spec 13 §3.3).
    await session.view?.fitWindow?.(page, width, height);
    ctx.services.pageActions.invalidateCursor(session.id, page);
    return json({
      session_id: session.id,
      width,
      height,
      ...(clamped && { clamped: true as const }),
    });
  },
});

/**
 * `set_extra_http_headers`: replaces previous extras. Gated on `stealth` (the CDP override applies to
 * every stealth session; `fingerprint` is strictly narrower).
 */
export const setExtraHttpHeaders = defineTool('set_extra_http_headers', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const view = viewOf(session);
    const identityOn = session.request.stealth || session.request.fingerprint;
    const { accepted, rejected } = splitIdentityHeaders(args.headers, identityOn);
    await drive(ctx, { sessionId: session.id }, () => view.setExtraHTTPHeaders(accepted));
    return json({ session_id: session.id, applied: Object.keys(accepted).length, rejected });
  },
});

/** The state pack. */
export const statePack: ToolPack = {
  id: 'state',
  tools: [getCookies, setCookies, setViewport, setExtraHttpHeaders],
};
