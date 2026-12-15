/** @module interface/mcp/tools/interaction/pointer — click, type_text, fill, press_key, hover. */

import { TEMPLATE_MIDDLE_CLICK_TEXT } from '@browserhive/contracts/tools';
import {
  CLIPBOARD_CHORD_MESSAGE,
  isClipboardChord,
} from '../../../../domain/templates/clipboard-chords.ts';
import { AppError } from '../../../../kernel/errors/app-error.ts';
import { requireSession } from '../../context.ts';
import { defineTool, json } from '../../definition.ts';
import { sessionOwnership } from '../../policies.ts';
import { drive, pageOf } from '../shared.ts';
import { act, humanized } from './act.ts';

/** Headroom added to the typing estimate when a humanized type raises the timeout. */
export const TYPING_HEADROOM_MS = 5_000;

/** `click` (humanized path when the session has `humanize`). */
export const click = defineTool('click', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    // On Linux a middle click pastes the primary selection: on a headed template, the operator's.
    if (session.template !== null && args.button === 'middle') {
      throw new AppError(
        'INVALID_ARGUMENTS',
        { issues: [{ path: 'button', message: TEMPLATE_MIDDLE_CLICK_TEXT }] },
        { publicMessage: `button: ${TEMPLATE_MIDDLE_CLICK_TEXT}` },
      );
    }
    const page = pageOf(ctx, session, args.tab_id);
    const native = async (): Promise<void> =>
      page.click(args.selector, {
        button: args.button,
        clickCount: args.click_count,
        ...(args.modifiers !== undefined && { modifiers: args.modifiers }),
        ...(args.position !== undefined && { position: args.position }),
        timeout: args.timeout,
      });
    await act(ctx, session, args.selector, args.timeout, () =>
      humanized(ctx, session, page)
        ? ctx.services.pageActions.humanClick(session.id, {
            page,
            timeout: args.timeout,
            selector: args.selector,
            button: args.button,
            clickCount: args.click_count,
            ...(args.modifiers !== undefined && { modifiers: args.modifiers }),
            ...(args.position !== undefined && { position: args.position }),
            native,
          })
        : native(),
    );
    return json({ session_id: session.id, selector: args.selector, ok: true as const });
  },
});

/** `type_text`: humanized typing raises the timeout to fit the estimate and reports progress. */
export const typeText = defineTool('type_text', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const native = async (): Promise<void> =>
      page.type(args.selector, args.text, { delay: args.delay, timeout: args.timeout });
    const actions = ctx.services.pageActions;
    if (!humanized(ctx, session, page)) {
      await act(ctx, session, args.selector, args.timeout, native);
    } else {
      // Human cadence can outlast the caller's timeout on a long string; a self-inflicted overrun
      // would surface as ELEMENT_NOT_ACTIONABLE, blaming the page. `0` means "no timeout".
      const estimated = actions.estimateTypingMs(args.text);
      const budget =
        args.timeout === 0 ? 0 : Math.max(args.timeout, estimated + TYPING_HEADROOM_MS);
      await act(ctx, session, args.selector, budget, () =>
        actions.humanType(session.id, {
          page,
          timeout: budget,
          selector: args.selector,
          text: args.text,
          focus: () =>
            actions.humanClick(session.id, {
              page,
              timeout: args.timeout,
              selector: args.selector,
              native: async () => page.click(args.selector, { timeout: args.timeout }),
            }),
          native,
          onProgress: (typed, total) => {
            void ctx.reportProgress({ progress: typed, total }).catch(() => undefined);
          },
        }),
      );
    }
    return json({ session_id: session.id, selector: args.selector, ok: true as const });
  },
});

/**
 * `fill`: native, or when humanized, typed into a text-like field (a humanized click, select-all,
 * then human cadence; other field types stay native). Typing raises the timeout to fit the estimate,
 * as `type_text` does.
 */
export const fill = defineTool('fill', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const native = async (): Promise<void> =>
      page.fill(args.selector, args.value, { timeout: args.timeout });
    if (!humanized(ctx, session, page)) {
      await act(ctx, session, args.selector, args.timeout, native);
    } else {
      const actions = ctx.services.pageActions;
      const estimated = actions.estimateTypingMs(args.value);
      const budget =
        args.timeout === 0 ? 0 : Math.max(args.timeout, estimated + TYPING_HEADROOM_MS);
      await act(ctx, session, args.selector, budget, () =>
        actions.humanFill(session.id, {
          page,
          timeout: budget,
          selector: args.selector,
          value: args.value,
          native,
          onProgress: (typed, total) => {
            void ctx.reportProgress({ progress: typed, total }).catch(() => undefined);
          },
        }),
      );
    }
    return json({ session_id: session.id, selector: args.selector, ok: true as const });
  },
});

/**
 * `press_key`: with a selector it focuses first; without, `keyboard.press` (no timeout, not
 * wrapped). Humanized, the key is held down for a human hold time (spec 02 §7 `KEY_HOLD_MS`).
 */
export const pressKey = defineTool('press_key', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    // A template's browser may be on the operator's desktop: no paste of their clipboard (§3.3).
    if (session.template !== null && isClipboardChord(args.key)) {
      throw new AppError(
        'INVALID_ARGUMENTS',
        { issues: [{ path: 'key', message: CLIPBOARD_CHORD_MESSAGE }] },
        { publicMessage: `key: ${CLIPBOARD_CHORD_MESSAGE}` },
      );
    }
    const page = pageOf(ctx, session, args.tab_id);
    const selector = args.selector;
    const hold = humanized(ctx, session, page)
      ? { delay: ctx.services.pageActions.keyHoldMs(session.id) }
      : {};
    if (selector !== undefined) {
      await act(ctx, session, selector, args.timeout, () =>
        page.press(selector, args.key, { timeout: args.timeout, ...hold }),
      );
    } else {
      // No timeout to give (spec 02 §3.5); the classifier still maps an unknown key name.
      await drive(ctx, { sessionId: session.id }, () => page.keyboard.press(args.key, hold));
    }
    return json({ session_id: session.id, key: args.key, ok: true as const });
  },
});

/** `hover` (humanized path when the session has `humanize`). */
export const hover = defineTool('hover', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const native = async (): Promise<void> => page.hover(args.selector, { timeout: args.timeout });
    await act(ctx, session, args.selector, args.timeout, () =>
      humanized(ctx, session, page)
        ? ctx.services.pageActions.humanHover(session.id, {
            page,
            timeout: args.timeout,
            selector: args.selector,
            native,
          })
        : native(),
    );
    return json({ session_id: session.id, selector: args.selector, ok: true as const });
  },
});
