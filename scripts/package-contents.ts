/** @module scripts/package-contents — which tarball entries `package-check.ts` refuses: sources, tests, build info and real source maps (`*.js.map`, `*.css.map`, `*.d.ts.map`…), matched per entry so a pack id that merely contains `.map` (`packs/x.mapbox.com/…`) passes (D86). */

const SOURCE_MAP = /\.(?:[cm]?js|jsx|css|[cm]?ts|tsx)\.map$/;

/** Why an entry may not ship, or `null`. */
export function bannedEntry(entry: string): string | null {
  if (entry.startsWith('package/src/')) return 'package/src/';
  if (entry.startsWith('package/test/')) return 'package/test/';
  if (entry.endsWith('.tsbuildinfo')) return '.tsbuildinfo';
  if (SOURCE_MAP.test(entry)) return 'a source map';
  return null;
}

/** Every refused entry of a `tar -t` listing, with its reason. */
export function bannedEntries(listing: string): string[] {
  return listing
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .flatMap((line) => {
      const why = bannedEntry(line);
      return why === null ? [] : [`${line} (${why})`];
    });
}
