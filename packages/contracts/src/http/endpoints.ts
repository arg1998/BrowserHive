/** @module contracts/http/endpoints — the one manifest of every `/api/v1` route (operationId, method, path, scope, auth) */
import type { AuthMethod, Scope } from '../enums/index.ts';

/** HTTP methods used by the API. */
export type HttpMethod = 'get' | 'head' | 'post' | 'put' | 'patch' | 'delete';

/** One route in the manifest. `scope: null` = no scope check (public or authenticated-only). `auth: []` = public. */
export interface HttpEndpoint {
  readonly operationId: string;
  readonly method: HttpMethod;
  /** Path relative to `/api/v1`, OpenAPI style params (`{session_id}`). */
  readonly path: string;
  readonly scope: Scope | null;
  readonly auth: readonly AuthMethod[];
}

/** API prefix (spec 03 §1.3). */
export const API_PREFIX = '/api/v1';

const S: readonly AuthMethod[] = ['password-session', 'bearer'];
const SG: readonly AuthMethod[] = ['password-session', 'bearer', 'grant'];
const P: readonly AuthMethod[] = [];

function ep(
  operationId: string,
  method: HttpMethod,
  path: string,
  scope: Scope | null,
  auth: readonly AuthMethod[] = S,
): HttpEndpoint {
  return { operationId, method, path, scope, auth };
}

