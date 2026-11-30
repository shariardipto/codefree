// SPDX-License-Identifier: Apache-2.0
// The agent's safety rules (doc/10-security.md: agent damage; code and secrets sent to providers). REVIEW REQUIRED.
// Pure functions, so every engine and client applies the same rules:
//   - workspacePath: paths stay inside the workspace (the Workspace also checks symlinks on disk);
//   - isSecretFile: files the agent never reads, searches or sends to a model;
//   - commandRisk: safe (runs without asking in auto mode), ask (always asks) or never (refused).
import type { CommandRisk } from './types.js';

export class PathError extends Error {
  override readonly name = 'PathError';
}

/**
 * A workspace-relative path with forward slashes, or a PathError. Absolute paths, drive letters, `..` that leaves
 * the workspace, NUL bytes and the .git folder are refused.
 */
export function workspacePath(input: string): string {
  if (typeof input !== 'string' || input.trim() === '') throw new PathError('A path is required.');
  if (input.includes('\0')) throw new PathError('Paths cannot contain NUL.');
  const slashed = input.replace(/\\/g, '/');
  if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed) || slashed.startsWith('~'))
    throw new PathError(`${input} is outside the workspace: use a path relative to it.`);
  const parts: string[] = [];
  for (const part of slashed.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) throw new PathError(`${input} is outside the workspace.`);
      parts.pop();
    } else parts.push(part);
  }
  if (parts.length === 0) throw new PathError('That is the workspace itself, not a file.');
  if (parts[0] === '.git') throw new PathError('The .git folder is off limits.');
  return parts.join('/');
}

const SECRET_NAMES = new Set([
  '.env',
  '.dev.vars',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.git-credentials',
  '.pgpass',
  'credentials',
  'credentials.json',
  'secrets.json',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'terraform.tfstate',
]);
const SECRET_EXTENSIONS = /\.(pem|key|p12|pfx|jks|keystore|ppk|tfstate|kdbx|age)$/i;
const SAFE_ENV_SUFFIXES = new Set(['example', 'sample', 'template', 'dist', 'defaults']);

/** Files that hold credentials. The agent never reads, searches or sends them; editing them asks every time. */
export function isSecretFile(path: string): boolean {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  const name = (parts.at(-1) ?? '').toLowerCase();
  if (SECRET_NAMES.has(name)) return true;
  if (name.startsWith('.env.')) return !SAFE_ENV_SUFFIXES.has(name.slice(5));
  if (SECRET_EXTENSIONS.test(name)) return true;
  if (/^service[-_]?account.*\.json$/.test(name)) return true;
  const dirs = parts.slice(0, -1).map((p) => p.toLowerCase());
  if (dirs.includes('.ssh') || dirs.includes('.gnupg')) return true;
  if (dirs.at(-1) === '.aws' && (name === 'credentials' || name === 'config')) return true;
  if (dirs.at(-1) === '.docker' && name === 'config.json') return true;
  return false;
}

// ---------------------------------------------------------------------------------------------------------------
// Command risk. A command is split on shell operators; the riskiest part decides.

const NEVER: RegExp[] = [
  /^(sudo|su|doas|pkexec)\b/,
  /^(shutdown|reboot|halt|poweroff|init|systemctl\s+(reboot|poweroff|halt))\b/,
  /^(mkfs|fdisk|parted|diskpart|format)\b/,
  /^dd\b.*\bof=\/dev\//,
  /^rm\s+(-[a-zA-Z]*\s+)*(\/|~|\/\*|~\/?\*?|\$HOME)(\s|$)/,
  /^chmod\s+(-[a-zA-Z]*\s+)*[0-7]{3,4}\s+\/(\s|$)/,
  /^(curl|wget)\b.*\|\s*(sh|bash|zsh|pwsh|powershell)\b/,
  /^(iex|invoke-expression)\b/i,
  /^remove-item\b.*-recurse\b.*\s[a-z]:\\?(\s|$)/i,
  /^del\s+\/[sq].*\s[a-z]:\\/i,
  /^git\s+push\b.*(--force|-f)\b/,
  /:\(\)\s*\{\s*:\|:&\s*\}/,
];

const SAFE: RegExp[] = [
  /^(ls|dir|pwd|cat|head|tail|wc|echo|which|where|type|tree|stat|du|df)\b/,
  /^(rg|grep)\b/,
  /^find\b(?!.*\s-(exec|execdir|delete|ok)\b)/,
  /^git\s+(status|diff|log|show|branch|rev-parse|ls-files|blame)\b/,
  /^node\s+(--test|--version|-v)\b/,
  /^(npm|pnpm|yarn|bun)\s+(test|t)\b/,
  /^(npm|pnpm|yarn|bun)\s+run\s+(test|lint|typecheck|build|check)\b/,
  /^(pnpm|yarn)\s+(lint|typecheck|build)\b/,
  /^(npx\s+)?(vitest\s+run|jest|tsc|eslint|biome\s+(check|lint|format)|prettier\s+--check)\b/,
  /^(python3?\s+-m\s+)?pytest\b/,
  /^(go\s+(test|build|vet)|cargo\s+(test|build|check|clippy))\b/,
  /^(make\s+(test|check|build|lint))\b/,
  /^(dotnet\s+(test|build)|mvn\s+(test|verify)|gradle\s+test|\.\/gradlew\s+test)\b/,
];

/** Splits on ;, &&, ||, |, newlines and &, outside quotes. Redirection and substitution make a part `ask`. */
function parts(command: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i] as string;
    if (quote) {
      if (ch === quote) quote = null;
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    const two = command.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      out.push(current);
      current = '';
      i++;
      continue;
    }
    // The & of a redirect (2>&1, &>) belongs to the command, not between commands.
    if (ch === '&' && (command[i - 1] === '>' || command[i + 1] === '>')) {
      current += ch;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '\n' || ch === '&') {
      out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out.map((p) => p.trim()).filter(Boolean);
}

export function commandRisk(command: string): CommandRisk {
  const text = command.trim();
  if (!text) return 'ask';
  // Piping a download into a shell is checked on the whole command, before it's split.
  if (NEVER.some((re) => re.test(text))) return 'never';
  const pieces = parts(text);
  if (pieces.some((p) => NEVER.some((re) => re.test(p)))) return 'never';
  const substitution = /`|\$\(|<\(|>\(/.test(text);
  const redirect = /(^|[^<>&0-9])>{1,2}(?!&)/.test(text) || /(^|\s)</.test(text);
  if (substitution || redirect) return 'ask';
  return pieces.every((p) => SAFE.some((re) => re.test(p))) ? 'safe' : 'ask';
}
