// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from 'node:fs';
import { buildHttpRequest, type ProviderEndpoint, QUIRK_NAMES } from '@codefree/adapters';
import { FORMAT_IDS } from '@codefree/canonical';
import Ajv2020Module from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import mcpSchema from '../schema/mcp.schema.json' with { type: 'json' };
import providerSchema from '../schema/provider.schema.json' with { type: 'json' };
import toolSchema from '../schema/tool.schema.json' with { type: 'json' };
// @ts-expect-error: a plain .mjs build script without types.
import { buildDirectory, buildMcp, buildTools } from '../scripts/build-directory.mjs';

// CJS interop: both packages ship `module.exports.default`.
const Ajv2020 = (Ajv2020Module as unknown as { default?: typeof Ajv2020Module }).default ?? Ajv2020Module;
const addFormats =
  (addFormatsModule as unknown as { default?: typeof addFormatsModule }).default ?? addFormatsModule;

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateProvider = ajv.compile(providerSchema);

interface Manifest {
  id: string;
  protocol: ProviderEndpoint['protocol'];
  base_url: string;
  base_url_params?: string[];
  local?: boolean;
  auth: { type: string; name?: string };
  quirks?: string[];
}

const dir = new URL('../providers/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.yaml'));
const manifests = files.map((file) => ({
  file,
  data: parse(readFileSync(new URL(file, dir), 'utf8')) as Manifest,
}));

describe('provider manifests', () => {
  it('has about 60 providers (doc/11-roadmap.md, Phase 1) with unique ids', () => {
    expect(manifests.length).toBeGreaterThanOrEqual(60);
    expect(new Set(manifests.map((m) => m.data.id)).size).toBe(manifests.length);
  });

  for (const { file, data } of manifests) {
    it(`${file} is valid`, () => {
      expect(validateProvider(data), ajv.errorsText(validateProvider.errors)).toBe(true);
      expect(file).toBe(`${data.id}.yaml`);

      const isHttp = data.base_url.startsWith('http://');
      expect(isHttp, 'http:// is only allowed for local servers').toBe(data.local === true);
      if (data.local) expect(data.auth.type).toBe('none');

      // A placeholder may appear more than once (Vertex AI's {location}); each is listed once.
      const placeholders = [...new Set([...data.base_url.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]))];
      expect(placeholders.sort()).toEqual([...(data.base_url_params ?? [])].sort());

      // Every manifest must turn into a request the adapters can build.
      const baseUrl = data.base_url.replace(/\{([a-z_]+)\}/g, 'test-param');
      const auth = (
        data.auth.type === 'header' || data.auth.type === 'query'
          ? { type: data.auth.type, name: data.auth.name ?? '' }
          : { type: data.auth.type === 'none' ? 'none' : 'bearer' }
      ) as ProviderEndpoint['auth'];
      const request = buildHttpRequest(
        { protocol: data.protocol, baseUrl, auth, quirks: (data.quirks ?? []) as ProviderEndpoint['quirks'] },
        {
          model: 'm',
          system: [],
          messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
          stream: false,
        },
        { apiKey: 'test-key' },
      );
      expect(request.method).toBe('POST');
    });
  }
});

interface McpManifest {
  id: string;
  command: string;
  args: string[];
  env?: Array<{ name: string }>;
}

