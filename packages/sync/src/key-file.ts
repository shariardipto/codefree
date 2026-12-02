// SPDX-License-Identifier: Apache-2.0
// Provider keys from an env file or JSON (ADR-050): what `codefree keys import` and the website's import read.

/** Env names people give provider keys: `<ID>_API_KEY`, `<ID>_KEY`, and a few the providers' own docs use. */
const ENV_ALIASES: Readonly<Record<string, string>> = {
  GEMINI_API_KEY: 'google-gemini',
  GOOGLE_API_KEY: 'google-gemini',
  CO_API_KEY: 'cohere',
  ZHIPUAI_API_KEY: 'zhipu',
};
function providerOfEnv(name: string, providers: readonly string[]): string | undefined {
  if (ENV_ALIASES[name]) return ENV_ALIASES[name];
  const base = name.replace(/_(API_)?KEY$/, '');
  if (base === name) return undefined;
  return providers.find((id) => id.toUpperCase().replace(/-/g, '_') === base);
}

/** The keys in an import file: env lines, a {provider: key} object, a list, or an export from `keys export`. */
export function parseKeyFile(
  text: string,
  providers: readonly string[],
): Array<{ provider: string; key: string; label?: string }> {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let data: unknown;
    try {
      data = JSON.parse(trimmed);
    } catch {
      throw new SyntaxError('The keys look like JSON but do not parse.');
    }
    const list = Array.isArray(data)
      ? data
      : Array.isArray((data as { keys?: unknown }).keys)
        ? (data as { keys: unknown[] }).keys
        : Object.entries(data as Record<string, unknown>).map(([provider, key]) => ({ provider, key }));
    return list.flatMap((item) => {
      const { provider, key, label } = item as { provider?: unknown; key?: unknown; label?: unknown };
      return typeof provider === 'string' && typeof key === 'string' && key.trim()
        ? [{ provider, key: key.trim(), ...(typeof label === 'string' ? { label } : {}) }]
        : [];
    });
  }
  return trimmed.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) return [];
    const provider = providerOfEnv(match[1] as string, providers);
    const key = (match[2] as string).replace(/^(['"])(.*)\1$/, '$2');
    return provider && key ? [{ provider, key }] : [];
  });
}
