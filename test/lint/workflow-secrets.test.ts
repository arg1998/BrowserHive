/** @module test/lint/workflow-secrets — `REGISTRY_ONLINE_KEY` is read only by jobs in the `registry-signing` environment, and `ci.yml` keeps a canary job with no environment that fails when the secret is visible there (a repository-level secret by mistake; review #97 Info, D79). */

import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DIR = resolve(import.meta.dir, '../../.github/workflows');

interface Job {
  readonly environment?: string | { readonly name?: string };
  readonly steps?: readonly { readonly env?: Record<string, string>; readonly run?: string }[];
}

function jobsOf(file: string): Record<string, Job> {
  const doc = Bun.YAML.parse(readFileSync(join(DIR, file), 'utf8')) as {
    jobs?: Record<string, Job>;
  };
  return doc.jobs ?? {};
}

function environmentOf(job: Job): string | undefined {
  return typeof job.environment === 'string' ? job.environment : job.environment?.name;
}

describe('REGISTRY_ONLINE_KEY scope', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.yml'));

  it('is read only inside the registry-signing environment (the canary only tests emptiness)', () => {
    const readers: string[] = [];
    for (const file of files) {
      for (const [name, job] of Object.entries(jobsOf(file))) {
        if (!JSON.stringify(job).includes('secrets.REGISTRY_ONLINE_KEY')) continue;
        if (file === 'ci.yml' && name === 'secret-scope-canary') continue;
        readers.push(`${file}:${name}:${environmentOf(job) ?? '(none)'}`);
      }
    }
    expect(readers.length).toBeGreaterThan(0);
    for (const reader of readers) expect(reader).toEndWith(':registry-signing');
  });

  it('ci.yml keeps the canary: no environment, fails when the secret is non-empty', () => {
    const canary = jobsOf('ci.yml')['secret-scope-canary'];
    expect(canary).toBeDefined();
    expect(canary?.environment).toBeUndefined();
    const step = canary?.steps?.[0];
    expect(step?.env?.['VISIBLE']?.replace(/\s+/g, '')).toBe(
      `$\{{secrets.REGISTRY_ONLINE_KEY!=''}}`,
    );
    expect(step?.run).toContain('exit 1');
  });
});
