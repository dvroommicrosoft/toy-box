#!/bin/sh
# Checkout-time install for sandboxes without a Motion+ registry token.
# motion-plus is a permanent local stub; seeding it first lets bun install
# treat the lockfile entry as satisfied and skip the private registry scope.
set -eu
cd "$(dirname "$0")/.."
mkdir -p node_modules/motion-plus
cp -R .devcontainer/motion-plus/. node_modules/motion-plus/
bun install --frozen-lockfile
