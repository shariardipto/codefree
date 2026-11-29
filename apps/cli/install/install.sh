#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Installs the Codefree CLI on macOS or Linux (doc/09-hosting.md). It downloads this machine's binary from the GitHub
# release, checks it against SHA256SUMS, and puts it in ~/.local/bin.
#   curl -fsSL https://github.com/shariardipto/codefree/releases/latest/download/install.sh | sh
# Settings: CODEFREE_VERSION (e.g. 0.1.0; default: the latest release), CODEFREE_INSTALL_DIR, and
# CODEFREE_RELEASES_URL (a mirror holding the release's files).
set -eu

fail() {
  printf 'codefree install: %s\n' "$1" >&2
  exit 1
}

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  MINGW* | MSYS* | CYGWIN*)
    fail "on Windows, use PowerShell: irm https://github.com/shariardipto/codefree/releases/latest/download/install.ps1 | iex"
    ;;
  *) fail "$(uname -s) isn't supported" ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "$(uname -m) isn't supported" ;;
esac

suffix=""
if [ "$os" = linux ]; then
  if [ -f /etc/alpine-release ] || (ldd --version 2>&1 | grep -qi musl); then suffix="-musl"; fi
fi
file="codefree-$os-$arch$suffix"

if [ -n "${CODEFREE_RELEASES_URL:-}" ]; then
  base="$CODEFREE_RELEASES_URL"
elif [ -n "${CODEFREE_VERSION:-}" ]; then
  base="https://github.com/shariardipto/codefree/releases/download/v${CODEFREE_VERSION#v}"
else
  base="https://github.com/shariardipto/codefree/releases/latest/download"
fi
dir="${CODEFREE_INSTALL_DIR:-$HOME/.local/bin}"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

fetch() {
  if command -v curl > /dev/null 2>&1; then
    curl -fsSL -o "$2" "$1"
  elif command -v wget > /dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    fail "needs curl or wget"
  fi
}

printf 'Downloading %s\n' "$file"
fetch "$base/$file" "$tmp/$file" || fail "couldn't download $base/$file"
fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "couldn't download $base/SHA256SUMS"

expected="$(grep " $file\$" "$tmp/SHA256SUMS" | cut -d ' ' -f 1)"
[ -n "$expected" ] || fail "SHA256SUMS has no line for $file"
if command -v sha256sum > /dev/null 2>&1; then
  actual="$(sha256sum "$tmp/$file" | cut -d ' ' -f 1)"
else
  actual="$(shasum -a 256 "$tmp/$file" | cut -d ' ' -f 1)"
fi
[ "$expected" = "$actual" ] || fail "the checksum of $file doesn't match: the download is damaged or was changed. Nothing was installed."

mkdir -p "$dir"
mv "$tmp/$file" "$dir/codefree"
chmod 755 "$dir/codefree"
version="$("$dir/codefree" version 2> /dev/null || true)"
printf 'Installed codefree %s to %s/codefree\n' "$version" "$dir"
case ":$PATH:" in
  *":$dir:"*) ;;
  *) printf 'Add it to your PATH:  export PATH="%s:$PATH"\n' "$dir" ;;
esac
printf 'Next: codefree login  (or start without an account: codefree providers add groq)\n'