/** Every REST route of `/api/v1` (spec 03 §4). Shared by the router, OpenAPI, the dashboard and route tests. */
export const HTTP_ENDPOINTS: readonly HttpEndpoint[] = [
  // §4.1 health and auth
  ep('getHealth', 'get', '/health', null, P),
  ep('login', 'post', '/auth/login', null, P),
  ep('logout', 'post', '/auth/logout', null),
  ep('getMe', 'get', '/auth/me', null),
  ep('changePassword', 'post', '/auth/change-password', null),
  ep('listAuthSessions', 'get', '/auth/sessions', null),
  ep('revokeAuthSession', 'delete', '/auth/sessions/{id_prefix}', null),
  ep('revokeAllAuthSessions', 'post', '/auth/sessions/revoke-all', null),
  ep('listTokens', 'get', '/auth/tokens', null),
  ep('createToken', 'post', '/auth/tokens', null),
  ep('revokeToken', 'delete', '/auth/tokens/{credential_id}', null),
  ep('createGrant', 'post', '/auth/grants', null),
  // §4.2 sessions
  ep('listSessions', 'get', '/sessions', 'sessions:read'),
  ep('bulkSessions', 'post', '/sessions/bulk', 'sessions:write'),
  ep('getSession', 'get', '/sessions/{session_id}', 'sessions:read'),
  ep('listSessionToolCalls', 'get', '/sessions/{session_id}/tool-calls', 'sessions:read'),
  ep('getSessionToolCall', 'get', '/sessions/{session_id}/tool-calls/{event_id}', 'sessions:read'),
  ep('listSessionPages', 'get', '/sessions/{session_id}/pages', 'sessions:read'),
  ep('listSessionAttention', 'get', '/sessions/{session_id}/attention', 'attention:read'),
  ep('listSessionVaultAccess', 'get', '/sessions/{session_id}/vault-access', 'vault:read'),
  ep('listSessionBlocked', 'get', '/sessions/{session_id}/blocked', 'blocklist:read'),
  ep('listSessionScreenshots', 'get', '/sessions/{session_id}/screenshots', 'sessions:read'),
  ep('getSessionTimeline', 'get', '/sessions/{session_id}/timeline', 'sessions:read'),
  ep(
    'getScreenshotImage',
    'get',
    '/sessions/{session_id}/screenshots/{event_id}',
    'sessions:read',
    SG,
  ),
  ep('getTraceZip', 'get', '/sessions/{session_id}/trace.zip', 'sessions:read', SG),
  ep('headTraceZip', 'head', '/sessions/{session_id}/trace.zip', 'sessions:read', SG),
  ep('getSessionTrace', 'get', '/sessions/{session_id}/trace', 'sessions:read'),
  ep('revealSessionDataDir', 'post', '/sessions/{session_id}/data-dir/reveal', 'sessions:read'),
  ep('terminateSession', 'post', '/sessions/{session_id}/terminate', 'sessions:write'),
  ep('archiveSession', 'post', '/sessions/{session_id}/archive', 'sessions:write'),
  ep('unarchiveSession', 'post', '/sessions/{session_id}/unarchive', 'sessions:write'),
  ep('deleteSession', 'delete', '/sessions/{session_id}', 'sessions:write'),
  ep('setSessionViewport', 'post', '/sessions/{session_id}/viewport', 'sessions:write'),
  ep('sendSessionInput', 'post', '/sessions/{session_id}/input', 'sessions:takeover'),
  ep('exportSession', 'get', '/sessions/{session_id}/export', 'sessions:read'),
  // §4.3 cross-session activity and metrics
  ep('listToolCalls', 'get', '/tool-calls', 'sessions:read'),
  ep('getActivity', 'get', '/activity', 'sessions:read'),
  ep('getToolMetrics', 'get', '/metrics/tools', 'sessions:read'),
  ep('getHarnessMetrics', 'get', '/metrics/harnesses', 'sessions:read'),
  ep('listPages', 'get', '/pages', 'sessions:read'),
  ep('listRecentPages', 'get', '/pages/recent', 'sessions:read'),
  ep('listPageDomains', 'get', '/pages/domains', 'sessions:read'),
  // §4.4 operator requests
  ep('listAttention', 'get', '/attention', 'attention:read'),
  ep('resolveAttention', 'post', '/attention/{request_id}/resolve', 'attention:resolve'),
  ep('bulkAttention', 'post', '/attention/bulk', 'attention:resolve'),
  ep('listVaultConfirm', 'get', '/vault/confirm', 'vault:read'),
  ep('resolveVaultConfirm', 'post', '/vault/confirm/{request_id}/resolve', 'vault:confirm'),
  ep('bulkVaultConfirm', 'post', '/vault/confirm/bulk', 'vault:confirm'),
  // §4.5 vault
  ep('getVault', 'get', '/vault', 'vault:read'),
  ep('getVaultStatus', 'get', '/vault/status', 'vault:read'),
  ep('unlockVault', 'post', '/vault/unlock', 'vault:write'),
  ep('lockVault', 'post', '/vault/lock', 'vault:write'),
  ep('syncVault', 'post', '/vault/sync', 'vault:write'),
  ep('listVaultGroups', 'get', '/vault/groups', 'vault:read'),
  ep('putVaultGroupPolicy', 'put', '/vault/groups/{group_id}/policy', 'vault:write'),
  ep('listVaultItems', 'get', '/vault/items', 'vault:read'),
  ep('listVaultBindings', 'get', '/vault/bindings', 'vault:read'),
  ep('putVaultBinding', 'put', '/vault/bindings/{handle}', 'vault:write'),
  ep('deleteVaultBinding', 'delete', '/vault/bindings/{handle}', 'vault:write'),
  ep('resolveVaultBindings', 'post', '/vault/bindings/resolve', 'vault:read'),
  ep('listVaultHarnesses', 'get', '/vault/harnesses', 'vault:read'),
  ep('listVaultLog', 'get', '/vault/log', 'vault:read'),
  ep('exportVault', 'get', '/vault/export', 'vault:read'),
  ep('importVault', 'post', '/vault/import', 'vault:write'),
  // §4.6 blocklist
  ep('getBlocklist', 'get', '/blocklist', 'blocklist:read'),
  ep('reloadBlocklist', 'post', '/blocklist/reload', 'blocklist:write'),
  ep('listBlockedAttempts', 'get', '/blocklist/attempts', 'blocklist:read'),
  // §4.6.1 saved logins (auth states)
  ep('listAuthStates', 'get', '/auth-states', 'sessions:read'),
  ep('deleteAuthState', 'delete', '/auth-states/{owner}/{name}', 'sessions:write'),
  // §4.7 system, config, logs
  ep('getSystem', 'get', '/system', 'system:read'),
  ep('getSystemConfig', 'get', '/system/config', 'system:read'),
  ep('getSystemRealtime', 'get', '/system/realtime', 'system:read'),
  ep('listMcpConnections', 'get', '/system/mcp/connections', 'system:read'),
  ep('getPublicUrlStatus', 'get', '/system/public-url', 'system:read'),
  ep('setLogLevel', 'patch', '/system/log-level', 'system:write'),
  ep('listSystemEvents', 'get', '/system/events', 'system:read'),
  ep('listLogs', 'get', '/logs', 'logs:read'),
  ep('exportLogs', 'get', '/logs/export', 'logs:read'),
  ep('getOpenApi', 'get', '/openapi.json', null, P),
  ep('getDocs', 'get', '/docs', null, P),
  // §4.8 notifications, preferences, search
  ep('listNotifications', 'get', '/notifications', 'notifications:read'),
  ep(
    'markNotificationRead',
    'post',
    '/notifications/{notification_id}/read',
    'notifications:write',
  ),
  ep('markAllNotificationsRead', 'post', '/notifications/read-all', 'notifications:write'),
  ep('dismissNotification', 'delete', '/notifications/{notification_id}', 'notifications:write'),
  ep('dismissAllNotifications', 'post', '/notifications/dismiss-all', 'notifications:write'),
  ep('listReports', 'get', '/notifications/reports', 'notifications:read'),
  ep('getReport', 'get', '/notifications/reports/{notification_id}', 'notifications:read'),
  ep('getReportSettings', 'get', '/notifications/report-settings', 'notifications:read'),
  ep('putReportSettings', 'put', '/notifications/report-settings', 'channels:write'),
  // §4.8.1 notification channels
  ep('listChannels', 'get', '/channels', 'channels:read'),
  ep('createChannel', 'post', '/channels', 'channels:write'),
  ep('previewChannel', 'post', '/channels/preview', 'channels:read'),
  ep('listDeliveries', 'get', '/channels/deliveries', 'channels:read'),
  ep('getDelivery', 'get', '/channels/deliveries/{seq}', 'channels:read'),
  ep('checkChannelEnv', 'get', '/channels/env', 'channels:read'),
  ep('startTelegramConnect', 'post', '/channels/telegram/connect', 'channels:write'),
  ep('getTelegramConnect', 'get', '/channels/telegram/connect/{connect_id}', 'channels:read'),
  ep('getDiscordBot', 'post', '/channels/discord/bot', 'channels:write'),
  ep('listDiscordChannels', 'post', '/channels/discord/channels', 'channels:write'),
  ep('startDiscordConnect', 'post', '/channels/discord/connect', 'channels:write'),
  ep('getDiscordConnect', 'get', '/channels/discord/connect/{connect_id}', 'channels:read'),
  ep('listChannelActions', 'get', '/channels/actions', 'channels:read'),
  ep('getChannel', 'get', '/channels/{channel_id}', 'channels:read'),
  ep('updateChannel', 'patch', '/channels/{channel_id}', 'channels:write'),
  ep('deleteChannel', 'delete', '/channels/{channel_id}', 'channels:write'),
  ep('pauseChannel', 'post', '/channels/{channel_id}/pause', 'channels:write'),
  ep('resumeChannel', 'post', '/channels/{channel_id}/resume', 'channels:write'),
  ep('testChannel', 'post', '/channels/{channel_id}/test', 'channels:write'),
  ep('sendChannelDigest', 'post', '/channels/{channel_id}/digest', 'channels:write'),
  ep('getPreferences', 'get', '/me/preferences', null),
  ep('putPreferences', 'put', '/me/preferences', 'preferences:write'),
  ep('search', 'get', '/search', 'sessions:read'),
  // spec 13 §11.1 site packs (T3a, T3b; the registry client T4b)
  ep('listSitePacks', 'get', '/site-packs', 'sitepacks:read'),
  ep('checkSitePacks', 'post', '/site-packs/check', 'sitepacks:write'),
  ep('downloadAllSitePacks', 'post', '/site-packs/download-all', 'sitepacks:write'),
  ep('exportSitePacks', 'get', '/site-packs/export', 'sitepacks:read'),
  ep('listSitePackChanges', 'get', '/site-packs/changes', 'sitepacks:read'),
  ep('listSiteGuardHits', 'get', '/site-packs/guard-hits', 'sitepacks:read'),
  ep('listSiteStrategies', 'get', '/site-packs/strategies', 'sitepacks:read'),
  ep('reloadSitePacks', 'post', '/site-packs/reload', 'sitepacks:write'),
  ep('importSitePack', 'post', '/site-packs/import', 'sitepacks:write'),
  ep('getSitePack', 'get', '/site-packs/{pack_id}', 'sitepacks:read'),
  ep('diffSitePack', 'get', '/site-packs/{pack_id}/diff', 'sitepacks:read'),
  ep('downloadSitePack', 'post', '/site-packs/{pack_id}/download', 'sitepacks:write'),
  ep('applySitePack', 'post', '/site-packs/{pack_id}/apply', 'sitepacks:write'),
  ep('rejectSitePack', 'post', '/site-packs/{pack_id}/reject', 'sitepacks:write'),
  ep('revertSitePack', 'post', '/site-packs/{pack_id}/revert', 'sitepacks:write'),
  ep('pinSitePack', 'put', '/site-packs/{pack_id}/pin', 'sitepacks:write'),
  ep('followSitePack', 'put', '/site-packs/{pack_id}/follow', 'sitepacks:write'),
  ep('approveLocalSitePack', 'post', '/site-packs/{pack_id}/approve-local', 'sitepacks:write'),
  ep('enableSitePack', 'post', '/site-packs/{pack_id}/enable', 'sitepacks:write'),
  ep('disableSitePack', 'post', '/site-packs/{pack_id}/disable', 'sitepacks:write'),
  ep(
    'clearTemplateSiteStop',
    'post',
    '/templates/{template_id}/sites/{site_id}/clear-stop',
    'templates:write',
  ),
  // spec 13 §11.1 session templates (T1a, T1b and T2; the remaining routes arrive with T3a)
  ep('getTemplateOperation', 'get', '/templates/operations/{operation_id}', 'templates:read'),
  ep('listTemplates', 'get', '/templates', 'templates:read'),
  ep('createTemplate', 'post', '/templates', 'templates:write'),
  ep('getTemplate', 'get', '/templates/{template_id}', 'templates:read'),
  ep('deleteTemplate', 'delete', '/templates/{template_id}', 'templates:write'),
  ep(
    'removeTemplateSignIn',
    'post',
    '/templates/{template_id}/domains/{domain}/remove-sign-in',
    'templates:write',
  ),
  ep('startTemplateRecording', 'post', '/templates/{template_id}/recording', 'templates:login'),
  ep(
    'confirmTemplateRecording',
    'post',
    '/templates/{template_id}/recording/confirm',
    'templates:login',
  ),
  ep(
    'finishTemplateRecording',
    'post',
    '/templates/{template_id}/recording/finish',
    'templates:login',
  ),
  ep('cancelTemplateRecording', 'delete', '/templates/{template_id}/recording', 'templates:login'),
  ep(
    'clearTemplateProfileSecrets',
    'post',
    '/templates/{template_id}/host/clear-profile-secrets',
    'templates:write',
  ),
  ep('updateTemplate', 'patch', '/templates/{template_id}', 'templates:write'),
  ep('disableTemplate', 'post', '/templates/{template_id}/disable', 'templates:write'),
  ep('enableTemplate', 'post', '/templates/{template_id}/enable', 'templates:write'),
  ep('putTemplateSite', 'put', '/templates/{template_id}/sites/{site_id}', 'templates:write'),
  ep('deleteTemplateSite', 'delete', '/templates/{template_id}/sites/{site_id}', 'templates:write'),
  ep('seedTemplate', 'post', '/templates/{template_id}/state', 'templates:write'),
  ep('startTemplateHost', 'post', '/templates/{template_id}/host/start', 'templates:write'),
  ep('stopTemplateHost', 'post', '/templates/{template_id}/host/stop', 'templates:write'),
  ep('restartTemplateHost', 'post', '/templates/{template_id}/host/restart', 'templates:write'),
  ep(
    'closeTemplatePage',
    'post',
    '/templates/{template_id}/host/pages/{target_id}/close',
    'templates:write',
  ),
  ep('listTemplateVersions', 'get', '/templates/{template_id}/versions', 'templates:read'),
  ep('saveTemplateVersion', 'post', '/templates/{template_id}/versions', 'templates:write'),
  ep(
    'restoreTemplateVersion',
    'post',
    '/templates/{template_id}/versions/{version}/restore',
    'templates:write',
  ),
  ep(
    'updateTemplateVersion',
    'patch',
    '/templates/{template_id}/versions/{version}',
    'templates:write',
  ),
  ep('resolveTemplateAccess', 'post', '/templates/{template_id}/access/resolve', 'templates:read'),
  ep(
    'revealTemplateDataDir',
    'post',
    '/templates/{template_id}/data-dir/reveal',
    'templates:write',
  ),
  // spec 13 §8 health and re-login (T2)
  ep('probeTemplate', 'post', '/templates/{template_id}/probe', 'templates:write'),
  ep('listTemplateProbes', 'get', '/templates/{template_id}/probes', 'templates:read'),
  // deferred D60: the agents the access rules refused
  ep('listTemplateRefusals', 'get', '/templates/{template_id}/refusals', 'templates:read'),
  ep('startTemplateRelogin', 'post', '/templates/{template_id}/relogin', 'templates:login'),
  ep(
    'confirmTemplateRelogin',
    'post',
    '/templates/{template_id}/relogin/confirm',
    'templates:login',
  ),
  ep('cancelTemplateRelogin', 'delete', '/templates/{template_id}/relogin', 'templates:login'),
  ep('showTemplateWindow', 'post', '/templates/{template_id}/host/show', 'templates:login'),
  ep(
    'continueTemplateAgents',
    'post',
    '/templates/{template_id}/agents/continue',
    'templates:login',
  ),
  ep(
    'putTemplateReloginLink',
    'put',
    '/templates/{template_id}/sites/{site_id}/relogin',
    'templates:login',
  ),
  // §4.9 client errors
  ep('reportClientError', 'post', '/client-errors', null),
  // §6 realtime upgrade (auth runs at upgrade; scopes are checked per WS command)
  ep('wsUpgrade', 'get', '/ws', null),
];

/** Look up one endpoint by `operationId`; `undefined` when unknown. */
export function findEndpoint(operationId: string): HttpEndpoint | undefined {
  return HTTP_ENDPOINTS.find((e) => e.operationId === operationId);
}

/** Routes reachable while `must_change_password` is set (spec 03 §2, `passwordChangeGate`). */
export const PASSWORD_CHANGE_ALLOWED_OPERATIONS: readonly string[] = [
  'getMe',
  'changePassword',
  'logout',
];
