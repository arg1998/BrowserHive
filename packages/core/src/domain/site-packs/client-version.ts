/** @module domain/site-packs/client-version — the version a pack's `min_client`/`max_client` range is checked against (D44). Site packs first ship in 0.3.0, so the bundled packs need `min_client` `0.3.0`; until the release bumps the package version, a source or CI build of that code still reads `0.2.x`, and is checked as the 0.3.0 it is about to be. Every released build is at least 0.3.0, where this returns the version unchanged. */

import { compareSemver } from './refine.ts';

/** The first release with site packs (the bundled packs' `min_client`). */
export const SITE_PACKS_SINCE = '0.3.0';

/** `version`, or {@link SITE_PACKS_SINCE} when `version` is below it (a pre-release source build). */
export function sitePackClientVersion(version: string): string {
  return compareSemver(version, SITE_PACKS_SINCE) < 0 ? SITE_PACKS_SINCE : version;
}
