/** @module lib/api/keys — query key factory per REST resource; params are stable (sorted keys) so equal searches share a cache entry (spec 04 §5) */

/** Any parsed search/query object. */
export type KeyParams = Readonly<Record<string, unknown>>;

/** Return a copy with sorted keys and `undefined` values removed (recursively) so keys hash stably. */
export function stableParams(params: KeyParams | undefined): KeyParams {
  if (params === undefined) return {};
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (value === undefined) continue;
    out[key] =
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? stableParams(value as KeyParams)
        : value;
  }
  return out;
}

/** Query keys. Prefix arrays (`all`, `lists`) are what the WS bridge and invalidations target. */
export const keys = {
  auth: {
    all: ['auth'] as const,
    me: () => ['auth', 'me'] as const,
    sessions: () => ['auth', 'sessions'] as const,
    tokens: () => ['auth', 'tokens'] as const,
    /** Mutation key of `createToken` (its result holds a plaintext token and is purged on close). */
    tokenCreate: () => ['auth', 'token-create'] as const,
  },
  health: () => ['health'] as const,
  sessions: {
    all: ['sessions'] as const,
    lists: () => ['sessions', 'list'] as const,
    list: (params?: KeyParams) => ['sessions', 'list', stableParams(params)] as const,
    detail: (id: string) => ['sessions', 'detail', id] as const,
    timelines: (id: string) => ['sessions', 'timeline', id] as const,
    timeline: (id: string, facet: string, params?: KeyParams) =>
      ['sessions', 'timeline', id, facet, stableParams(params)] as const,
    artifacts: (id: string) => ['sessions', 'artifacts', id] as const,
    trace: (id: string) => ['sessions', 'trace', id] as const,
    attention: (id: string) => ['sessions', 'attention', id] as const,
    confirms: (id: string) => ['sessions', 'confirms', id] as const,
    screenshots: (id: string, params?: KeyParams) =>
      ['sessions', 'screenshots', id, stableParams(params)] as const,
    /** Page visits read as context for a page of screenshots (host and title at capture time). */
    pageContext: (id: string, params?: KeyParams) =>
      ['sessions', 'page-context', id, stableParams(params)] as const,
  },
  attention: {
    all: ['attention'] as const,
    lists: () => ['attention', 'list'] as const,
    list: (params?: KeyParams) => ['attention', 'list', stableParams(params)] as const,
    pending: () => ['attention', 'pending'] as const,
    openCount: () => ['attention', 'open-count'] as const,
  },
  vault: {
    all: ['vault'] as const,
    state: () => ['vault', 'state'] as const,
    status: () => ['vault', 'status'] as const,
    groups: () => ['vault', 'groups'] as const,
    items: (params?: KeyParams) => ['vault', 'items', stableParams(params)] as const,
    bindings: (params?: KeyParams) => ['vault', 'bindings', stableParams(params)] as const,
    confirms: () => ['vault', 'confirms'] as const,
    harnesses: () => ['vault', 'harnesses'] as const,
    confirmCount: () => ['vault', 'confirm-count'] as const,
    logs: () => ['vault', 'log'] as const,
    log: (params?: KeyParams) => ['vault', 'log', stableParams(params)] as const,
  },
  authStates: {
    all: ['auth-states'] as const,
    list: () => ['auth-states', 'list'] as const,
  },
  blocklist: {
    all: ['blocklist'] as const,
    state: (params?: KeyParams) => ['blocklist', 'state', stableParams(params)] as const,
    stats: () => ['blocklist', 'state'] as const,
    attemptLists: () => ['blocklist', 'attempts'] as const,
    attempts: (params?: KeyParams) => ['blocklist', 'attempts', stableParams(params)] as const,
  },
  websites: {
    all: ['websites'] as const,
    histories: () => ['websites', 'history'] as const,
    history: (params?: KeyParams) => ['websites', 'history', stableParams(params)] as const,
    recent: () => ['websites', 'recent'] as const,
    domainLists: () => ['websites', 'domains'] as const,
    domains: (params?: KeyParams) => ['websites', 'domains', stableParams(params)] as const,
  },
  overview: {
    all: ['overview'] as const,
    activity: (params?: KeyParams) => ['overview', 'activity', stableParams(params)] as const,
    failures: (params?: KeyParams) => ['overview', 'failures', stableParams(params)] as const,
    harnesses: (params?: KeyParams) => ['overview', 'harnesses', stableParams(params)] as const,
  },
  toolCalls: {
    all: ['tool-calls'] as const,
    list: (params?: KeyParams) => ['tool-calls', 'list', stableParams(params)] as const,
  },
  system: {
    all: ['system'] as const,
    status: () => ['system', 'status'] as const,
    config: () => ['system', 'config'] as const,
    realtime: () => ['system', 'realtime'] as const,
    mcpConnections: (params?: KeyParams) =>
      ['system', 'mcp-connections', stableParams(params)] as const,
    events: (params?: KeyParams) => ['system', 'events', stableParams(params)] as const,
  },
  logs: {
    all: ['logs'] as const,
    list: (params?: KeyParams) => ['logs', 'list', stableParams(params)] as const,
  },
  notifications: {
    all: ['notifications'] as const,
    lists: () => ['notifications', 'list'] as const,
    list: (params?: KeyParams) => ['notifications', 'list', stableParams(params)] as const,
    unreadCount: () => ['notifications', 'unread-count'] as const,
    reportLists: () => ['notifications', 'reports'] as const,
    reports: (params?: KeyParams) => ['notifications', 'reports', stableParams(params)] as const,
    report: (id: string) => ['notifications', 'report', id] as const,
    reportSettings: () => ['notifications', 'report-settings'] as const,
  },
  channels: {
    all: ['channels'] as const,
    list: () => ['channels', 'list'] as const,
    detail: (id: string) => ['channels', 'detail', id] as const,
    preview: (params?: KeyParams) => ['channels', 'preview', stableParams(params)] as const,
    env: (names: readonly string[]) => ['channels', 'env', [...names].sort()] as const,
    connect: (id: string) => ['channels', 'telegram-connect', id] as const,
    discordBot: (env: string) => ['channels', 'discord-bot', env] as const,
    discordChannels: (env: string, guild: string) =>
      ['channels', 'discord-channels', env, guild] as const,
    discordConnect: (id: string) => ['channels', 'discord-connect', id] as const,
    actionLists: () => ['channels', 'actions'] as const,
    actions: (params?: KeyParams) => ['channels', 'actions', stableParams(params)] as const,
    deliveryLists: () => ['channels', 'deliveries'] as const,
    deliveries: (params?: KeyParams) => ['channels', 'deliveries', stableParams(params)] as const,
    delivery: (seq: number) => ['channels', 'delivery', seq] as const,
  },
  templates: {
    all: ['templates'] as const,
    lists: () => ['templates', 'list'] as const,
    list: (params?: KeyParams) => ['templates', 'list', stableParams(params)] as const,
    /** The sidebar badge and the `/system` browsers card (every template, unfiltered). */
    overview: () => ['templates', 'overview'] as const,
    details: () => ['templates', 'detail'] as const,
    detail: (id: string) => ['templates', 'detail', id] as const,
    versions: (id: string, params?: KeyParams) =>
      ['templates', 'versions', id, stableParams(params)] as const,
    operation: (operationId: string) => ['templates', 'operation', operationId] as const,
    access: (id: string, params?: KeyParams) =>
      ['templates', 'access', id, stableParams(params)] as const,
    /** The probe history of one template (`GET /templates/{id}/probes`, spec 13 §8). */
    probes: (id: string, params?: KeyParams) =>
      ['templates', 'probes', id, stableParams(params)] as const,
    /** Every probe query of one template (invalidation prefix). */
    probesOf: (id: string) => ['templates', 'probes', id] as const,
    /** The agents one template's access rules refused (`GET /templates/{id}/refusals`, D60). */
    refusals: (id: string) => ['templates', 'refusals', id] as const,
    /** The **Check now** mutation of one template (a mutation key: every button shares its pending state). */
    probeRun: (id: string) => ['templates', 'probe-run', id] as const,
  },
  sitePacks: {
    all: ['site-packs'] as const,
    lists: () => ['site-packs', 'list'] as const,
    list: (params?: KeyParams) => ['site-packs', 'list', stableParams(params)] as const,
    /** The sidebar badge and the wizard catalog (every pack, unfiltered). */
    catalog: () => ['site-packs', 'list', 'catalog'] as const,
    detail: (id: string) => ['site-packs', 'detail', id] as const,
    diff: (id: string, to: string) => ['site-packs', 'diff', id, to] as const,
    changes: (params?: KeyParams) => ['site-packs', 'changes', stableParams(params)] as const,
    guardHits: (params?: KeyParams) => ['site-packs', 'guard-hits', stableParams(params)] as const,
    /** The binary's strategy table (`GET /site-packs/strategies`; fixed per build). */
    strategies: () => ['site-packs', 'strategies'] as const,
  },
  publicUrl: () => ['system', 'public-url'] as const,
  preferences: () => ['preferences'] as const,
  search: (q: string) => ['search', q] as const,
} as const;
