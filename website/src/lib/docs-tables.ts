/**
 * Markdown (Sätteri hast) plugin for tables in the docs.
 *
 * Starlight makes `<table>` itself the scroll container (`display: block; overflow: auto`). The rows then
 * live in an anonymous table box that shrinks to its content, so most tables stopped short of their own
 * frame and every table on a page got different column widths. Instead each table is wrapped in
 * `div.table-wrap` (the frame) > `div.table-scroll` (scrolls sideways), and the table stays a real
 * table at full width (see styles/docs.css).
 *
 * Columns are classed by content so wide tables stay readable when they have to scroll. A column whose
 * cells are all single tokens (identifiers, types, paths) is `col-nowrap`, so they never break
 * mid-identifier; a column with a long sentence is `col-prose` and gets a minimum width, so it
 * cannot collapse to one word per line. Anything in between wraps as usual.
 *
 * At runtime (components/MarkdownContent.astro) a frame whose table scrolls gets `table-wide`, which
 * gives prose a wider minimum so its rows stay a few lines tall rather than one word per line, and
 * `data-more-start` / `data-more-end`, which fade the edge that has more table behind it.
 */

/** Minimal hast shapes; only what this plugin reads and writes. */
interface HastText {
  type: 'text';
  value: string;
}
interface HastElement {
  type: 'element';
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
}
interface HastParent {
  type: string;
  children: HastNode[];
}
type HastNode = HastText | HastElement | HastParent | { type: string };

/** A single token (no spaces) up to this long is kept on one line. */
export const TOKEN_CHARS = 40;
/** A cell longer than this makes its column prose. */
export const PROSE_CHARS = 60;

export type ColumnKind = 'nowrap' | 'prose' | 'auto';

/** Kind of a column from the text of its body cells. */
export function columnKind(cells: readonly string[]): ColumnKind {
  const texts = cells.map((t) => t.trim().replace(/\s+/g, ' '));
  if (texts.some((t) => t.length > PROSE_CHARS)) return 'prose';
  const token = (t: string) => !t.includes(' ') && t.length <= TOKEN_CHARS;
  return texts.every(token) ? 'nowrap' : 'auto';
}

const isElement = (node: HastNode, tagName?: string): node is HastElement =>
  node.type === 'element' && (tagName === undefined || (node as HastElement).tagName === tagName);

const childrenOf = (node: HastNode): HastNode[] =>
  'children' in node && Array.isArray(node.children) ? node.children : [];

function textOf(node: HastNode): string {
  if (node.type === 'text') return (node as HastText).value;
  return childrenOf(node).map(textOf).join('');
}

function rowsOf(table: HastElement): HastElement[] {
  const rows: HastElement[] = [];
  for (const section of table.children) {
    if (isElement(section, 'tr')) rows.push(section);
    else if (isElement(section) && ['thead', 'tbody', 'tfoot'].includes(section.tagName)) {
      for (const row of section.children) if (isElement(row, 'tr')) rows.push(row);
    }
  }
  return rows;
}

const cellsOf = (row: HastElement): HastElement[] =>
  row.children.filter((c): c is HastElement => isElement(c, 'td') || isElement(c, 'th'));

function addClass(el: HastElement, name: string): void {
  const props = el.properties ?? {};
  const current = props.className;
  const list = Array.isArray(current) ? current.map(String) : current ? [String(current)] : [];
  if (!list.includes(name)) list.push(name);
  props.className = list;
  el.properties = props;
}

/** Adds `col-nowrap` or `col-prose` to every cell of `table`, by its column's kind. */
export function classifyColumns(table: HastElement): void {
  const rows = rowsOf(table);
  const columns: string[][] = [];
  for (const row of rows) {
    cellsOf(row).forEach((cell, i) => {
      if (cell.tagName !== 'td') return;
      const column = columns[i] ?? [];
      column.push(textOf(cell));
      columns[i] = column;
    });
  }
  const kinds = Array.from(columns, (texts) => columnKind(texts ?? []));
  for (const row of rows) {
    cellsOf(row).forEach((cell, i) => {
      const kind = kinds[i] ?? 'auto';
      if (kind !== 'auto') addClass(cell, `col-${kind}`);
    });
  }
}

/** Copies a table (the visitor gets a read-only node), classes its cells and wraps it in the frame. */
export function wrapTable(table: Readonly<HastElement>): HastElement {
  const copy = JSON.parse(JSON.stringify(table)) as HastElement;
  classifyColumns(copy);
  const div = (className: string, children: HastNode[]): HastElement => ({
    type: 'element',
    tagName: 'div',
    properties: { className: [className] },
    children,
  });
  return div('table-wrap', [div('table-scroll', [copy])]);
}

/** The slice of Sätteri's hast visitor context this plugin uses. */
interface VisitorContext {
  replaceNode(node: unknown, newNode: unknown): void;
}

/** Sätteri hast plugin: `satteri({ hastPlugins: [docsTables] })` in astro.config.mjs. */
export const docsTables = {
  name: 'browserhive-docs-tables',
  element: {
    filter: ['table'],
    visit(node: Readonly<HastElement>, ctx: VisitorContext): void {
      ctx.replaceNode(node, wrapTable(node));
    },
  },
};
