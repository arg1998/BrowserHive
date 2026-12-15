/** @module interface/mcp/idle-hook.test — idle reading around tool calls (D-89): page tools hold it, transparent tools do not; the hold sits inside the site strategies and outside the window keeper; `close_session` does not re-arm; a failing handler still releases; eligibility follows live state, humanize and the active page. */

import { afterEach, describe, expect, it } from 'bun:test';
import { createToolHarness, type ToolHarness } from '../../../test/helpers/fake-transport.ts';
import { executeTool } from '../../../test/helpers/tool-run.ts';
import { createPlaywrightPageActions } from '../../infra/browsers/page-actions.ts';
import type { IdleArm, PageActions } from '../../ports/page-actions.ts';
import { IDLE_TRANSPARENT_TOOLS, idleArmFor } from './idle-hook.ts';
import type { SiteActionsLike } from './services.ts';

let h: ToolHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

function recordingIdle(log: string[]): { actions: PageActions; arms: (IdleArm | null)[] } {
  const real = createPlaywrightPageActions();
  const arms: (IdleArm | null)[] = [];
  return {
    arms,
    actions: {
      ...real,
      idleHold: async (id, hostKey) => {
        log.push(`hold:${id === hostKey ? 'own' : hostKey}`);
      },
      idleRelease: (_id, _hostKey, next) => {
        log.push(`release:${next === null ? 'off' : next.lastTool}`);
        arms.push(next);
      },
    },
  };
}

describe('withIdle in the dispatcher', () => {
  it('pins the transparent tools (no page touched)', () => {
    expect([...IDLE_TRANSPARENT_TOOLS].sort()).toEqual([
      'get_attention_result',
      'get_cookies',
      'list_saved_auths',
      'list_tabs',
      'session_info',
      'vault_list_available',
    ]);
  });

  it('holds around page tools, not around transparent or session-less ones', async () => {
    const log: string[] = [];
    const { actions } = recordingIdle(log);
    h = await createToolHarness({ pageActions: actions });
    const id = await h.launch();
    log.length = 0;
    await executeTool(h, 'click', { session_id: id, selector: '#go' });
    await executeTool(h, 'session_info', { session_id: id });
    await executeTool(h, 'server_status', {});
    await executeTool(h, 'screenshot', { session_id: id });
    expect(log).toEqual(['hold:own', 'release:click', 'hold:own', 'release:screenshot']);
  });

  it('holds inside the site strategies and outside the window keeper', async () => {
    const log: string[] = [];
    const { actions } = recordingIdle(log);
    const site: SiteActionsLike = {
      async around(_call, run) {
        log.push('strategy:before');
        const out = await run();
        log.push('strategy:after');
        return out;
      },
      beforeGoto: async () => 0,
      forcesHumanize: () => false,
    };
    h = await createToolHarness({ pageActions: actions, siteActions: () => site });
    const id = await h.launch();
    const view = h.services.sessions.peek(id)?.view;
    if (view == null) throw new Error('no view');
    Object.assign(view, {
      aroundAction: async <T>(run: () => Promise<T>): Promise<T> => {
        log.push('keeper');
        return await run();
      },
    });
    log.length = 0;
    await executeTool(h, 'click', { session_id: id, selector: '#go' });
    expect(log).toEqual([
      'strategy:before',
      'hold:own',
      'keeper',
      'release:click',
      'strategy:after',
    ]);
  });

  it('a failing call still releases; close_session is not held', async () => {
    const log: string[] = [];
    const { actions } = recordingIdle(log);
    h = await createToolHarness({ pageActions: actions });
    const id = await h.launch();
    log.length = 0;
    const failed = await h.call('click', { session_id: id, selector: '#go', tab_id: 'nope' });
    expect(failed.isError).toBe(true);
    // `close_session` attaches no session to the call: its handler forgets the session's idle state.
    await executeTool(h, 'close_session', { session_id: id });
    expect(log).toEqual(['hold:own', 'release:click']);
  });

  it('eligibility: live, humanized and still the active page', async () => {
    const log: string[] = [];
    const { actions, arms } = recordingIdle(log);
    h = await createToolHarness({ pageActions: actions, stealth: 'standard' });
    const plain = await h.launch();
    await executeTool(h, 'click', { session_id: plain, selector: '#go' });
    expect(arms.at(-1)?.eligible()).toBe(false);
    const human = await h.launch({ stealth: true, humanize: true });
    await executeTool(h, 'click', { session_id: human, selector: '#go' });
    const arm = arms.at(-1);
    expect(arm?.pressSafe).toBe(true);
    expect(arm?.eligible()).toBe(true);
    expect(await arm?.windowFree()).toBe(true);
    await executeTool(h, 'new_tab', { session_id: human });
    expect(arm?.eligible()).toBe(false);
    const session = h.services.sessions.peek(human);
    if (session == null) throw new Error('no session');
    expect(idleArmFor(h.services, session, 'close_session')).toBeNull();
  });
});
