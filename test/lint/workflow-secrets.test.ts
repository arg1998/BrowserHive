/** @module test/lint/workflow-secrets — `REGISTRY_ONLINE_KEY` is read only by jobs in the `registry-signing` environment (the owner's approval) and by the weekly re-sign in `registry-timestamp` (no reviewer, D-90), whose only step that reads it runs `registry-sign.mjs resign`; content signing keeps the approval; and `ci.yml` keeps a canary job with no environment that fails when the secret is visible there (a repository-level secret by mistake; review #97 Info, D79). */

import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DIR = resolve(import.meta.dir, '../../.github/workflows');

interface Step {
  readonly env?: Record<string, string>;
  readonly run?: string;
  readonly uses?: string;
  readonly with?: Record<string, unknown>;
}

interface Job {
  readonly if?: string;
  readonly environment?: string | { readonly name?: string };
  readonly uses?: string;
  readonly with?: Record<string, unknown>;
  readonly steps?: readonly Step[];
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

  it('is read only by registry-sign (registry-signing) and registry-timestamp (the canary only tests emptiness)', () => {
    const readers: string[] = [];
    for (const file of files) {
      for (const [name, job] of Object.entries(jobsOf(file))) {
        if (!JSON.stringify(job).includes('secrets.REGISTRY_ONLINE_KEY')) continue;
        if (file === 'ci.yml' && name === 'secret-scope-canary') continue;
        readers.push(`${file}:${name}:${environmentOf(job) ?? '(none)'}`);
      }
    }
    expect(readers.sort()).toEqual([
      'website.yml:registry-sign:registry-signing',
      'website.yml:registry-timestamp:registry-timestamp',
    ]);
  });

  it('registry-timestamp hands the key to one step, which only re-signs (D-90)', () => {
    const job = jobsOf('website.yml')['registry-timestamp'];
    expect(job?.if?.replace(/\s+/g, ' ')).toContain("github.ref == 'refs/heads/main'");
    expect(job?.if).toContain('inputs.resign_only == true');
    expect(job?.if).toContain('inputs.sign != true');
    expect(job?.if).toContain("vars.REGISTRY_PUBLISH == 'true'");
    const readers = (job?.steps ?? []).filter((s) =>
      JSON.stringify(s).includes('secrets.REGISTRY_ONLINE_KEY'),
    );
    expect(readers).toHaveLength(1);
    expect(Object.keys(readers[0]?.env ?? {})).toEqual(['REGISTRY_ONLINE_KEY']);
    expect(readers[0]?.run?.trim()).toStartWith('node scripts/registry-sign.mjs resign ');
    // No dependency is installed in the job: node and the commit only.
    for (const step of job?.steps ?? []) {
      expect(step.run ?? '').not.toMatch(/\b(bun|npm|npx|bunx|pnpm|yarn)\b/);
      if (step.uses !== undefined) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it('content signing keeps the approval, and the weekly run is re-sign only', () => {
    const sign = jobsOf('website.yml')['registry-sign'];
    expect(environmentOf(sign ?? {})).toBe('registry-signing');
    expect(sign?.if).toContain('inputs.resign_only != true');
    const resign = jobsOf('registry-resign.yml')['resign'];
    expect(resign?.uses).toBe('./.github/workflows/website.yml');
    expect(resign?.with).toEqual({ resign_only: true });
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
