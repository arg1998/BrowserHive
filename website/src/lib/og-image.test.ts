import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OG_COLORS } from './og-image.ts';

/** The dark theme block of theme.css (the first `--hive-*` definitions), as variable → value. */
function darkTheme(): Map<string, string> {
  const css = readFileSync(join(import.meta.dir, '../styles/theme.css'), 'utf8');
  const vars = new Map<string, string>();
  for (const [, name = '', value = ''] of css.matchAll(
    /--hive-([a-z0-9-]+):\s*(#[0-9a-f]{6});/gi,
  )) {
    if (!vars.has(name)) vars.set(name, value.toLowerCase());
  }
  return vars;
}

describe('OG image colours', () => {
  it('match the dark theme, so a contrast fix there reaches the social cards', () => {
    const theme = darkTheme();
    const pairs = [
      ['bg', 'bg'],
      ['muted', 'muted'],
      ['dim', 'dim'],
      ['blue', 'blue'],
      ['honey', 'honey'],
      ['honeyText', 'honey-text'],
    ] as const;
    expect(pairs.map(([key]) => [key, OG_COLORS[key]])).toEqual(
      pairs.map(([key, variable]) => [key, theme.get(variable) ?? `--hive-${variable} missing`]),
    );
  });
});
