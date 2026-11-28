/** @module composition/site-packs — the site-pack registry (spec 13 §9.6, §10.5, §10.9): the bundled snapshot (`dist/site-packs` next to the bundled package, else `registry/packs` when running from source), the local folder (`sitePacksDir`, default `<dataDir>/site-packs/local`) and the approved-copy cache (`<dataDir>/site-packs/cache`, D-67). Loaded once at boot; `POST /site-packs/reload` reloads. */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServerConfig } from '@browserhive/contracts/config';
import type { Repositories, UnitOfWork } from '@browserhive/core/ports/persistence/index';
import type { SitePacksTrustRoot } from '@browserhive/core/ports/site-packs';
import type { DomainEvents, EventBus } from '@browserhive/core/runtime';
import {
  type Clock,
  type DegradationReporter,
  type IdGenerator,
  type Logger,
  serializeError,
} from '@browserhive/core/runtime';
import {
  BundledPackSource,
  createLocalPackWriter,
  createSitePackCache,
  LocalPackSource,
  SitePackRegistry,
  sitePackClientVersion,
} from '@browserhive/core/server';

/** How far up from this module the search for the bundled packs walks. */
const MAX_DEPTH = 6;

/**
 * The bundled packs: `<…>/site-packs` holding `index.json` (a build: `dist/site-packs`), else the
 * repository's `registry/packs` (a source run). `undefined` when neither exists (no bundled packs).
 */
export function resolveBundledPacksDir(
  fromUrl: string = import.meta.url,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  let dir = dirname(fileURLToPath(fromUrl));
  for (let depth = 0; depth <= MAX_DEPTH; depth += 1) {
    const built = join(dir, 'site-packs');
    if (exists(join(built, 'index.json'))) return built;
    const source = join(dir, 'registry', 'packs');
    if (exists(source)) return source;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/** `<dataDir>/site-packs`. */
export function sitePacksRootOf(dataDir: string): string {
  return join(dataDir, 'site-packs');
}

/** The local folder: `sitePacksDir`, else `<dataDir>/site-packs/local`. */
export function localPacksDirOf(config: Pick<ServerConfig, 'dataDir' | 'sitePacksDir'>): string {
  return config.sitePacksDir ?? join(sitePacksRootOf(config.dataDir), 'local');
}

/** Inputs of {@link buildSitePacks}. */
export interface SitePacksInput {
  readonly config: Readonly<ServerConfig>;
  /** This release (`VERSION`). */
  readonly release: string;
  readonly uow: UnitOfWork;
  readonly repos: Repositories;
  readonly clock: Clock;
  readonly ids: Pick<IdGenerator, 'eventId'>;
  readonly logger: Logger;
  readonly bus: EventBus<DomainEvents>;
  /** `SITE_PACKS_STATE_CORRUPT`, `SITE_PACKS_LOAD_FAILED` (review #83 C-M5). */
  readonly degradations?: DegradationReporter;
  /** Overrides the bundled folder (tests). */
  readonly bundledDir?: string;
  /**
   * The registry root keys (spec 13 §10.2): the testing seam's test root, else (absent) the keys
   * pinned in this binary. The registry client verifies with it (T4b).
   */
  readonly trustRoot?: SitePacksTrustRoot | undefined;
}

/** Builds and loads the registry. A failed load never stops the server (nothing applies then). */
export async function buildSitePacks(input: SitePacksInput): Promise<SitePackRegistry> {
  const { config } = input;
  const bundledDir =
    input.bundledDir ??
    resolveBundledPacksDir() ??
    join(sitePacksRootOf(config.dataDir), 'no-bundled-packs');
  const localDir = localPacksDirOf(config);
  // `min_client`/`max_client` are checked against this (a 0.2.x source build reads as 0.3.0, D44).
  const binaryVersion = sitePackClientVersion(input.release);
  const registry = new SitePackRegistry({
    enabled: config.sitePacks,
    bundled: new BundledPackSource({ dir: bundledDir, release: input.release, binaryVersion }),
    local: new LocalPackSource({ dir: localDir, binaryVersion }),
    cache: createSitePackCache(join(sitePacksRootOf(config.dataDir), 'cache')),
    localWriter: createLocalPackWriter(localDir),
    uow: input.uow,
    repos: input.repos,
    binaryVersion,
    ids: input.ids,
    clock: input.clock,
    logger: input.logger,
    bus: input.bus,
    ...(input.degradations !== undefined && { degradations: input.degradations }),
  });
  try {
    await registry.reload();
    input.degradations?.recovered(LOAD_FAILED);
  } catch (err) {
    // Visible, not only a log line: no pack applies until a reload succeeds (review #83 C-M5).
    input.logger.warn('site packs not loaded', { err: serializeError(err) });
    input.degradations?.report({
      code: LOAD_FAILED,
      severity: 'warn',
      message: 'Site packs could not be loaded; no pack applies until a reload succeeds.',
      details: { reason: serializeError(err).message },
    });
  }
  return registry;
}

/** The degradation of a failed boot load. */
const LOAD_FAILED = 'SITE_PACKS_LOAD_FAILED';

/**
 * Keeps the registry's `used_by` (automatic Follow) current: template and site changes re-read it;
 * a pack decision publishes `template.changed` for the templates using the pack.
 */
export function wireSitePackUsage(
  registry: SitePackRegistry,
  bus: EventBus<DomainEvents>,
  logger: Logger,
  changed: (templateId: string) => void,
): void {
  registry.attachTemplateChanged(changed);
  const refresh = () => {
    registry
      .refreshUsage()
      .catch((err: unknown) => logger.warn('pack usage failed', { err: serializeError(err) }));
  };
  bus.subscribe('template.changed', refresh);
  bus.subscribe('template.removed', refresh);
}
