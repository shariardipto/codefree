// SPDX-License-Identifier: Apache-2.0
// The CLI's release targets (doc/09-hosting.md, release.yml): Windows, macOS and Linux on x64 and arm64, with glibc
// and musl builds for Linux. The build, the packages and the install scripts all name files from this list.

export interface Target {
  /** `bun build --compile --target=…` */
  bun: string;
  os: 'linux' | 'darwin' | 'windows';
  arch: 'x64' | 'arm64';
  libc?: 'musl';
  /** The release asset, e.g. codefree-linux-x64-musl or codefree-windows-arm64.exe. */
  file: string;
  /** npm's `os` value. */
  npmOs: 'linux' | 'darwin' | 'win32';
}

const target = (os: Target['os'], arch: Target['arch'], libc?: 'musl'): Target => ({
  bun: `bun-${os}-${arch}${libc ? `-${libc}` : ''}`,
  os,
  arch,
  ...(libc ? { libc } : {}),
  file: `codefree-${os}-${arch}${libc ? `-${libc}` : ''}${os === 'windows' ? '.exe' : ''}`,
  npmOs: os === 'windows' ? 'win32' : os,
});

export const TARGETS: readonly Target[] = [
  target('linux', 'x64'),
  target('linux', 'arm64'),
  target('linux', 'x64', 'musl'),
  target('linux', 'arm64', 'musl'),
  target('darwin', 'x64'),
  target('darwin', 'arm64'),
  target('windows', 'x64'),
  target('windows', 'arm64'),
];

export const REPO = 'shariardipto/codefree';
export const HOMEPAGE = `https://github.com/${REPO}`;
export const DESCRIPTION = 'Your AI keys, connected once, usable everywhere.';
export const downloadUrl = (version: string, file: string) =>
  `https://github.com/${REPO}/releases/download/v${version}/${file}`;

/** The target this machine runs, for local builds and smoke tests. */
export function hostTarget(platform = process.platform, arch = process.arch): Target | undefined {
  const os =
    platform === 'win32'
      ? 'windows'
      : platform === 'darwin'
        ? 'darwin'
        : platform === 'linux'
          ? 'linux'
          : null;
  const cpu = arch === 'x64' ? 'x64' : arch === 'arm64' ? 'arm64' : null;
  return TARGETS.find((t) => t.os === os && t.arch === cpu && !t.libc);
}
