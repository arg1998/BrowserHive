/** @module interface/http/middleware/body-limit — middleware 6: request body size caps (spec 03 §2). */

import { AppError } from '../../../kernel/errors/app-error.ts';

/** Default body cap. */
export const DEFAULT_BODY_LIMIT_BYTES = 1024 * 1024;
/** `/auth/login` body cap. */
export const LOGIN_BODY_LIMIT_BYTES = 64 * 1024;
/** `/vault/import` body cap. */
export const IMPORT_BODY_LIMIT_BYTES = 16 * 1024 * 1024;

/**
 * Reads the request body as text within `limit` bytes. A declared `Content-Length` over the limit
 * fails before reading; a body without one (chunked) is read chunk by chunk and abandoned as soon
 * as it passes the limit, so an oversized upload is never buffered (before, a chunked body was read
 * whole, up to Bun's 128 MiB request cap, before the check). Throws 413 `PAYLOAD_TOO_LARGE`.
 */
export async function readBodyWithin(request: Request, limit: number): Promise<string> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > limit) throw tooLarge(limit);
  const body = request.body;
  if (body === null) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      // The 413 is the outcome either way: a cancel that fails (the peer already hung up) changes
      // nothing about the request, and its rejection must not replace the problem response.
      await reader.cancel().catch(() => undefined);
      throw tooLarge(limit);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function tooLarge(limit: number): AppError<'PAYLOAD_TOO_LARGE'> {
  return new AppError(
    'PAYLOAD_TOO_LARGE',
    { limit_bytes: limit },
    { publicMessage: `Request body exceeds ${limit} bytes.` },
  );
}
