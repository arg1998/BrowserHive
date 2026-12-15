import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countTools } from './tool-count.ts';

describe('countTools', () => {
  it('counts the catalog rows and nothing else', () => {
    const page = [
      '| # | Tool | Pack |',
      '|---|---|---|',
      '| 1 | [`launch_session`](#launch_session) | Lifecycle |',
      '| 2 | [`close_session`](#close_session) | Lifecycle |',
      '',
      '| Name | Type |',
      '| `session_id` | string |',
    ].join('\n');
    expect(countTools(page)).toBe(2);
  });

  it('agrees with the count the generated tool reference states', () => {
    const page = readFileSync(join(import.meta.dir, '../../../docs/reference/tools.md'), 'utf8');
    const stated = Number(/^The (\d+) tools BrowserHive registers/m.exec(page)?.[1]);
    expect(stated).toBeGreaterThan(0);
    expect(countTools(page)).toBe(stated);
  });
});
