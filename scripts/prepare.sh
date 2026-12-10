#!/bin/sh
# Build-time dependencies only. Run from any directory; see README.md.
set -eu
cd "$(dirname "$0")/.."
root=$(pwd)
mkdir -p .stage
if [ ! -e upstream/apps/api/package.json ]; then git submodule update --init --depth 1 upstream; fi
work=$(mktemp -d "$root/.stage/build.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
# Docker caches the native stage. Re-export it only after a successful build.
if ! cmp -s scripts/Runtime.Dockerfile .stage/native/Runtime.Dockerfile || \
   ! cmp -s scripts/stage-native.sh .stage/native/stage-native.sh || \
   [ ! -x .stage/native/static/ffmpeg ]; then
  docker buildx build --platform linux/amd64 --file scripts/Runtime.Dockerfile \
    --output "type=local,dest=$work/native" scripts
  cp scripts/Runtime.Dockerfile scripts/stage-native.sh "$work/native/"
  rm -rf .stage/native
  mv "$work/native" .stage/native
fi
sh scripts/stage-commands.sh .stage/native
mkdir -p "$work/source" "$root/.stage/cache"
cp scripts/stage-web.mjs src/main.js "$work/"
cp -R src/desktop "$work/desktop"
# Build the exact release in the gitlink, not the submodule's working copy.
git -C upstream archive "$(git rev-parse :upstream)" | tar -x -C "$work/source"
(cd "$work/source"; export GIT_CEILING_DIRECTORIES="$work"
 for patch in "$root"/patches/*.patch; do git apply "$patch"; done)
bun scripts/test-dopame-routing.mjs "$work/source/apps/web/src/lib/app-url.ts"
cp -R src/desktop "$work/source/apps/web/src/desktop"
docker run --rm --platform linux/amd64 \
  --user "$(id -u):$(id -g)" -e HOME=/cache -e CI=true \
  -v "$work:/work" -v "$root/.stage/cache:/cache" -v "$root/scripts/stage-runtime.sh:/stage-runtime.sh:ro" \
  -w /work/source node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb \
  sh /stage-runtime.sh
rm -rf .stage/runtime .stage/web
mv "$work/runtime" .stage/runtime
mv "$work/web" .stage/web
