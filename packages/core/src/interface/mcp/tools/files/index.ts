/** @module interface/mcp/tools/files — upload_file (uploads sandbox), download_file (managed downloads dir). */

import { isAppError } from '../../../../kernel/errors/app-error.ts';
import { requireSession } from '../../context.ts';
import { defineTool, json, type ToolPack } from '../../definition.ts';
import { sandboxPath, sessionOwnership } from '../../policies.ts';
import { resolveUploadPath } from '../../sandbox.ts';
import { classifyFailure, firstLine, pageOf, registryError } from '../shared.ts';
import { saveDownload } from './capture.ts';

/** `upload_file`: every path must resolve under `<data-dir>/uploads/` before the page is touched. */
export const uploadFile = defineTool('upload_file', {
  policies: [sessionOwnership, sandboxPath('paths', 'upload')],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    const dataDir = ctx.services.runtime.dataDir;
    const resolved = await Promise.all(args.paths.map((p) => resolveUploadPath(dataDir, p)));
    try {
      await page.setInputFiles(args.selector, resolved, { timeout: args.timeout });
    } catch (err) {
      if (isAppError(err)) throw err;
      const classified = classifyFailure(ctx, err, {
        selector: args.selector,
        timeoutMs: args.timeout,
        sessionId: session.id,
      });
      if (classified !== null && classified.code !== 'ELEMENT_NOT_ACTIONABLE') throw classified;
      throw registryError('UPLOAD_FAILED', { reason: firstLine(err) }, err);
    }
    return json({ session_id: session.id, selector: args.selector, ok: true as const });
  },
});

/**
 * `download_file`: the download listener is armed before the click; `save_as` is a basename. A
 * click that fails is the reason reported: both waits share the timeout, so with a trigger that
 * matches nothing the download wait often timed out first and hid why no download started.
 */
export const downloadFile = defineTool('download_file', {
  policies: [sessionOwnership],
  async handler(ctx, args) {
    const session = requireSession(ctx);
    const page = pageOf(ctx, session, args.tab_id);
    try {
      const downloading = page.waitForEvent('download', { timeout: args.timeout });
      // Observed here so a failed click below leaves no unhandled rejection; awaited after it.
      downloading.catch(() => undefined);
      try {
        await page.click(args.trigger_selector, { timeout: args.timeout });
      } catch (err) {
        if (isAppError(err)) throw err;
        const reason = `could not click ${JSON.stringify(args.trigger_selector)}: ${firstLine(err)}`;
        throw registryError('DOWNLOAD_FAILED', { reason }, err);
      }
      const download = await downloading;
      const saved = await saveDownload(ctx, session.id, download, args.save_as);
      return json({ session_id: session.id, ...saved });
    } catch (err) {
      if (isAppError(err)) throw err;
      throw registryError('DOWNLOAD_FAILED', { reason: firstLine(err) }, err);
    }
  },
});

/** The files pack. */
export const filesPack: ToolPack = { id: 'files', tools: [uploadFile, downloadFile] };
