#!/bin/sh
# Run by prepare.sh in the Linux build container (never at app runtime).
set -eu
mkdir -p "$HOME"
export npm_config_ignore_scripts=true npm_config_store_dir="$HOME/pnpm-store"
pnpm() { corepack pnpm "$@"; }
pnpm install --frozen-lockfile --ignore-scripts --filter @snapotter/web... --filter @snapotter/api...
node scripts/bake-analytics.mjs off
pnpm --filter @snapotter/web exec vite build
out=/work/runtime
pnpm --filter @snapotter/api --prod deploy "$out/apps/api"
(
  cd "$out/apps/api"
  # Keep the upstream lock resolutions for builds; omit the optional commercial
  # package and the desktop-incompatible addon from the distributable.
  rm -f node_modules/better-sqlite3 node_modules/@snapotter/enterprise
  find node_modules/.pnpm -maxdepth 1 -type d \( -name 'better-sqlite3@*' -o -name '@snapotter+enterprise@*' \) -exec rm -rf {} +
  find node_modules -type l ! -exec test -e {} \; -delete
  find node_modules -type d \( -name .git -o -name .github \) -prune -exec rm -rf {} +
  test -n "$(find node_modules/.pnpm -name 'sharp-linux-x64-*.node' -print -quit)"
)
node /work/stage-web.mjs apps/web/dist /work/web /work/main.js
mkdir -p "$out/docker"
cp docker/feature-manifest.json "$out/docker/"
cp LICENSE LICENSING.md THIRD_PARTY_NOTICES.md "$out/"
