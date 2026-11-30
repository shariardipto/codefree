// SPDX-License-Identifier: Apache-2.0
// The discovery file, the quota check and the workflows.
import { readdirSync, readFileSync } from 'node:fs';
import { DEFAULT_ENDPOINTS, parseEndpoints } from '@codefree/shared';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { evaluate, FREE_LIMITS, usageFrom } from '../monitor/quota.js';

const repo = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repo), 'utf8');

describe('ops/endpoints.json', () => {
  it('is a valid discovery file that agrees with the built-in defaults (R10)', () => {
    const file = parseEndpoints(JSON.parse(read('ops/endpoints.json')));
    expect(file).not.toBeNull();
    expect(file).toMatchObject({
      api: DEFAULT_ENDPOINTS.api,
      catalog: DEFAULT_ENDPOINTS.catalog,
      catalog_mirror: DEFAULT_ENDPOINTS.catalog_mirror,
      notice: null,
    });
  });
});

describe('quota-watch', () => {
  const answer = (workers: number, rowsWritten: number) => ({
    data: {
      viewer: {
        accounts: [
          {
            workers: [{ sum: { requests: workers / 2 } }, { sum: { requests: workers / 2 } }],
            d1: [{ sum: { rowsRead: 1000, rowsWritten } }],
            storage: [{ max: { databaseSizeBytes: 1024 } }, { max: { databaseSizeBytes: 4096 } }],
            durableObjects: [],
          },
        ],
      },
    },
  });

  it('adds up the groups and keeps unknown parts unknown', () => {
    expect(usageFrom(answer(10_000, 10))).toEqual({
      workerRequests: 10_000,
      d1RowsRead: 1000,
      d1RowsWritten: 10,
      d1StorageBytes: 4096,
      durableObjectRequests: 0,
    });
    expect(usageFrom({ errors: [{ message: 'denied' }] })).toEqual({});
  });

  it('alerts at 70% of a free limit', () => {
    expect(evaluate(usageFrom(answer(69_000, 10))).alert).toBe(false);
    const high = evaluate(usageFrom(answer(10_000, FREE_LIMITS.d1RowsWritten * 0.7)));
    expect(high.alert).toBe(true);
    expect(high.lines.find((l) => l.startsWith('| D1 rows written'))).toContain('70% ⚠️');
    const unknown = evaluate({}, ['field not found']);
    expect(unknown.alert).toBe(false);
    expect(unknown.lines.join('\n')).toContain("Couldn't read part of the analytics: field not found");
  });
});

describe('workflows', () => {
  const dir = new URL('.github/workflows/', repo);
  const files = readdirSync(dir).filter((f) => f.endsWith('.yml'));
  const workflows = Object.fromEntries(
    files.map((f) => [f, parse(readFileSync(new URL(f, dir), 'utf8')) as Record<string, unknown>]),
  );

  it('has every workflow doc/09 lists', () => {
    expect(files.sort()).toEqual([
      'catalog.yml',
      'ci.yml',
      'deploy.yml',
      'quota-watch.yml',
      'release.yml',
      'tool-probe.yml',
      'uptime.yml',
    ]);
  });

  it('gives each one only the permissions it needs', () => {
    expect(workflows['ci.yml']?.permissions).toEqual({ contents: 'read' });
    expect(workflows['deploy.yml']?.permissions).toEqual({ contents: 'read' });
    expect(workflows['uptime.yml']?.permissions).toEqual({ contents: 'read', issues: 'write' });
    expect(workflows['quota-watch.yml']?.permissions).toEqual({ contents: 'read', issues: 'write' });
    expect(workflows['catalog.yml']?.permissions).toEqual({ contents: 'write' });
    expect(workflows['release.yml']?.permissions).toEqual({ contents: 'read' });
    expect(workflows['tool-probe.yml']?.permissions).toEqual({ contents: 'write' });
  });

  it('publishes a release only from a tag, and never on a dry run', () => {
    const release = workflows['release.yml'] as {
      on: { push: { tags: string[] }; workflow_dispatch: { inputs: { dry_run: { default: boolean } } } };
      jobs: Record<string, { if?: string; permissions?: Record<string, string> }>;
    };
    expect(release.on.push.tags).toEqual(['v*']);
    expect(release.on.workflow_dispatch.inputs.dry_run.default).toBe(true);
    for (const job of ['publish', 'winget']) {
      expect(release.jobs[job]?.if).toBe(
        "github.ref_type == 'tag' && !(github.event_name == 'workflow_dispatch' && inputs.dry_run)",
      );
    }
    expect(release.jobs.build?.permissions).toEqual({
      contents: 'read',
      'id-token': 'write',
      attestations: 'write',
      actions: 'read', // SignPath downloads the unsigned artifact
    });
  });

  it('deploys only after CI passes on main', () => {
    const deploy = workflows['deploy.yml'] as {
      on: { workflow_run: unknown };
      jobs: { deploy: { if: string } };
    };
    expect(deploy.on.workflow_run).toEqual({ workflows: ['ci'], types: ['completed'], branches: ['main'] });
    expect(deploy.jobs.deploy.if).toContain("github.event.workflow_run.conclusion == 'success'");
  });

  it('keeps the signing key in the catalog signing step only', () => {
    for (const [file, text] of files.map((f) => [f, readFileSync(new URL(f, dir), 'utf8')] as const)) {
      const uses = text.split('\n').filter((l) => l.includes('secrets.CATALOG_SIGNING_KEY')).length;
      expect(uses, file).toBe(file === 'catalog.yml' ? 1 : 0);
    }
  });

  it('has a backup workflow for the private repo that encrypts before anything is stored', () => {
    const text = read('ops/backup/backup.yml');
    const backup = parse(text) as { permissions: unknown };
    expect(backup.permissions).toEqual({ contents: 'write' });
    expect(text.indexOf('age -r')).toBeLessThan(text.indexOf('gh release create'));
    expect(text).toContain('shred -u codefree.sql.gz');
  });
});
