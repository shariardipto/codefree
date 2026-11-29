# SPDX-License-Identifier: Apache-2.0
# Installs the Codefree CLI on Windows (doc/09-hosting.md). It downloads this machine's binary from the GitHub
# release, checks it against SHA256SUMS, puts it in %LOCALAPPDATA%\Programs\codefree and adds that to your PATH.
#   irm https://github.com/shariardipto/codefree/releases/latest/download/install.ps1 | iex
# Settings: CODEFREE_VERSION (e.g. 0.1.0; default: the latest release), CODEFREE_INSTALL_DIR,
# CODEFREE_RELEASES_URL (a mirror holding the release's files), CODEFREE_NO_PATH=1 (leave PATH alone).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# The OS's architecture, not this PowerShell's (a 32-bit shell reports x86); the variable is the fallback.
$osArch = try { [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString() } catch { $env:PROCESSOR_ARCHITECTURE }
$arch = switch ($osArch) {
  { $_ -in 'X64', 'AMD64' } { 'x64'; break }
  { $_ -in 'Arm64', 'ARM64' } { 'arm64'; break }
  default { throw "codefree install: the $osArch architecture isn't supported" }
}
$file = "codefree-windows-$arch.exe"

if ($env:CODEFREE_RELEASES_URL) {
  $base = $env:CODEFREE_RELEASES_URL
} elseif ($env:CODEFREE_VERSION) {
  $base = "https://github.com/shariardipto/codefree/releases/download/v$($env:CODEFREE_VERSION.TrimStart('v'))"
} else {
  $base = 'https://github.com/shariardipto/codefree/releases/latest/download'
}
$dir = if ($env:CODEFREE_INSTALL_DIR) { $env:CODEFREE_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\codefree' }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("codefree-" + [guid]::NewGuid())
New-Item -ItemType Directory -Force $tmp | Out-Null
try {
  Write-Host "Downloading $file"
  $download = Join-Path $tmp $file
  Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile $download
  Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS" -OutFile (Join-Path $tmp 'SHA256SUMS')
  $line = Get-Content (Join-Path $tmp 'SHA256SUMS') | Where-Object { $_ -match "\s$([regex]::Escape($file))$" } | Select-Object -First 1
  if (-not $line) { throw "codefree install: SHA256SUMS has no line for $file" }
  $expected = ($line -split '\s+')[0].ToLowerInvariant()
  $actual = (Get-FileHash -Algorithm SHA256 $download).Hash.ToLowerInvariant()
  if ($expected -ne $actual) {
    throw "codefree install: the checksum of $file doesn't match: the download is damaged or was changed. Nothing was installed."
  }
  New-Item -ItemType Directory -Force $dir | Out-Null
  Move-Item -Force $download (Join-Path $dir 'codefree.exe')
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}

if ($env:CODEFREE_NO_PATH -ne '1') {
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not (($userPath -split ';') -contains $dir)) {
    [Environment]::SetEnvironmentVariable('Path', "$userPath;$dir", 'User')
    Write-Host "Added $dir to your PATH. Open a new terminal to use it."
  }
}
$version = & (Join-Path $dir 'codefree.exe') version
Write-Host "Installed codefree $version to $dir\codefree.exe"
Write-Host 'Next: codefree login  (or start without an account: codefree providers add groq)'
