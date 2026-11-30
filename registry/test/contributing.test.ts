// SPDX-License-Identifier: Apache-2.0
// Contributing to the registry (P4-05): the GitHub issue forms keep to GitHub's issue-form rules, the pull request
// template asks for the registry's checks, and the guide's example manifest passes the same checks as a real one.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import Ajv2020Module from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import providerSchema from '../schema/provider.schema.json' with { type: 'json' };

const Ajv2020 = (Ajv2020Module as unknown as { default?: typeof Ajv2020Module }).default ?? Ajv2020Module;
const addFormats =
  (addFormatsModule as unknown as { default?: typeof addFormatsModule }).default ?? addFormatsModule;

const repo = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repo), 'utf8');

interface FormElement {
  type: string;
  id?: string;
  attributes?: Record<string, unknown>;
  validations?: Record<string, unknown>;
}

/** GitHub's rules for an issue form (docs: "Syntax for issue forms" and "Syntax for GitHub's form schema"). */
function formProblems(form: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const key of Object.keys(form))
    if (!['name', 'description', 'title', 'labels', 'assignees', 'projects', 'type', 'body'].includes(key))
      problems.push(`unknown top-level key ${key}`);
  if (typeof form.name !== 'string' || !form.name) problems.push('name is required');
  if (typeof form.description !== 'string' || !form.description) problems.push('description is required');
  const labels = form.labels as unknown;
  if (labels !== undefined && (!Array.isArray(labels) || new Set(labels).size !== labels.length))
    problems.push('labels must be a list without repeats');
  const body = form.body as FormElement[] | undefined;
  if (!Array.isArray(body) || body.length === 0) return [...problems, 'body must be a non-empty list'];
  const ids = new Set<string>();
  for (const [i, element] of body.entries()) {
    const at = `body[${i}]`;
    if (!['markdown', 'textarea', 'input', 'dropdown', 'checkboxes'].includes(element.type))
      problems.push(`${at}: unknown type ${element.type}`);
    if (element.id !== undefined) {
      if (!/^[A-Za-z0-9_-]+$/.test(element.id))
        problems.push(`${at}: id may hold only letters, digits, - and _`);
      if (ids.has(element.id)) problems.push(`${at}: id ${element.id} repeats`);
      ids.add(element.id);
    }
    const attributes = element.attributes ?? {};
    if (element.type === 'markdown') {
      if (typeof attributes.value !== 'string') problems.push(`${at}: markdown needs attributes.value`);
      if (element.validations || element.id) problems.push(`${at}: markdown takes no id or validations`);
      continue;
    }
    if (typeof attributes.label !== 'string' || !attributes.label)
      problems.push(`${at}: needs attributes.label`);
    for (const key of Object.keys(element.validations ?? {}))
      if (key !== 'required') problems.push(`${at}: unknown validation ${key}`);
    if (element.type === 'dropdown') {
      const options = attributes.options as unknown[];
      if (!Array.isArray(options) || options.length === 0 || new Set(options).size !== options.length)
        problems.push(`${at}: a dropdown needs distinct options`);
    }
    if (element.type === 'checkboxes') {
      const options = attributes.options as Array<{ label?: string }>;
      if (!Array.isArray(options) || options.length === 0 || options.some((o) => typeof o.label !== 'string'))
        problems.push(`${at}: checkboxes need options with a label`);
    }
  }
  if (!body.some((element) => element.type !== 'markdown')) problems.push('a form needs one field at least');
  return problems;
}

describe('contributing to the registry (P4-05)', () => {
  const dir = new URL('.github/ISSUE_TEMPLATE/', repo);
  const forms = readdirSync(dir).filter((f) => f.endsWith('.yml') && f !== 'config.yml');

  it('has issue forms for a provider, a tool, an MCP server and a broken entry', () => {
    expect(forms.sort()).toEqual([
      'add-mcp-server.yml',
      'add-provider.yml',
      'add-tool.yml',
      'broken-entry.yml',
    ]);
  });

  for (const file of forms) {
    it(`${file} keeps to GitHub's issue-form rules`, () => {
      expect(formProblems(parse(read(`.github/ISSUE_TEMPLATE/${file}`)))).toEqual([]);
    });
  }

  it('the broken-entry form takes the entry id the site fills in', () => {
    const form = parse(read('.github/ISSUE_TEMPLATE/broken-entry.yml')) as { body: FormElement[] };
    expect(form.body.map((e) => e.id)).toContain('entry');
  });

  it('the chooser keeps blank issues and links the site and the guide', () => {
    const config = parse(read('.github/ISSUE_TEMPLATE/config.yml')) as {
      blank_issues_enabled: boolean;
      contact_links: Array<{ name: string; url: string; about: string }>;
    };
    expect(config.blank_issues_enabled).toBe(true);
    for (const contact of config.contact_links) {
      expect(contact.name && contact.about).toBeTruthy();
      expect(contact.url).toMatch(/^https:\/\//);
    }
    expect(config.contact_links.map((c) => c.url)).toContain(
      'https://github.com/shariardipto/codefree/blob/main/registry/CONTRIBUTING.md',
    );
  });

  it('the pull request template asks for the registry checks', () => {
    const template = read('.github/pull_request_template.md');
    expect(template).toContain('pnpm --filter @codefree/registry test');
    expect(template).toContain('SPDX-License-Identifier: CC0-1.0');
  });

  it("the guide's example manifest passes the registry's checks, and the files it points to exist", () => {
    const guide = read('registry/CONTRIBUTING.md');
    const example = /<!-- example: provider -->\s*```yaml\n([\s\S]*?)```/.exec(guide)?.[1];
    expect(example).toBeDefined();
    expect(example).toMatch(/^# SPDX-License-Identifier: CC0-1.0\n/);
    const manifest = parse(example as string) as { id: string; base_url: string };
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    const validate = ajv.compile(providerSchema);
    expect(validate(manifest), ajv.errorsText(validate.errors)).toBe(true);
    expect(manifest.base_url).toMatch(/^https:\/\//);
    expect(existsSync(new URL(`registry/providers/${manifest.id}.yaml`, repo))).toBe(false);
    for (const [, path] of guide.matchAll(/`(registry\/[a-z]+\/[a-z0-9-]+\.(?:yaml|json))`/g))
      expect(existsSync(new URL(path as string, repo)), path).toBe(true);
  });
});
