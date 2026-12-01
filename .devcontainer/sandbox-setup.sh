#!/bin/sh
# Guild ACA sandbox setup for toybox: runs as root before the clone and before Copilot starts,
# and is baked into the prebuilt image and warm snapshots. Installs Bun canary on PATH for every user.
# Motion+ (motion-plus) is seeded separately; this script installs only the toolchain.
set -eu
ts() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }
ts "sandbox setup starts"
STAMP=/etc/aitools/toybox-bun-v2
if command -v bun >/dev/null 2>&1 && [ -f "$STAMP" ]; then
  ts "toolchain present (bun $(bun --revision)), nothing to install"; exit 0
fi
export DEBIAN_FRONTEND=noninteractive
if ! command -v unzip >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
  sed -i 's#http://azure.archive.ubuntu.com#http://archive.ubuntu.com#g' /etc/apt/sources.list /etc/apt/sources.list.d/*.sources 2>/dev/null || true
  apt-get -o Acquire::http::Timeout=30 -o Acquire::Retries=3 update -qq
  apt-get -o Acquire::http::Timeout=30 -o Acquire::Retries=3 install -y -qq --no-install-recommends unzip curl ca-certificates
fi
ts "Bun"
curl -fsSL --retry 3 https://bun.sh/install | BUN_INSTALL=/usr/local bash >/dev/null
/usr/local/bin/bun upgrade --canary
ln -sf /usr/local/bin/bun /usr/local/bin/bunx
ts "Chromium system libraries for Playwright screenshots"
apt-get -o Acquire::http::Timeout=30 -o Acquire::Retries=3 update -qq
/usr/local/bin/bunx playwright@latest install-deps chromium >/dev/null
mkdir -p /etc/aitools && /usr/local/bin/bun --revision > "$STAMP"
ts "sandbox setup done (bun $(cat "$STAMP"))"
