/** @module app/templates/spans.test — the spans of spec 13 §11.7 recorded since the wrap-up (D83): `template.probe` per site probed (`browserhive.template_id`, `browserhive.site`, `browserhive.outcome`) and `site_pack.check` per registry check (`browserhive.outcome`, `browserhive.index_version`). */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { context as otelContext, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { CollectingLogger } from '../../../test/helpers/collecting-logger.ts';
import { FakeClock } from '../../../test/helpers/fake-clock.ts';
import { FakeProbeHosts } from '../../../test/helpers/fake-probe-hosts.ts';
import { FakeTemplateHost, fakeCookie } from '../../../test/helpers/fake-template-host.ts';
import { InMemoryRepositories } from '../../../test/helpers/in-memory-repos.ts';
import { RecordingEventBus } from '../../../test/helpers/recording-event-bus.ts';
import { createClientKit, signRegistry } from '../../../test/helpers/registry-client-kit.ts';
import { sitePack } from '../../../test/helpers/site-pack-kit.ts';
import { templateRecord, templateSiteRecord } from '../../../test/persistence/helpers.ts';
import type { DomainEvents } from '../events/catalog.ts';
import { GENERIC_PROBER } from './site-prober.ts';
import { TemplateHealthService } from './template-health.ts';

const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });

beforeAll(() => {
  otelContext.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(provider);
});

afterAll(async () => {
  await provider.shutdown();
  trace.disable();
  otelContext.disable();
});

beforeEach(() => exporter.reset());

function spansNamed(name: string) {
  return exporter.getFinishedSpans().filter((s) => s.name === name);
}

describe('template.probe', () => {
  it('one span per site probed, with the site and the outcome', async () => {
    const ID = templateRecord().templateId;
    const repos = new InMemoryRepositories();
    const hosts = new FakeProbeHosts();
    const host = new FakeTemplateHost(ID);
    hosts.running.set(ID, host);
    host.cookies = [fakeCookie('.site-a.test', 'sid')];
    await repos.templates.insert(templateRecord());
    await repos.templateSites.upsert(
      templateSiteRecord({ siteId: 'site-a.test', learnedCookieNames: ['sid'], addedAt: 1 }),
    );
    await repos.templateSites.upsert(
      templateSiteRecord({ siteId: 'site-b.test', learnedCookieNames: ['sid'], addedAt: 2 }),
    );
    const health = new TemplateHealthService({
      repos,
      hosts,
      clock: new FakeClock(),
      logger: new CollectingLogger(),
      bus: new RecordingEventBus<DomainEvents>(),
      changed: () => undefined,
      machine: 'studio-mac',
      probers: () => GENERIC_PROBER,
    });
    await health.probe(ID, { trigger: 'manual', start: 'never' });
    const spans = spansNamed('template.probe');
    expect(spans.map((s) => s.attributes)).toEqual([
      {
        'browserhive.template_id': ID,
        'browserhive.site': 'site-a.test',
        'browserhive.outcome': 'signed_in',
      },
      {
        'browserhive.template_id': ID,
        'browserhive.site': 'site-b.test',
        'browserhive.outcome': 'signed_out',
      },
    ]);
  });
});

describe('site_pack.check', () => {
  it('one span per check, with the outcome and the held index version', async () => {
    const now = Date.UTC(2026, 10, 22, 10);
    const registry = signRegistry({ now, versions: [{ pack: sitePack('pack-a.test', 2) }] });
    const kit = await createClientKit({ registry, clock: new FakeClock(now), autoUpdate: false });
    await kit.client.check();
    await kit.client.check();
    const spans = spansNamed('site_pack.check');
    expect(spans).toHaveLength(2);
    expect(spans[0]?.attributes).toEqual({
      'browserhive.outcome': 'updated',
      'browserhive.index_version': 10,
    });
    expect(spans[1]?.attributes['browserhive.outcome']).toBe('not_modified');
  });
});
