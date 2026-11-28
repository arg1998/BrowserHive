/** @module interface/mcp/tools/auth-states — save_storage_state, save_full_profile, list_saved_auths, delete_saved_auth (restore is part of launch_session). */

import { authStateNotFound } from '../../../../app/auth-states/store.ts';
import { sessionDirLayout } from '../../../../app/sessions/profile-dir.ts';
import { AppError } from '../../../../kernel/errors/app-error.ts';
import { requireSession } from '../../context.ts';
import { defineTool, json, type ToolPack } from '../../definition.ts';
import { sessionOwnership } from '../../policies.ts';
import { assertUnsealed } from '../sealing.ts';

/**
 * `save_storage_state`: cookies, localStorage and IndexedDB snapshot (0600 file + manifest). In a
 * template session it is refused while `state_export` is sealed (`SESSION_SEALED`); unsealed, it
 * exports the template's state into the caller's own saved logins with `source_template_id`
 * (spec 13 §5.4).
 */
export const saveStorageState = defineTool('save_storage_state', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    assertUnsealed(session, 'save_storage_state');
    const view = session.view;
    if (view === null) {
      throw new AppError(
        'SESSION_NOT_LIVE',
        { session_id: session.id },
        { publicMessage: `Session '${session.id}' is not live.` },
      );
    }
    const source = view.storageStateSource();
    if (source === null) {
      // Every view has a source; a missing one is a wiring bug.
      throw new AppError(
        'INTERNAL_ERROR',
        { ref: 'storage-state-source' },
        { message: 'the session view has no storage state source' },
      );
    }
    const saved = await ctx.services.authStates.saveStorageState(
      source,
      args.name,
      session.id,
      ctx.principal,
      session.template === null ? {} : { sourceTemplateId: session.template.templateId },
    );
    return json(saved);
  },
});

/**
 * `save_full_profile`: persistent sessions only; zips the managed `userdata` (regular files) and
 * writes the identity seed sidecar when a fingerprint is presented (best-effort, warned on failure).
 */
export const saveFullProfile = defineTool('save_full_profile', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    if (session.request.persistenceMode !== 'persistent') {
      throw new AppError(
        'INVALID_PERSISTENCE_CONFIG',
        { reason: 'save_full_profile is only valid for a session in persistent mode' },
        {
          publicMessage:
            'Invalid persistence config: save_full_profile is only valid for a session in persistent mode',
        },
      );
    }
    const store = ctx.services.authStates;
    const userdata = sessionDirLayout(ctx.services.runtime.dataDir).forSession(session.id).userdata;
    const saved = await store.saveFullProfile(userdata, args.name, session.id, ctx.principal);
    // The display seed: restored with the profile, else the session id (the resolver's default).
    if (session.request.fingerprint && session.identity?.display != null) {
      const ok = await store.saveIdentitySeed(args.name, session.identitySeed, ctx.principal);
      if (!ok) {
        ctx.services.sessions.warn(session, {
          code: 'IDENTITY_SEED_SAVE_FAILED',
          sessionId: session.id,
          message: 'failed to save the identity seed beside the profile snapshot',
          details: { name: args.name },
        });
      }
    }
    return json(saved);
  },
});

/** `list_saved_auths`: the caller's snapshots, newest first (bare array). */
export const listSavedAuths = defineTool('list_saved_auths', {
  policies: [],
  async handler(ctx) {
    return json(await ctx.services.authStates.list(ctx.principal));
  },
});

/**
 * `delete_saved_auth`: removes the caller's snapshot of that name, either kind, with its seed. A
 * missing name and another principal's answer the same `AUTH_STATE_NOT_FOUND`, and delete nothing.
 */
export const deleteSavedAuth = defineTool('delete_saved_auth', {
  policies: [],
  async handler(ctx, args) {
    if (!(await ctx.services.authStates.remove(args.name, ctx.principal))) {
      throw authStateNotFound(args.name);
    }
    return json({ name: args.name, deleted: true as const });
  },
});

/** The auth-states pack. */
export const authStatesPack: ToolPack = {
  id: 'authStates',
  tools: [saveStorageState, saveFullProfile, listSavedAuths, deleteSavedAuth],
};
