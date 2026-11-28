/** @module test/helpers/http-kit — the real `createHttpApp` over in-memory repositories, real auth/attention/vault/session services and port fakes; no network port. */

import { AttentionService } from '../../src/app/attention/attention-service.ts';
import { createAuthAudit } from '../../src/app/auth/audit.ts';
import { createAuthService } from '../../src/app/auth/auth-service.ts';
import { createAuthenticator } from '../../src/app/auth/authenticate.ts';
import { adminProviderChain, mcpProviderChain } from '../../src/app/auth/providers/index.ts';
import { configView } from '../../src/app/config/provenance-view.ts';
import { resolveOk } from '../../src/app/config/test-support.ts';
import { InProcessEventBus } from '../../src/app/events/bus.ts';
import type { DomainEvents } from '../../src/app/events/catalog.ts';
import { ChannelRegistry } from '../../src/app/notifications/channel-registry.ts';
import { ChannelService } from '../../src/app/notifications/channel-service.ts';
import { createLocalLinkBuilder } from '../../src/app/notifications/links.ts';
import { PublicUrlChecker } from '../../src/app/notifications/public-url.ts';
import { ReportScheduler } from '../../src/app/notifications/report-scheduler.ts';
import { ReportService } from '../../src/app/notifications/report-service.ts';
import { ReportSettingsStore } from '../../src/app/notifications/report-settings.ts';
import { sampleAnomalyFacts, sampleDigestFacts } from '../../src/app/notifications/samples.ts';
import { sessionDirLayout } from '../../src/app/sessions/profile-dir.ts';
import { SessionService } from '../../src/app/sessions/session-service.ts';
import { FakeSessionDirFs, testConfig } from '../../src/app/sessions/test-support.ts';
import { SitePackRegistryClient } from '../../src/app/site-packs/client/registry-client.ts';
import { TemplateSiteStops } from '../../src/app/site-packs/site-stops.ts';
import { TemplateActions } from '../../src/app/templates/template-actions.ts';
import { TemplateEditService } from '../../src/app/templates/template-edit.ts';
import { TemplateOperations } from '../../src/app/templates/template-operations.ts';
import { TemplateRecordingService } from '../../src/app/templates/template-recording.ts';
import { TemplateRefusals } from '../../src/app/templates/template-refusals.ts';
import { TemplateService } from '../../src/app/templates/template-service.ts';
import { TemplateStateService } from '../../src/app/templates/template-state.ts';
import { VaultService } from '../../src/app/vault/vault-service.ts';
import { OperatorRequestBroker } from '../../src/domain/operator-requests/broker.ts';
import { sha256Hex } from '../../src/domain/site-packs/load.ts';
import { CHANNEL_RENDERERS, channelFactories } from '../../src/infra/notifications/index.ts';
import { createRegistryVerifier } from '../../src/infra/site-packs/registry-verifier.ts';
import { createHttpApp, type HttpApp } from '../../src/interface/http/app.ts';
import type { HttpServices } from '../../src/interface/http/services.ts';
import type { StaticAssets } from '../../src/ports/static-assets.ts';
import { CollectingLogger } from './collecting-logger.ts';
import { createAuthTestKit, seedOperator } from './fake-auth.ts';
import { FakeBrowserDriver } from './fake-browser-driver.ts';
import { FakeTemplateHostOps } from './fake-host-ops.ts';
import { FakeTemplateStateStore } from './fake-state-store.ts';
import { FakeTemplateHealth } from './fake-template-health.ts';
import { FakeVaultBackend } from './fake-vault-backend.ts';
import {
  FakeAnalytics,
  FakeFiles,
  FakeLiveControl,
  FakeLogs,
  fakeAuthStates,
  fakeBlocklist,
  fakeDesktop,
  fakeHealth,
  fakeIdempotency,
  fakeNotifications,
  fakePreferences,
  fakeRealtime,
  SYSTEM_FACTS,
} from './http-fakes.ts';
import { SYSTEM_INFO, seedDataset } from './http-fixtures.ts';
import { InMemoryRepositories, InMemoryUnitOfWork, InMemoryWriteQueue } from './in-memory-repos.ts';
import { createMemorySitePacks } from './in-memory-site-packs.ts';
import { createVaultRepos } from './in-memory-vault-repos.ts';
import { RecordingEventBus } from './recording-event-bus.ts';
import { MemoryFetcher, MemoryHeldStore, signRegistry } from './registry-client-kit.ts';
import { sitePack } from './site-pack-kit.ts';
import {
  FAKE_TEMPLATE_GEO,
  FakeTemplateFiles,
  FakeTemplateRuntime,
  RecordingDegradations,
} from './template-kit.ts';

