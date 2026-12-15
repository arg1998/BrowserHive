/** @module website/lib/tool-count — the number of MCP tools, read from the generated tool reference. */

/**
 * Counts the rows of the Catalog table in `docs/reference/tools.md` (`| 1 | [\`launch_session\`](…) |`).
 * That page is generated from the tool contracts, so the landing page cannot drift from the release.
 */
export function countTools(toolsReference: string): number {
  return toolsReference.split('\n').filter((line) => /^\| \d+ \| \[`[a-z_]+`\]/.test(line)).length;
}
