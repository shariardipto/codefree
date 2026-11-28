// SPDX-License-Identifier: Apache-2.0
// Secret redaction for logs, error messages and diagnostics (doc/10-security.md).
//
// Text goes through two layers:
//  - formats: credentials recognisable on their own (provider keys, Codefree tokens, JWTs, private keys). The
//    format's public marker (`sk-ant-`, `gsk_`, …) is kept, so a log still shows which kind of key was involved.
//  - labels: whatever follows a credential label (an Authorization header, `?key=`, `"api_key": "…"`, the
//    password in `scheme://user:password@host`). This catches keys that have no recognisable shape.
// redactValue() walks structured values and also blanks fields whose name says they hold a secret.

export const REDACTED = '[redacted]';

/** Group 1, when present, is the public marker that stays in the output. */
const FORMATS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(sk-ant-)[\w-]{16,}/g,
  // OpenAI and the many OpenAI-style keys. Real keys always contain a digit, unlike words such as `sk-learn-…`.
  /\b(sk-(?:proj-|svcacct-|admin-|or-v1-)?)(?=[\w-]*\d)[\w-]{20,}/g,
  /\b(gsk_)[A-Za-z0-9]{16,}/g,
  /\b(AIza)[\w-]{30,}/g,
  /\b(xai-)[A-Za-z0-9]{20,}/g,
  /\b(hf_)[A-Za-z0-9]{20,}/g,
  /\b(nvapi-)[\w-]{20,}/g,
  /\b(csk-)[a-z0-9]{20,}/g,
  /\b(fw_)[A-Za-z0-9]{20,}/g,
  /\b(gh[pousr]_)[A-Za-z0-9]{30,}/g,
  /\b(github_pat_)\w{30,}/g,
  /\b(AKIA)[0-9A-Z]{16}\b/g,
  /\b(cfk_)[\w-]{16,}/g,
  /\b(eyJ)[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g,
];

/** Group 1 is the label (kept); group 2 is the secret. */
const LABELS: readonly RegExp[] = [
  /\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?(?:bearer|basic|token)?\s*)([^\s"',;]+)/gi,
  /\b((?:x-)?(?:goog-)?(?:api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|client[-_]?secret|secret[-_]?key|private[-_]?key|password|passphrase)["']?\s*[:=]\s*["']?)([^\s"',;&}]+)/gi,
  /([?&](?:key|api_key|apikey|access_token|token|secret|client_secret|code|sig|signature|password)=)([^&#\s"']+)/gi,
  /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]+)(?=@)/gi,
];

/** Field names (normalised to snake_case) whose string values are secrets. `*_tokens` counts are not. */
const SECRET_FIELD =
  /^(?:.*_)?(?:api_?key|apikey|secret|client_secret|secret_key|private_key|password|passphrase|authorization|proxy_authorization|cookie|set_cookie|access_token|refresh_token|id_token|session_token|bearer|token|credentials?)$/;

export function redactText(text: string): string {
  if (!text) return text;
  let out = text;
  // Without a capture group, replace() passes the match offset where the marker would be.
  for (const pattern of FORMATS) {
    out = out.replace(
      pattern,
      (_m, marker: unknown) => `${typeof marker === 'string' ? marker : ''}${REDACTED}`,
    );
  }
  for (const pattern of LABELS) out = out.replace(pattern, (_m, label: string) => `${label}${REDACTED}`);
  return out;
}

const snakeCase = (key: string): string =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/-/g, '_')
    .toLowerCase();

const holdsSecret = (key: string, value: unknown): boolean =>
  SECRET_FIELD.test(snakeCase(key)) &&
  value !== null &&
  value !== undefined &&
  value !== '' &&
  typeof value !== 'boolean' &&
  typeof value !== 'number';

/**
 * A redacted copy of `value`: strings go through redactText(), secret-named fields become REDACTED, errors become
 * plain objects. Cycles become '[circular]' (shared, non-cyclic references are copied normally) and anything
 * deeper than `maxDepth` becomes '[nested]'. The input is never modified.
 */
export function redactValue(value: unknown, maxDepth = 8): unknown {
  const ancestors = new Set<object>();
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') return redactText(v);
    if (v === null || typeof v !== 'object') return v;
    if (ancestors.has(v)) return '[circular]';
    if (depth >= maxDepth) return '[nested]';
    ancestors.add(v);
    try {
      if (v instanceof Error) {
        const out: Record<string, unknown> = { name: v.name, message: redactText(v.message) };
        if (v.stack) out.stack = redactText(v.stack);
        if (v.cause !== undefined) out.cause = walk(v.cause, depth + 1);
        return out;
      }
      if (Array.isArray(v)) return v.map((item) => walk(item, depth + 1));
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(v)) {
        out[key] = holdsSecret(key, item) ? REDACTED : walk(item, depth + 1);
      }
      return out;
    } finally {
      ancestors.delete(v);
    }
  };
  return walk(value, 0);
}

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;
const INSTALLED = Symbol.for('codefree.consoleRedaction');
type Patchable = Console & { [INSTALLED]?: () => void };
type Method = (...args: unknown[]) => void;

/**
 * Redacts every argument logged through `target` (default: the global console). Calling it again returns the
 * same uninstall function; uninstalling restores the original methods.
 */
export function installConsoleRedaction(target: Console = console): () => void {
  const patched = target as Patchable;
  const existing = patched[INSTALLED];
  if (existing) return existing;
  const methods = target as unknown as Record<string, Method>;
  const originals = new Map<string, Method>();
  for (const name of CONSOLE_METHODS) {
    const original = methods[name];
    if (typeof original !== 'function') continue;
    originals.set(name, original);
    methods[name] = (...args: unknown[]) =>
      original.apply(
        target,
        args.map((arg) => redactValue(arg)),
      );
  }
  const uninstall = () => {
    for (const [name, original] of originals) methods[name] = original;
    delete patched[INSTALLED];
  };
  patched[INSTALLED] = uninstall;
  return uninstall;
}

/** A provider error message fit to log or show: redacted, one line, at most `maxLength` characters. */
export function cleanErrorMessage(message: string, maxLength = 200): string {
  let text = redactText(message);
  if (/<\s*(?:!doctype|html|body)\b/i.test(text)) {
    const title = /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1]?.trim();
    text = title ? `HTML error page: ${title}` : 'HTML error page';
  }
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1).trimEnd()}…` : text;
}
