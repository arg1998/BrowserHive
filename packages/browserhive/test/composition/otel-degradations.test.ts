/** @module test/composition/otel-degradations.test — OTLP exporter failures become one `OTEL_EXPORT_FAILED` row per signal, resolved only when every failing signal recovered (spec 10 §8). */

import { describe, expect, it } from 'bun:test';
import type { Degradation } from '@browserhive/core/runtime';
import {
  OTEL_EXPORT_FAILED,
  otelDegradationHandler,
} from '../../src/composition/phases/observability.ts';

function recorder() {
  const reports: Degradation[] = [];
  const recoveries: string[] = [];
  return {
    reports,
    recoveries,
    reporter: {
      report: (d: Degradation) => reports.push(d),
      recovered: (code: string) => recoveries.push(code),
    },
  };
}

const failing = (signal: 'traces' | 'metrics' | 'logs') => ({
  signal,
  consecutiveFailures: 5,
  error: new Error('connect ECONNREFUSED'),
  recovered: false,
});
const back = (signal: 'traces' | 'metrics' | 'logs') => ({
  signal,
  consecutiveFailures: 0,
  error: undefined,
  recovered: true,
});

describe('otelDegradationHandler', () => {
  it('reports one degradation per failing signal', () => {
    const r = recorder();
    const handle = otelDegradationHandler(r.reporter);
    handle(failing('traces'));
    handle(failing('logs'));
    expect(r.reports.map((d) => [d.code, d.details])).toEqual([
      [OTEL_EXPORT_FAILED, { signal: 'traces' }],
      [OTEL_EXPORT_FAILED, { signal: 'logs' }],
    ]);
  });

  it('keeps the degradation open while another signal is still failing', () => {
    const r = recorder();
    const handle = otelDegradationHandler(r.reporter);
    handle(failing('traces'));
    handle(failing('logs'));
    handle(back('traces'));
    expect(r.recoveries).toEqual([]);
    handle(back('logs'));
    expect(r.recoveries).toEqual([OTEL_EXPORT_FAILED]);
  });

  it('resolves at once when the only failing signal recovers', () => {
    const r = recorder();
    const handle = otelDegradationHandler(r.reporter);
    handle(failing('metrics'));
    handle(back('metrics'));
    expect(r.recoveries).toEqual([OTEL_EXPORT_FAILED]);
  });
});
