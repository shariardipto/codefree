// SPDX-License-Identifier: Apache-2.0
// Config writers for `codefree setup` (doc/04-gateway.md, external agents). Each one changes only what Codefree owns
// and keeps everything else in the file: other keys, other tables, comments (YAML) and order.
import { isMap, isSeq, parseDocument } from 'yaml';
import { CliError, ExitCode } from '../errors.js';

/** Fills {base_url}, {token}, {model} and {profile}. */
export function fill(template: string, vars: Readonly<Record<string, string>>): string {
  return template.replace(/\{(base_url|token|model|profile)\}/g, (_m, name: string) => vars[name] ?? '');
}

const unreadable = (path: string, kind: string) =>
  new CliError(
    `Can't read ${path} as ${kind}. Fix or move it, then run setup again.`,
    ExitCode.error,
    'bad_config',
  );

// ---------------------------------------------------------------------------------------------------------------
// JSON: dotted paths, merged into the existing object.

export function applyJson(
  existing: string | undefined,
  set: Record<string, string>,
  path = 'the config',
): string {
  let root: Record<string, unknown> = {};
  if (existing?.trim()) {
    try {
      const parsed: unknown = JSON.parse(existing);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('not an object');
      root = parsed as Record<string, unknown>;
    } catch {
      throw unreadable(path, 'JSON');
    }
  }
  for (const [dotted, value] of Object.entries(set)) {
    const keys = dotted.split('.');
    let node = root;
    for (const key of keys.slice(0, -1)) {
      const next = node[key];
      if (next === null || typeof next !== 'object' || Array.isArray(next)) node[key] = {};
      node = node[key] as Record<string, unknown>;
    }
    node[keys.at(-1) as string] = value;
  }
  return `${JSON.stringify(root, null, 2)}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// TOML: top-level keys and whole tables, edited line by line so the rest of the file stays as the user wrote it.

const tomlString = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const tomlKey = (key: string) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key));
const isHeader = (line: string) => /^\s*\[/.test(line);
const headerName = (line: string) =>
  line
    .trim()
    .replace(/^\[+|\]+$/g, '')
    .trim();

export function applyToml(
  existing: string | undefined,
  set: Record<string, string>,
  tables: Record<string, Record<string, string | Record<string, string>>>,
): string {
  const lines = (existing ?? '').replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  const firstHeader = lines.findIndex(isHeader);
  const top = firstHeader === -1 ? lines : lines.slice(0, firstHeader);
  let rest = firstHeader === -1 ? [] : lines.slice(firstHeader);

  for (const [key, value] of Object.entries(set)) {
    const line = `${tomlKey(key)} = ${tomlString(value)}`;
    const at = top.findIndex((l) =>
      new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`).test(l),
    );
    if (at >= 0) top[at] = line;
    else {
      while (top.length > 0 && top.at(-1)?.trim() === '') top.pop();
      top.push(line);
    }
  }

  // Drop each managed table, and its sub-tables, wherever it is.
  const managed = Object.keys(tables);
  const kept: string[] = [];
  let skipping = false;
  for (const line of rest) {
    if (isHeader(line)) {
      const name = headerName(line);
      skipping = managed.some((t) => name === t || name.startsWith(`${t}.`));
    }
    if (!skipping) kept.push(line);
  }
  rest = kept;
  while (rest.length > 0 && rest.at(-1)?.trim() === '') rest.pop();

  const rendered = Object.entries(tables).flatMap(([name, entries]) => [
    '',
    `[${name}]`,
    ...Object.entries(entries).map(([key, value]) =>
      typeof value === 'string'
        ? `${tomlKey(key)} = ${tomlString(value)}`
        : `${tomlKey(key)} = { ${Object.entries(value)
            .map(([k, v]) => `${tomlKey(k)} = ${tomlString(v)}`)
            .join(', ')} }`,
    ),
  ]);
  const head = top.length > 0 && rest.length > 0 ? [...top, ''] : top;
  return `${[...head, ...rest, ...rendered].join('\n').replace(/^\n+/, '')}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// YAML: keys by dotted path, and one entry in a list found by its match keys. Comments survive.

export function applyYaml(
  existing: string | undefined,
  change: {
    set?: Record<string, string>;
    list?: { path: string; match: Record<string, string>; item: Record<string, string> };
  },
  path = 'the config',
): string {
  const doc = parseDocument(existing ?? '');
  if (doc.errors.length > 0) throw unreadable(path, 'YAML');
  if (doc.contents === null) doc.contents = doc.createNode({}) as never;
  if (!isMap(doc.contents)) throw unreadable(path, 'a YAML map');
  for (const [dotted, value] of Object.entries(change.set ?? {})) doc.setIn(dotted.split('.'), value);
  if (change.list) {
    const listPath = change.list.path.split('.');
    const node = doc.getIn(listPath, true);
    if (node === undefined || node === null) {
      doc.setIn(listPath, doc.createNode([change.list.item]));
    } else if (isSeq(node)) {
      const match = change.list.match;
      const index = node.items.findIndex((entry) => {
        if (!isMap(entry)) return false;
        return Object.entries(match).every(([k, v]) => entry.get(k) === v);
      });
      if (index >= 0) node.set(index, doc.createNode(change.list.item));
      else node.add(doc.createNode(change.list.item));
    } else {
      throw unreadable(path, `YAML with a list at ${change.list.path}`);
    }
  }
  return doc.toString();
}

// ---------------------------------------------------------------------------------------------------------------
// A line diff for --dry-run.

/** `- old` and `+ new` lines with up to `context` unchanged lines around each change. */
export function lineDiff(before: string, after: string, context = 2): string {
  const a = before === '' ? [] : before.replace(/\n$/, '').split('\n');
  const b = after.replace(/\n$/, '').split('\n');
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const row = lcs[i] as number[];
      row[j] =
        a[i] === b[j]
          ? ((lcs[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((lcs[i + 1] as number[])[j] as number, row[j + 1] as number);
    }
  }
  const ops: Array<{ kind: ' ' | '-' | '+'; text: string }> = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      ops.push({ kind: ' ', text: a[i] as string });
      i++;
      j++;
    } else if (
      i < a.length &&
      (j >= b.length || ((lcs[i + 1] as number[])[j] as number) >= ((lcs[i] as number[])[j + 1] as number))
    ) {
      ops.push({ kind: '-', text: a[i] as string }); // removals first, as diffs usually read
      i++;
    } else {
      ops.push({ kind: '+', text: b[j] as string });
      j++;
    }
  }
  const keep = ops.map(
    (op, k) =>
      op.kind !== ' ' || ops.slice(Math.max(0, k - context), k + context + 1).some((o) => o.kind !== ' '),
  );
  const out: string[] = [];
  ops.forEach((op, k) => {
    if (keep[k]) out.push(`${op.kind} ${op.text}`);
    else if (k === 0 || keep[k - 1]) out.push('  …'); // one marker per hidden run
  });
  return out.join('\n');
}
