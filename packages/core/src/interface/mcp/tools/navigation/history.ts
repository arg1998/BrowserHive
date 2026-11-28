/**
 * @module interface/mcp/tools/navigation/history — `go_back` / `go_forward` that settle on a page
 * restored from the back/forward cache (D59). Patchright 1.63 never reports `load` or
 * `domcontentloaded` for a restored page with an out-of-process frame, so `goBack({ waitUntil:
 * 'load' })` ran until its timeout although the page was back at once (measured: 8 s timeouts for
 * `load` and `domcontentloaded`, 13–18 ms for `commit`). The step therefore waits for the commit
 * only, then for the asked state: the driver's own event, or the document's `readyState` reaching
 * it (a restored document is `complete` already), whichever comes first, within the same timeout.
 */

import type { WaitUntil } from '@browserhive/contracts/tools';
import type { Page, Response } from '../../../../ports/page-types.ts';

/** The page calls a history step makes. */
export type HistoryPage = Pick<Page, 'evaluate' | 'waitForLoadState'>;

/** `page.goBack` or `page.goForward`. */
export type HistoryGo = (options: {
  readonly waitUntil: 'commit';
  readonly timeout: number;
}) => Promise<Response | null>;

/** How often the document's state is read while the driver's event has not come. */
const POLL_MS = 50;

/** A Playwright-shaped timeout (`TimeoutError`), which `navigation()` reports as `NAVIGATION_TIMEOUT`. */
function timeoutError(what: string, ms: number): Error {
  const error = new Error(`${what}: Timeout ${ms}ms exceeded.`);
  error.name = 'TimeoutError';
  return error;
}

/** Resolves after `ms`. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The document states that satisfy `waitUntil` (`readyState`). */
function readyStatesOf(waitUntil: 'load' | 'domcontentloaded'): readonly string[] {
  return waitUntil === 'load' ? ['complete'] : ['interactive', 'complete'];
}

/**
 * Runs one history step and waits for `waitUntil` without hanging on a back/forward-cache restore.
 *
 * @param what `goBack` or `goForward` (the timeout message).
 * @returns The driver's response (`null` for a restore, or when there is no entry to go to).
 */
export async function historyStep(
  page: HistoryPage,
  go: HistoryGo,
  waitUntil: WaitUntil,
  timeoutMs: number,
  what: 'goBack' | 'goForward',
  now: () => number = Date.now,
): Promise<Response | null> {
  const started = now();
  const response = await go({ waitUntil: 'commit', timeout: timeoutMs });
  if (waitUntil === 'commit') return response;
  const left = (): number => Math.max(0, timeoutMs - (now() - started));
  const ready = waitUntil === 'networkidle' ? 'load' : waitUntil;
  await settled(page, ready, left, timeoutMs, what);
  if (waitUntil === 'networkidle') {
    // A restored page makes no request, so the quiet period comes; a timeout is the driver's.
    await page.waitForLoadState('networkidle', { timeout: Math.max(1, left()) });
  }
  return response;
}

/** The driver's `ready` event or the document's state, whichever comes first, within `left()`. */
async function settled(
  page: HistoryPage,
  ready: 'load' | 'domcontentloaded',
  left: () => number,
  timeoutMs: number,
  what: string,
): Promise<void> {
  let done = false;
  const event = page
    .waitForLoadState(ready, { timeout: Math.max(1, left()) })
    .then(() => true)
    .catch(() => false);
  const states = readyStatesOf(ready);
  const polled = (async () => {
    while (!done) {
      const state = await Promise.race([
        page.evaluate('document.readyState').catch(() => null),
        pause(Math.max(1, Math.min(left(), 1_000))).then(() => null),
      ]);
      if (typeof state === 'string' && states.includes(state)) return true;
      if (left() <= 0) return false;
      await pause(Math.min(POLL_MS, left()));
    }
    return true;
  })();
  // Whichever says "reached" first wins; a timeout when neither did within the budget.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(1, left()));
  });
  const onlyReached = (p: Promise<boolean>): Promise<boolean> =>
    p.then((ok) => (ok ? true : new Promise<boolean>(() => undefined)));
  const reached = await Promise.race([onlyReached(event), onlyReached(polled), deadline]);
  clearTimeout(timer);
  done = true;
  if (!reached) throw timeoutError(what, timeoutMs);
}
