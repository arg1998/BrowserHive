/** @module interface/mcp/tools/navigation/history.test — `go_back`/`go_forward` commit first, then wait for the asked state from the driver's event or the document's `readyState`, so a back/forward-cache restore (no `load` event from Patchright 1.63) settles at once and an ordinary load is still waited for (D59). */

import { describe, expect, it } from 'bun:test';
import { type HistoryGo, type HistoryPage, historyStep } from './history.ts';

const never = new Promise<never>(() => undefined);

interface FakeOptions {
  /** What `waitForLoadState(state)` does; absent: never settles (a restore). */
  readonly events?: Partial<Record<string, () => Promise<void>>>;
  /** `document.readyState` per read (the last one repeats); a function may throw. */
  readonly states: readonly (string | (() => string))[];
}

function fakePage(options: FakeOptions): HistoryPage & { readonly waited: string[] } {
  const waited: string[] = [];
  let read = 0;
  return {
    waited,
    waitForLoadState: (async (state?: string) => {
      waited.push(String(state));
      const event = options.events?.[String(state)];
      return event === undefined ? never : event();
    }) as HistoryPage['waitForLoadState'],
    evaluate: (async () => {
      const next = options.states[Math.min(read, options.states.length - 1)];
      read += 1;
      return typeof next === 'function' ? next() : next;
    }) as unknown as HistoryPage['evaluate'],
  };
}

function goRecorder(): { readonly go: HistoryGo; readonly calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    go: async (options) => {
      calls.push(options);
      return null;
    },
  };
}

describe('historyStep (D59)', () => {
  it('commits only: the driver never waits for load', async () => {
    const page = fakePage({ states: ['loading'] });
    const { go, calls } = goRecorder();
    await historyStep(page, go, 'commit', 5_000, 'goBack');
    expect(calls).toEqual([{ waitUntil: 'commit', timeout: 5_000 }]);
    expect(page.waited).toEqual([]);
  });

  it('a restored page (no load event, document complete) settles at once', async () => {
    const page = fakePage({ states: ['complete'] });
    const { go, calls } = goRecorder();
    const started = Date.now();
    await historyStep(page, go, 'load', 10_000, 'goBack');
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(calls).toEqual([{ waitUntil: 'commit', timeout: 10_000 }]);
    expect(page.waited).toEqual(['load']);
  });

  it('an ordinary load is still waited for: a loading document is not done', async () => {
    let fire: () => void = () => undefined;
    const fired = new Promise<void>((resolve) => {
      fire = resolve;
    });
    const page = fakePage({ events: { load: () => fired }, states: ['loading'] });
    let done = false;
    const step = historyStep(page, goRecorder().go, 'load', 5_000, 'goForward').then(() => {
      done = true;
    });
    await Bun.sleep(200);
    expect(done).toBe(false);
    fire();
    await step;
    expect(done).toBe(true);
  });

  it('the document reaching the state ends the wait as well, after unreadable moments', async () => {
    const page = fakePage({
      states: [
        () => {
          throw new Error('Execution context was destroyed');
        },
        'loading',
        'interactive',
      ],
    });
    await historyStep(page, goRecorder().go, 'domcontentloaded', 5_000, 'goBack');
    const strict = fakePage({ states: ['interactive', 'interactive', 'complete'] });
    await historyStep(strict, goRecorder().go, 'load', 5_000, 'goBack');
  });

  it('times out as the driver would (a TimeoutError naming the step)', async () => {
    const page = fakePage({ states: ['loading'] });
    const started = Date.now();
    const error = await historyStep(page, goRecorder().go, 'load', 300, 'goBack').then(
      () => null,
      (err: unknown) => err as Error,
    );
    expect(error?.name).toBe('TimeoutError');
    expect(error?.message).toBe('goBack: Timeout 300ms exceeded.');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('timeout 0 means no limit (the tool convention): a load that takes a while is waited for', async () => {
    let fire: () => void = () => undefined;
    const fired = new Promise<void>((resolve) => {
      fire = resolve;
    });
    const timeouts: unknown[] = [];
    const page = fakePage({ events: { load: () => fired }, states: ['loading'] });
    const waitForLoadState = page.waitForLoadState;
    const recording: HistoryPage = {
      evaluate: page.evaluate,
      waitForLoadState: ((state?: string, options?: { timeout?: number }) => {
        timeouts.push(options?.timeout);
        return waitForLoadState(state as 'load', options);
      }) as HistoryPage['waitForLoadState'],
    };
    const { go, calls } = goRecorder();
    let outcome: string | undefined;
    const step = historyStep(recording, go, 'load', 0, 'goBack').then(
      () => {
        outcome = 'done';
      },
      (err: unknown) => {
        outcome = `failed: ${(err as Error).message}`;
      },
    );
    await Bun.sleep(300);
    expect(outcome).toBeUndefined();
    fire();
    await step;
    expect(outcome).toBe('done');
    expect(calls).toEqual([{ waitUntil: 'commit', timeout: 0 }]);
    // The driver's own wait has no limit either (Playwright's `0`).
    expect(timeouts).toEqual([0]);
  });

  it('timeout 0: a driver wait that fails (the tab closed) ends the step with its error', async () => {
    const page = fakePage({
      events: {
        load: async () => {
          throw new Error('waitForLoadState: Target page, context or browser has been closed');
        },
      },
      states: ['loading'],
    });
    const error = await historyStep(page, goRecorder().go, 'load', 0, 'goBack').then(
      () => null,
      (err: unknown) => err as Error,
    );
    expect(error?.message).toContain('has been closed');
  });

  it('timeout 0 with networkidle passes no limit to the quiet-period wait', async () => {
    const timeouts: unknown[] = [];
    const page: HistoryPage = {
      evaluate: (async () => 'complete') as unknown as HistoryPage['evaluate'],
      waitForLoadState: (async (_state?: string, options?: { timeout?: number }) => {
        timeouts.push(options?.timeout);
      }) as HistoryPage['waitForLoadState'],
    };
    await historyStep(page, goRecorder().go, 'networkidle', 0, 'goForward');
    expect(timeouts).toEqual([0, 0]);
  });

  it('networkidle: the document first, then the quiet period from the driver', async () => {
    const page = fakePage({
      events: { networkidle: async () => undefined },
      states: ['complete'],
    });
    await historyStep(page, goRecorder().go, 'networkidle', 5_000, 'goBack');
    expect(page.waited).toEqual(['load', 'networkidle']);
  });
});
