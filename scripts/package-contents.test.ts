/** @module scripts/package-contents.test — the tarball ban list matches real source maps only (D86). */
import { describe, expect, it } from 'bun:test';
import { bannedEntries, bannedEntry } from './package-contents.ts';

describe('bannedEntry', () => {
  it('refuses sources, tests, build info and source maps', () => {
    expect(bannedEntry('package/src/index.ts')).toBe('package/src/');
    expect(bannedEntry('package/test/a.test.ts')).toBe('package/test/');
    expect(bannedEntry('package/tsconfig.tsbuildinfo')).toBe('.tsbuildinfo');
    for (const map of [
      'package/dist/index.js.map',
      'package/dist/bin.mjs.map',
      'package/dist/index.d.ts.map',
      'package/dist/dashboard/assets/app.css.map',
    ]) {
      expect(bannedEntry(map)).toBe('a source map');
    }
  });

  it('accepts a pack id that contains .map (packs/x.mapbox.com/…)', () => {
    expect(bannedEntry('package/dist/site-packs/packs/x.mapbox.com.json')).toBeNull();
    expect(
      bannedEntry('package/dist/site-packs/registry/v1/packs/a.map.example/ab.json'),
    ).toBeNull();
    expect(bannedEntry('package/dist/index.js')).toBeNull();
  });

  it('lists every refused entry of a listing', () => {
    expect(bannedEntries('package/dist/index.js\npackage/dist/index.js.map\n\n')).toEqual([
      'package/dist/index.js.map (a source map)',
    ]);
  });
});
