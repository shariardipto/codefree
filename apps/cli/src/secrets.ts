// SPDX-License-Identifier: Apache-2.0
// Where the CLI keeps its secrets (doc/05: OS keychain, or a 0600 file as fallback): the session token, the vault
// key, the local master key and the gateway admin token. Never in the database.
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type SecretName = 'session' | 'vault-key' | 'local-master-key' | 'gateway-admin';

export interface SecretStore {
  readonly kind: 'keychain' | 'file' | 'memory';
  get(name: SecretName): Promise<string | undefined>;
  set(name: SecretName, value: string): Promise<void>;
  delete(name: SecretName): Promise<void>;
}

export class MemorySecretStore implements SecretStore {
  readonly kind = 'memory';
  private readonly values = new Map<SecretName, string>();
  async get(name: SecretName) {
    return this.values.get(name);
  }
  async set(name: SecretName, value: string) {
    this.values.set(name, value);
  }
  async delete(name: SecretName) {
    this.values.delete(name);
  }
}

/** A JSON file readable only by the user (0600 on POSIX; Windows keeps it in the user's profile). */
export class FileSecretStore implements SecretStore {
  readonly kind = 'file';
  constructor(private readonly path: string) {}

  private async load(): Promise<Record<string, string>> {
    try {
      return JSON.parse(await readFile(this.path, 'utf8')) as Record<string, string>;
    } catch {
      return {};
    }
  }

  private async save(values: Record<string, string>): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    await writeFile(this.path, JSON.stringify(values), { mode: 0o600 });
    await chmod(this.path, 0o600).catch(() => {}); // no-op on Windows
  }

  async get(name: SecretName) {
    return (await this.load())[name];
  }
  async set(name: SecretName, value: string) {
    await this.save({ ...(await this.load()), [name]: value });
  }
  async delete(name: SecretName) {
    const values = await this.load();
    delete values[name];
    if (Object.keys(values).length === 0) await rm(this.path, { force: true });
    else await this.save(values);
  }
}

/** Runs a command with stdin; resolves with stdout, rejects on a non-zero exit. */
export type Exec = (command: string, args: string[], stdin?: string) => Promise<string>;

const SERVICE = 'codefree';

/** The OS keychain through its own tools: `security` (macOS) and `secret-tool` (Linux, libsecret). */
export class KeychainSecretStore implements SecretStore {
  readonly kind = 'keychain';
  constructor(
    private readonly platform: 'darwin' | 'linux',
    private readonly exec: Exec,
  ) {}

  async get(name: SecretName) {
    try {
      const out =
        this.platform === 'darwin'
          ? await this.exec('security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w'])
          : await this.exec('secret-tool', ['lookup', 'service', SERVICE, 'account', name]);
      const value = out.replace(/\r?\n$/, '');
      return value === '' ? undefined : value;
    } catch {
      return undefined;
    }
  }

  async set(name: SecretName, value: string) {
    if (this.platform === 'darwin') {
      // -U updates an existing item. The secret goes in as an argument; `security` has no stdin mode for -w.
      await this.exec('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', name, '-w', value]);
    } else {
      await this.exec(
        'secret-tool',
        ['store', `--label=Codefree ${name}`, 'service', SERVICE, 'account', name],
        value,
      );
    }
  }

  async delete(name: SecretName) {
    try {
      if (this.platform === 'darwin')
        await this.exec('security', ['delete-generic-password', '-s', SERVICE, '-a', name]);
      else await this.exec('secret-tool', ['clear', 'service', SERVICE, 'account', name]);
    } catch {
      // Already gone.
    }
  }
}

/**
 * The best store available: the keychain on macOS, libsecret on Linux when `secret-tool` works, otherwise the
 * 0600 file (Windows, headless Linux). `codefree doctor` reports which one is in use.
 */
export async function chooseSecretStore(options: {
  platform: NodeJS.Platform;
  exec: Exec;
  filePath: string;
}): Promise<SecretStore> {
  const { platform, exec, filePath } = options;
  if (platform === 'darwin' || platform === 'linux') {
    const probe = platform === 'darwin' ? ['security', ['help']] : ['secret-tool', ['--version']];
    try {
      await exec(probe[0] as string, probe[1] as string[]);
      return new KeychainSecretStore(platform, exec);
    } catch {
      // Fall through to the file.
    }
  }
  return new FileSecretStore(filePath);
}
