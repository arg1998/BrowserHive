/** @module domain/site-packs/client-version.test — the `min_client` check reads a pre-release 0.2.x source build as 0.3.0 and every release as itself; the bundled packs need 0.3.0 and load in this build (D44). */

import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { VERSION } from '../../version.ts';
import { SITE_PACKS_SINCE, sitePackClientVersion } from './client-version.ts';
import { loadPackBytes } from './load.ts';

const PACKS = resolve(import.meta.dir, '../../../../../registry/packs');

describe('sitePackClientVersion', () => {
  it('raises a version below 0.3.0 to 0.3.0 and keeps every other', () => {
    expect(SITE_PACKS_SINCE).toBe('0.3.0');
    expect(sitePackClientVersion('0.2.3')).toBe('0.3.0');
    expect(sitePackClientVersion('0.1.0')).toBe('0.3.0');
    expect(sitePackClientVersion('0.3.0')).toBe('0.3.0');
    expect(sitePackClientVersion('0.3.1')).toBe('0.3.1');
    expect(sitePackClientVersion('1.0.0')).toBe('1.0.0');
  });

  it('every bundled pack needs 0.3.0 and loads in this build', () => {
    const names = readdirSync(PACKS).filter((n) => n.endsWith('.json'));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const bytes = new Uint8Array(readFileSync(join(PACKS, name)));
      const pack = JSON.parse(new TextDecoder().decode(bytes)) as { min_client: string };
      expect(`${name} ${pack.min_client}`).toBe(`${name} 0.3.0`);
      const loaded = loadPackBytes(bytes, {
        origin: name,
        binaryVersion: sitePackClientVersion(VERSION),
        expectedId: name.slice(0, -'.json'.length),
      });
      expect(loaded.ok).toBe(true);
      // A 0.2.x binary that is not this code would not load them.
      const old = loadPackBytes(bytes, { origin: name, binaryVersion: '0.2.3', expectedId: null });
      expect(old.ok).toBe(false);
    }
  });
});
