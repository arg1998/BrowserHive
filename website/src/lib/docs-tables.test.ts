import { describe, expect, it } from 'bun:test';
import { createSatteriMarkdownProcessor } from '@astrojs/markdown-satteri';
import { columnKind, docsTables, PROSE_CHARS, TOKEN_CHARS } from './docs-tables.ts';

async function render(markdown: string): Promise<string> {
  const processor = await createSatteriMarkdownProcessor({
    hastPlugins: [docsTables],
    syntaxHighlight: false,
  } as Parameters<typeof createSatteriMarkdownProcessor>[0]);
  return (await processor.render(markdown)).code;
}

describe('columnKind', () => {
  it('keeps columns of single tokens on one line', () => {
    expect(columnKind(['`session_id`', 'string', 'yes', '—'])).toBe('nowrap');
    expect(columnKind(['/api/v1/auth/sessions/{id_prefix}'])).toBe('nowrap');
  });

  it('lets short phrases wrap normally', () => {
    expect(columnKind(['Session is dead', 'one of chromium, chrome, edge'])).toBe('auto');
    expect(columnKind(['x'.repeat(TOKEN_CHARS + 1)])).toBe('auto');
  });

  it('marks a column with a long cell as prose', () => {
    expect(columnKind(['yes', 'word '.repeat(PROSE_CHARS / 4)])).toBe('prose');
  });
});

describe('docsTables', () => {
  const table = [
    '| Name | Type | Notes |',
    '|---|---|---|',
    '| `session_id` | string | The id that launch_session returned, which stays the same for the whole session. |',
    '| `slug` | one of a, b | — |',
    '',
  ].join('\n');

  it('wraps the table in a frame and a scroller, so the table itself stays a table', async () => {
    const html = await render(table);
    expect(html).toStartWith('<div class="table-wrap"><div class="table-scroll"><table>');
    expect(html.trimEnd()).toEndWith('</table></div></div>');
  });

  it('classes every cell of a column by the column kind', async () => {
    const html = await render(table);
    expect(html).toContain('<td class="col-nowrap"><code>session_id</code></td>');
    expect(html).toContain('<td class="col-nowrap"><code>slug</code></td>');
    expect(html).toContain('<td>string</td>');
    expect(html).toContain('<td class="col-prose">—</td>');
  });

  it('leaves everything that is not a table alone', async () => {
    expect(await render('Plain *text*.\n')).toBe('<p>Plain <em>text</em>.</p>\n');
  });
});