describe('MCP server manifests (P4-02)', () => {
  const validateMcp = ajv.compile(mcpSchema);
  const mcpDir = new URL('../mcp/', import.meta.url);
  const servers = readdirSync(mcpDir)
    .filter((f) => f.endsWith('.yaml'))
    .map((file) => ({ file, data: parse(readFileSync(new URL(file, mcpDir), 'utf8')) as McpManifest }));

  it('has about 10 servers with unique ids', () => {
    expect(servers.length).toBeGreaterThanOrEqual(10);
    expect(new Set(servers.map((s) => s.data.id)).size).toBe(servers.length);
  });

  for (const { file, data } of servers) {
    it(`${file} is valid, and \`codefree mcp add\` would take it`, () => {
      expect(validateMcp(data), ajv.errorsText(validateMcp.errors)).toBe(true);
      expect(file).toBe(`${data.id}.yaml`);
      // The rules of apps/cli/src/mcp/config.ts: the id is a server name, and nothing names a path on one machine.
      expect(data.id).not.toBe('codefree');
      for (const value of data.args) expect(value, value).not.toMatch(/(^|=)(\/|~|[A-Za-z]:[\\/]|\\\\)/);
      expect(new Set((data.env ?? []).map((e) => e.name)).size).toBe((data.env ?? []).length);
    });
  }

  it('rejects a manifest that names a path or carries an env value', () => {
    const bad = {
      id: 'files',
      name: 'Files',
      description: 'x',
      homepage: 'http://example.com',
      license: 'MIT',
      command: '/usr/bin/files',
      args: [],
      env: [{ name: 'TOKEN', description: 'x', value: 'secret' }],
    };
    expect(validateMcp(bad)).toBe(false);
    const paths = (validateMcp.errors ?? []).map((e) => e.instancePath);
    expect(paths).toEqual(expect.arrayContaining(['/homepage', '/command', '/env/0']));
  });

  it('matches the generated directory (run `pnpm --filter @codefree/registry build:directory`)', () => {
    const committed = readFileSync(new URL('../generated/mcp.ts', import.meta.url), 'utf8');
    expect(committed).toBe(buildMcp());
  });
});

describe('schemas stay in step with the code', () => {
  it('quirk names match @codefree/adapters', () => {
    expect([...providerSchema.properties.quirks.items.enum].sort()).toEqual([...QUIRK_NAMES].sort());
  });

  it('protocols match @codefree/canonical', () => {
    expect([...providerSchema.properties.protocol.enum].sort()).toEqual([...FORMAT_IDS].sort());
    expect([...toolSchema.properties.protocol.enum].sort()).toEqual([...FORMAT_IDS].sort());
  });

  it('the tool schema compiles', () => {
    expect(() => ajv.compile(toolSchema)).not.toThrow();
  });

  it('rejects a bad manifest', () => {
    const bad = {
      id: 'Bad Id',
      name: 'x',
      protocol: 'grpc',
      base_url: 'ftp://x/',
      auth: { type: 'header' },
      discovery: { type: 'none' },
      status: 'unverified',
    };
    expect(validateProvider(bad)).toBe(false);
    const paths = (validateProvider.errors ?? []).map((e) => e.instancePath);
    expect(paths).toEqual(expect.arrayContaining(['/id', '/protocol', '/base_url', '/auth']));
  });
});

describe('generated provider directory', () => {
  it('matches providers/*.yaml (run `pnpm --filter @codefree/registry build:directory`)', () => {
    const committed = readFileSync(new URL('../generated/providers.ts', import.meta.url), 'utf8');
    expect(committed).toBe(buildDirectory());
  });

  it('matches tools/*.yaml', () => {
    const committed = readFileSync(new URL('../generated/tools.ts', import.meta.url), 'utf8');
    expect(committed).toBe(buildTools());
  });
});

describe('tool manifests', () => {
  const validateTool = ajv.compile(toolSchema);
  const toolDir = new URL('../tools/', import.meta.url);
  const tools = readdirSync(toolDir).filter((f) => f.endsWith('.yaml'));

  it('covers every tool setup supports', () => {
    // About 20 tools in one click (ADR-050): five write their config files, the rest show the values to paste.
    expect(tools.map((f) => f.replace('.yaml', '')).sort()).toEqual([
      'aider',
      'avante-nvim',
      'chatbox',
      'cherry-studio',
      'claude-code',
      'cline',
      'codex',
      'continue',
      'crush',
      'cursor',
      'goose',
      'gptel',
      'jan',
      'jetbrains-ai',
      'kilo-code',
      'librechat',
      'msty',
      'open-webui',
      'qwen-code',
      'roo-code',
      'void',
      'zed',
    ]);
  });

  for (const file of tools) {
    it(`${file} is valid`, () => {
      const data = parse(readFileSync(new URL(file, toolDir), 'utf8')) as { id: string };
      expect(validateTool(data), ajv.errorsText(validateTool.errors)).toBe(true);
      expect(file).toBe(`${data.id}.yaml`);
    });
  }
});
