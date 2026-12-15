/** @module interface/mcp/tools/interaction — select_option, scroll, drag_and_drop, and the interaction pack. */

import { z } from 'zod';
import { AppError, isAppError } from '../../../../kernel/errors/app-error.ts';
import { requireSession } from '../../context.ts';
import { defineTool, json, type ToolPack } from '../../definition.ts';
import { sessionOwnership } from '../../policies.ts';
import { pageOf } from '../shared.ts';
import { act, humanized, isolatedEvaluate } from './act.ts';
import { click, fill, hover, pressKey, typeText } from './pointer.ts';
import { type ScrollScriptArgs, scrollExpression } from './scroll.ts';

/** Fraction of `scroll`'s timeout the wheel may take when humanized; the rest moves natively. */
export const HUMAN_SCROLL_BUDGET = 0.6;

/** What the in-page scroll script reports (validated: it runs in the page). */
const ScrollReport = z.object({
  x: z.number(),
  y: z.number(),
  target: z.enum(['window', 'element']),
  element: z.string().optional(),
  point: z.object({ x: z.number(), y: z.number() }).optional(),
});

/**
 * `select_option`: native; humanized, the pointer travels onto the select first (wheel into view,
 * a path, no press: a press would open the native popup and, headed, raise the window).
 */
export const selectOption = defineTool('select_option', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const selected = await act(ctx, session, args.selector, args.timeout, async () => {
      if (humanized(ctx, session, page)) {
        await ctx.services.pageActions.approach(session.id, {
          page,
          timeout: args.timeout,
          selector: args.selector,
        });
      }
      return page.selectOption(args.selector, args.values, { timeout: args.timeout });
    });
    return json({ session_id: session.id, selector: args.selector, selected });
  },
});

/**
 * `scroll`: `by` a delta (humanized wheel notches when on — `window.scrollBy` dispatches no `wheel`
 * event), `to` an absolute position, or a `selector` into view. `by` and `to` move the document, or
 * when the document does not scroll, the page's main scroll container (workload test B4,
 * `scroll.ts`). Returns the resulting offset of what scrolled, and what that was.
 */
export const scroll = defineTool('scroll', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const actions = ctx.services.pageActions;
    const isolated = isolatedEvaluate(session);
    const script = (mode: ScrollScriptArgs['mode'], over?: Partial<ScrollScriptArgs>) =>
      scrollExpression({
        mode,
        dx: args.dx,
        dy: args.dy,
        x: args.x ?? 0,
        y: args.y ?? 0,
        behavior: args.behavior,
        ...over,
      });
    const report = async (mode: ScrollScriptArgs['mode'], over?: Partial<ScrollScriptArgs>) => {
      const parsed = ScrollReport.safeParse(
        await actions.evaluate(page, isolated, script(mode, over)),
      );
      return parsed.success ? parsed.data : null;
    };
    let done: z.infer<typeof ScrollReport> | null = null;
    const human = humanized(ctx, session, page);
    // `superRefine` guarantees the mode-specific fields; the guards narrow the optionals.
    if (args.mode === 'selector' && args.selector !== undefined) {
      const selector = args.selector;
      const native = () => page.locator(selector).scrollIntoViewIfNeeded({ timeout: args.timeout });
      await act(ctx, session, selector, args.timeout, () =>
        human
          ? actions.humanScrollIntoView(session.id, {
              page,
              timeout: args.timeout,
              selector,
              native,
            })
          : native(),
      );
    } else if (human) {
      // The wheel scrolls what is under the pointer: point it at the container when it is one,
      // else at a spot of the document no inner scroller covers. `behavior` does not apply.
      const before = await report('read');
      const dx = args.mode === 'to' ? (args.x ?? before?.x ?? 0) - (before?.x ?? 0) : args.dx;
      const dy = args.mode === 'to' ? (args.y ?? before?.y ?? 0) - (before?.y ?? 0) : args.dy;
      const at =
        before?.point ??
        (before?.target === 'window' ? await actions.documentWheelPoint(session.id, page) : null);
      const left = await actions.humanScroll(session.id, {
        page,
        deltaX: dx,
        deltaY: dy,
        ...(at !== null && { at }),
        ...(args.timeout !== 0 && { budgetMs: args.timeout * HUMAN_SCROLL_BUDGET }),
      });
      // Past 60 notches or the budget, the rest moves natively (like a scrollbar drag or End).
      if (left.x !== 0 || left.y !== 0) {
        done = await report('by', { dx: left.x, dy: left.y, behavior: 'auto' });
      } else {
        // A wheel's acknowledgement can come before the frame that applies its scroll: the page
        // reports where it landed.
        done = await report('read', { settle: true });
      }
    } else if (args.mode === 'to') {
      done = await report('to');
    } else {
      done = await report('by');
    }
    const after = done ?? (await report('read'));
    if (after === null) return json({ session_id: session.id, x: 0, y: 0 });
    return json({
      session_id: session.id,
      x: after.x,
      y: after.y,
      target: after.target,
      ...(after.element !== undefined && { element: after.element }),
    });
  },
});

/**
 * Names the `drag_and_drop` argument whose selector did not parse: the classifier reports
 * `selector`, and the driver's message quotes the selector it refused. Other errors pass unchanged.
 */
function unparsedSelectorField(err: unknown, source: string, target: string): unknown {
  if (!isAppError(err, 'INVALID_ARGUMENTS')) return err;
  const issue = err.details.issues[0];
  if (issue === undefined || issue.path !== 'selector') return err;
  const quotes = (selector: string): boolean =>
    issue.message.includes(`selector ${JSON.stringify(selector)}`) ||
    issue.message.endsWith(`selector ${selector}`);
  const path = quotes(target) && !quotes(source) ? 'target_selector' : 'source_selector';
  return new AppError(
    'INVALID_ARGUMENTS',
    { issues: [{ path, message: issue.message }] },
    { publicMessage: `${path}: ${issue.message}`, cause: err },
  );
}

/**
 * `drag_and_drop`: native; humanized, the pointer travels onto the source first and the native drag
 * starts from that point and moves in 8–20 steps (so HTML5 drag events still fire). Errors report
 * `source → target`.
 */
export const dragAndDrop = defineTool('drag_and_drop', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const label = `${args.source_selector} → ${args.target_selector}`;
    try {
      await act(ctx, session, label, args.timeout, async () => {
        const actions = ctx.services.pageActions;
        const from = humanized(ctx, session, page)
          ? await actions.approach(session.id, {
              page,
              timeout: args.timeout,
              selector: args.source_selector,
            })
          : null;
        await page.dragAndDrop(args.source_selector, args.target_selector, {
          timeout: args.timeout,
          ...(from !== null && {
            sourcePosition: { x: from.x, y: from.y },
            steps: from.steps,
          }),
        });
      });
    } catch (err) {
      throw unparsedSelectorField(err, args.source_selector, args.target_selector);
    }
    return json({ session_id: session.id, ok: true as const });
  },
});

/** The interaction pack (registration order pinned). */
export const interactionPack: ToolPack = {
  id: 'interaction',
  tools: [click, typeText, fill, pressKey, hover, selectOption, scroll, dragAndDrop],
};
