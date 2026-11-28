/** @module app/templates/spans — the spans of spec 13 §11.7 the app layer records (`template.checkpoint`, `template.restore` since T1b; `template.probe` and `site_pack.check` since the wrap-up, D83), on the global tracer like the other app-layer spans. */

import { SpanStatusCode, trace } from '@opentelemetry/api';

/** Runs `fn` inside a span named `name`; an error marks the span and is rethrown. */
export async function inTemplateSpan<T>(
  name: 'template.checkpoint' | 'template.restore' | 'template.probe' | 'site_pack.check',
  attributes: Readonly<Record<string, string | number>>,
  fn: () => Promise<T>,
  outcome?: (value: T) => Readonly<Record<string, string | number>>,
): Promise<T> {
  return await trace
    .getTracer('browserhive')
    .startActiveSpan(name, { attributes: { ...attributes } }, async (span) => {
      try {
        const value = await fn();
        if (outcome !== undefined) span.setAttributes({ ...outcome(value) });
        return value;
      } catch (err) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw err;
      } finally {
        span.end();
      }
    });
}
