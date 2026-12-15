/** @module interface/http/middleware/body-limit.test — request bodies are capped while they are read, not after (spec 03 §2 middleware 6). */

import { describe, expect, it } from 'bun:test';
import { isAppError } from '../../../kernel/errors/app-error.ts';
import { readBodyWithin } from './body-limit.ts';

/** A body sent without `Content-Length` (chunked), counting how much of it was pulled. */
function streamingRequest(chunks: number, chunkBytes: number) {
  const state = { pulled: 0, cancelled: false };
  const chunk = new Uint8Array(chunkBytes).fill(0x61);
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= chunks) {
        controller.close();
        return;
      }
      sent += 1;
      state.pulled += chunkBytes;
      controller.enqueue(chunk);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  const request = new Request('http://127.0.0.1/api/v1/auth/login', {
    method: 'POST',
    body,
    // @ts-expect-error Bun and undici need `duplex` for a stream body.
    duplex: 'half',
  });
  return { request, state };
}

async function refusal(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('readBodyWithin', () => {
  it('returns a body within the limit', async () => {
    const { request } = streamingRequest(4, 1024);
    expect((await readBodyWithin(request, 64 * 1024)).length).toBe(4096);
  });

  it('refuses a declared Content-Length over the limit before reading', async () => {
    const request = new Request('http://127.0.0.1/x', {
      method: 'POST',
      body: 'x'.repeat(2048),
      headers: { 'content-length': '2048' },
    });
    const error = await refusal(readBodyWithin(request, 1024));
    expect(isAppError(error, 'PAYLOAD_TOO_LARGE')).toBe(true);
  });

  it('stops reading a chunked body once it passes the limit', async () => {
    // 64 MiB offered against a 64 KiB cap: at most one chunk past the limit is read.
    const { request, state } = streamingRequest(1024, 64 * 1024);
    const error = await refusal(readBodyWithin(request, 64 * 1024));
    expect(isAppError(error, 'PAYLOAD_TOO_LARGE')).toBe(true);
    expect(state.pulled).toBeLessThanOrEqual(3 * 64 * 1024);
    expect(state.cancelled).toBe(true);
  });
});