/** Environment the channel service sees in the HTTP suites (names only matter). */
export const CHANNEL_ENV: Readonly<Record<string, string>> = {
  BH_TELEGRAM_TOKEN: 'a'.repeat(40),
  BH_DISCORD_BOT_TOKEN: 'c'.repeat(40),
};

/** Operator password used by every suite. */
export const PASSWORD = 'correct horse battery';
/** Same-origin header set for mutating requests. */
export const ORIGIN = { origin: 'http://localhost', host: 'localhost' };

const noAssets: StaticAssets = {
  available: false,
  indexHtml: async () => null,
  get: async () => null,
};

/** Options of {@link createHttpKit}. */
export interface HttpKitOptions {
  readonly mustChangePassword?: boolean;
  readonly admin?: boolean;
  readonly spa?: StaticAssets;
  readonly vaultConfigured?: boolean;
  readonly seed?: boolean;
}

/** Builds the kit. */
export async function createHttpKit(options: HttpKitOptions = {}) {
  const auth = createAuthTestKit({ mode: 'token' });
  const clock = auth.clock;
  const logger = new CollectingLogger();
  const bus = new InProcessEventBus<DomainEvents>({ clock, logger });
  const repos = new InMemoryRepositories();
  const vaultRepos = createVaultRepos();
  const files = new FakeFiles();
  const sessionDirs = sessionDirLayout('/data');
  const driver = new FakeBrowserDriver();
  const sessions = new SessionService({
    clock,
    ids: auth.ids,
    logger,
    bus,
    driver,
    proxyResolver: { resolve: async (r) => r.requested },
    config: testConfig({ maxSessions: 'unbounded' }),
    fs: new FakeSessionDirFs(),
  });
  const broker = new OperatorRequestBroker({
    requests: vaultRepos.requests,
    actions: vaultRepos.actions,
    leases: { pause: () => undefined, resume: () => undefined },
    events: bus,
    clock,
    ids: auth.ids,
    logger,
  });
  const attention = new AttentionService({
    broker,
    clock,
    logger,
    config: { transport: 'http', attentionTimeoutMs: 21_600_000, minAttentionWaitMs: 0 },
  });
  const backend = new FakeVaultBackend(options.vaultConfigured === false ? { kind: 'off' } : {});
  const vault = new VaultService({
    backend,
    broker: null,
    bindings: vaultRepos.bindings,
    policies: vaultRepos.policies,
    audit: vaultRepos.audit,
    confirm: broker,
    clock,
    logger,
  });
  const authService = createAuthService(auth.deps);
  const audit = createAuthAudit(auth.deps);
  const adminAuthenticator = createAuthenticator({
    ...auth.deps,
    audit,
    providers: adminProviderChain(auth.deps),
  });
  const mcpAuthenticator = createAuthenticator({
    ...auth.deps,
    audit,
    providers: mcpProviderChain(auth.deps),
  });
  await seedOperator(auth, {
    password: PASSWORD,
    mustChangePassword: options.mustChangePassword ?? false,
  });
  const events = new RecordingEventBus<DomainEvents>();
  const live = new FakeLiveControl();
  const desktop = fakeDesktop();
  const health = fakeHealth();
  const logs = new FakeLogs();
  const blocklist = fakeBlocklist();
  const authStates = fakeAuthStates();
  const idempotency = fakeIdempotency();
  const config = resolveOk();
  const channelRegistry = new ChannelRegistry({
    repo: repos.notificationChannels,
    clock,
    ids: auth.ids,
    logger,
    env: (name) => CHANNEL_ENV[name],
    factories: channelFactories({
      images: { read: async () => null },
      fetch: async () => new Response('{}', { status: 200 }),
    }),
  });
  await channelRegistry.load();
  const reportSettings = new ReportSettingsStore(repos.notificationCursors);
  const reports = new ReportScheduler({
    settings: reportSettings,
    registry: channelRegistry,
    facts: {
      digest: async (window, rule) => sampleDigestFacts(window.until, rule),
      anomaly: async (now) => sampleAnomalyFacts(now),
    },
    uow: new InMemoryUnitOfWork(repos),
    repos,
    outbox: { plan: () => [], kick: () => undefined },
    clock,
    ids: auth.ids,
    logger,
    hostZone: () => 'UTC',
  });
  const channels = new ChannelService({
    reports,
    cursors: repos.notificationCursors,
    hostZone: () => 'UTC',
    repos,
    uow: new InMemoryUnitOfWork(repos),
    registry: channelRegistry,
    renderers: CHANNEL_RENDERERS,
    links: createLocalLinkBuilder(() => 'http://127.0.0.1:9876'),
    clock,
    ids: auth.ids,
    logger,
    bus: events,
    env: (name) => CHANNEL_ENV[name],
    schedule: () => undefined,
    telegram: {
      botUsername: async () => 'bh_test_bot',
      waitForStart: async () => null,
    },
    discord: {
      bot: async () => ({
        applicationId: '100000000000000001',
        botId: '100000000000000001',
        username: 'bh_bot',
        guilds: [{ id: '200000000000000002', name: 'Home' }],
      }),
      channels: async () => [
        { id: '300000000000000003', name: 'browserhive', type: 'text', category: 'Alerts' },
      ],
      claim: async () => null,
    },
    connection: () => null,
  });
  const publicUrl = new PublicUrlChecker({
    publicUrl: undefined,
    localUrl: () => 'http://127.0.0.1:9876',
    instanceId: 'test-instance',
    probe: async () => ({ kind: 'error', detail: 'no network in tests' }),
    clock,
  });
  const templateRepos = { ...repos, operatorActions: vaultRepos.actions };
  const sitePacks = await createMemorySitePacks({
    repos: templateRepos,
    clock,
    ids: auth.ids,
    logger,
    bus,
  });
  // The registry client over an in-memory signed registry listing pack-a.test v2 (spec 13 §10).
  const testRegistry = signRegistry({
    now: clock.now(),
    versions: [{ pack: sitePack('pack-a.test', 2, { title: 'Site A v2' }), notes: 'Version 2.' }],
  });
  const registryFetcher = new MemoryFetcher(testRegistry.files);
  const sitePackClient = new SitePackRegistryClient({
    registry: sitePacks.registry,
    packsEnabled: true,
    updateCheck: true,
    autoUpdate: false,
    fetcher: registryFetcher,
    verifier: createRegistryVerifier(testRegistry.trustRoot),
    held: new MemoryHeldStore(),
    meta: repos.sitePackMeta,
    repos: templateRepos,
    binaryVersion: '0.3.0',
    sha256: sha256Hex,
    ids: auth.ids,
    clock,
    logger,
    bus,
    schedule: () => () => undefined,
  });
  await sitePackClient.start();
  const templateRuntime = new FakeTemplateRuntime();
  const templateFiles = new FakeTemplateFiles();
  const templateOps = new FakeTemplateHostOps();
  const templateRecording = new TemplateRecordingService({
    repos: templateRepos,
    uow: new InMemoryUnitOfWork(templateRepos),
    runtime: templateRuntime,
    ops: templateOps,
    ids: auth.ids,
    clock,
    logger,
  });
  const templateRefusals = new TemplateRefusals({
    queue: new InMemoryWriteQueue(templateRepos),
    repos: templateRepos,
    logger,
  });
  const templates = new TemplateService({
    refusals: templateRefusals,
    repos: templateRepos,
    uow: new InMemoryUnitOfWork(templateRepos),
    runtime: templateRuntime,
    ops: templateOps,
    geo: FAKE_TEMPLATE_GEO,
    files: templateFiles,
    packs: sitePacks.registry,
    degradations: new RecordingDegradations(),
    ids: auth.ids,
    clock,
    logger,
    config: {
      enabled: true,
      authMode: 'token',
      maxPagesPerHost: 40,
      defaults: {
        channel: 'chromium',
        stealth: 'standard',
        fingerprint: false,
        humanize: false,
        agentWindows: 'normal',
      },
    },
  });
  let opSeq = 0;
  const templateStore = new FakeTemplateStateStore();
  const templateState = new TemplateStateService({
    repos: templateRepos,
    store: templateStore,
    hostOf: () => templateOps.host,
    clock,
    logger,
    degradations: new RecordingDegradations(),
    bus: events,
    config: { checkpointIntervalMs: 900_000, versionsKeep: 10 },
  });
  const templateCommon = { ids: auth.ids, clock, logger, changed: () => undefined };
  const templateEdit = new TemplateEditService({
    repos: templateRepos,
    uow: new InMemoryUnitOfWork(templateRepos),
    runtime: templateRuntime,
    ops: templateOps,
    sessions,
    bus: events,
    packs: sitePacks.registry,
    ...templateCommon,
  });
  const templateActions = new TemplateActions({
    repos: templateRepos,
    runtime: templateRuntime,
    ops: templateOps,
    state: templateState,
    files: templateFiles,
    ...templateCommon,
  });
  const templateOperations = new TemplateOperations({
    repos: templateRepos,
    ops: templateOps,
    state: templateState,
    bus: events,
    ids: {
      eventId: () => auth.ids.eventId(),
      opaque: (n: number) => String(++opSeq).padStart(n, '0'),
    },
    clock,
    logger,
  });
  const services: HttpServices = {
    sessions,
    repos: { ...repos, operatorActions: vaultRepos.actions },
    analytics: new FakeAnalytics(repos),
    attention,
    vault,
    auth: authService,
    blocklist,
    notifications: fakeNotifications(repos.notifications),
    reports: new ReportService({
      repo: repos.notifications,
      settings: reportSettings,
      scheduler: reports,
      clock,
    }),
    preferences: fakePreferences(),
    logs,
    logLevel: { set: (spec) => spec },
    system: {
      facts: () => SYSTEM_FACTS,
      configView: () => configView(config.config, config.provenance),
    },
    systemStatus: { snapshot: async () => SYSTEM_INFO },
    health,
    files,
    desktop,
    sessionDirs,
    live,
    realtime: fakeRealtime(),
    idempotency,
    events,
    ids: auth.ids,
    traceViewerAvailable: true,
    channels,
    publicUrl,
    templates,
    templateRecording,
    templateEdit,
    templateActions,
    templateVersions: templateState,
    templateOperations,
    templateHealth: new FakeTemplateHealth(),
    sitePacks: sitePacks.registry,
    sitePackClient,
    templateSiteStops: new TemplateSiteStops({
      repos: templateRepos,
      ids: auth.ids,
      clock,
      logger,
      bus: events,
    }),
    templateRefusals,
    authStates,
  };
  if (options.seed !== false) await seedDataset(repos, vaultRepos, files, sessionDirs);
  const http: HttpApp = createHttpApp({
    config: { host: '127.0.0.1', port: 9876, admin: options.admin ?? true, authMode: 'token' },
    services,
    adminAuthenticator,
    mcpAuthenticator,
    mcp: async (_request, principal) => Response.json({ mcp: true, principal: principal.subject }),
    clock,
    ids: auth.ids,
    logger,
    version: '0.1.0',
    spa: options.spa ?? noAssets,
    traceViewer: noAssets,
    peerAddress: () => '127.0.0.1',
  });

  /** Sends a request to the app; `cookie` attaches the session, JSON `body` is serialized. */
  async function request(
    method: string,
    path: string,
    init: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { ...ORIGIN, ...init.headers };
    if (init.cookie !== undefined) headers['cookie'] = init.cookie;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    return http.app.request(`http://localhost${path}`, {
      method,
      headers,
      ...(init.body !== undefined && {
        body: typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
      }),
    });
  }

  /** Logs in and returns the cookie header value. */
  async function login(): Promise<string> {
    const response = await request('POST', '/api/v1/auth/login', { body: { password: PASSWORD } });
    const setCookie = response.headers.get('set-cookie') ?? '';
    const pair = setCookie.split(';')[0];
    if (response.status !== 200 || pair === undefined)
      throw new Error(`login failed: ${response.status}`);
    return pair;
  }

  return {
    http,
    request,
    login,
    clock,
    logger,
    bus,
    repos,
    vaultRepos,
    sessions,
    driver,
    broker,
    attention,
    backend,
    authKit: auth,
    authService,
    events,
    live,
    desktop,
    health,
    logs,
    blocklist,
    authStates,
    files,
    idempotency,
    sessionDirs,
    services,
    templates,
    templateRuntime,
    templateFiles,
    templateOps,
    templateStore,
    templateState,
    sitePacks,
    sitePackClient,
    testRegistry,
    registryFetcher,
  };
}

/** The kit type. */
export type HttpKit = Awaited<ReturnType<typeof createHttpKit>>;
