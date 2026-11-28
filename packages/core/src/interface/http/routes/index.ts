/** @module interface/http/routes — the complete `/api/v1` route table (one descriptor per `HTTP_ENDPOINTS` entry). */

import type { Logger } from '../../../ports/logger.ts';
import type { AnyRoute } from '../define-route.ts';
import { ATTENTION_ROUTES } from './attention.ts';
import { AUTH_ROUTES } from './auth.ts';
import { AUTH_STATE_ROUTES } from './auth-states.ts';
import { BLOCKLIST_ROUTES } from './blocklist.ts';
import { CHANNEL_ROUTES } from './channels.ts';
import { FLEET_ROUTES } from './fleet.ts';
import { LOG_ROUTES } from './logs.ts';
import { type MetaRouteDeps, metaRoutes } from './meta.ts';
import { NOTIFICATION_ROUTES } from './notifications.ts';
import { searchRoutes } from './search.ts';
import { SESSION_ARTIFACT_ROUTES } from './session-artifacts.ts';
import { SESSION_FACT_ROUTES } from './session-facts.ts';
import { SESSION_LIVE_ROUTES } from './session-live.ts';
import { SESSION_ROUTES } from './sessions.ts';
import { SITE_PACK_ROUTES } from './site-packs.ts';
import { SYSTEM_ROUTES } from './system.ts';
import { TEMPLATE_HEALTH_ROUTES } from './template-health.ts';
import { TEMPLATE_OPS_ROUTES } from './template-ops.ts';
import { TEMPLATE_RECORDING_ROUTES } from './template-recording.ts';
import { TEMPLATE_SITE_STOP_ROUTES } from './template-site-stops.ts';
import { TEMPLATE_ROUTES } from './templates.ts';
import { VAULT_ROUTES } from './vault.ts';
import { VAULT_BINDING_ROUTES } from './vault-bindings.ts';

/** Builds the full route table. */
export function apiRoutes(deps: MetaRouteDeps & { readonly logger: Logger }): readonly AnyRoute[] {
  return [
    ...metaRoutes(deps),
    ...AUTH_ROUTES,
    ...SESSION_ROUTES,
    ...SESSION_FACT_ROUTES,
    ...SESSION_ARTIFACT_ROUTES,
    ...SESSION_LIVE_ROUTES,
    ...FLEET_ROUTES,
    ...ATTENTION_ROUTES,
    ...VAULT_ROUTES,
    ...VAULT_BINDING_ROUTES,
    ...BLOCKLIST_ROUTES,
    ...AUTH_STATE_ROUTES,
    ...SYSTEM_ROUTES,
    ...LOG_ROUTES,
    ...NOTIFICATION_ROUTES,
    ...CHANNEL_ROUTES,
    ...searchRoutes(deps.logger),
    // Before `TEMPLATE_ROUTES`: `/templates/operations/{id}` must win over `/templates/{id}`.
    ...TEMPLATE_OPS_ROUTES,
    ...TEMPLATE_ROUTES,
    ...TEMPLATE_RECORDING_ROUTES,
    ...TEMPLATE_HEALTH_ROUTES,
    ...SITE_PACK_ROUTES,
    ...TEMPLATE_SITE_STOP_ROUTES,
  ];
}
