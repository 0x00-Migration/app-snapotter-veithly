#!/bin/sh
# Start the installed package's backend as an unprivileged Linux user with no network.
set -eu
cd "$(dirname "$0")/.."
root=$(pwd)
test -f .acde/backend/src/server.js
docker run --rm --init --platform linux/amd64 --network none --user 1000:1000 \
  -v "$root/.acde/backend:/opt/snapotter:ro" -v "$root/scripts/acceptance.mjs:/opt/acceptance.mjs:ro" \
  oven/bun:1.4.5-debian@sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa sh -ec '
    umask 077
    work=$(mktemp -d)
    mkdir "$work/data" "$work/sockets"
    export ACDE_APP_DATA="$work/data" ACDE_APP_SOCKETS="$work/sockets" PORT=1349
    socket="$ACDE_APP_SOCKETS/$PORT.sock"
    cd "$ACDE_APP_DATA"
    bun --preload /opt/snapotter/src/acde-listen.js /opt/snapotter/src/server.js > "$work/backend.log" 2>&1 &
    backend=$!
    cleanup() {
      result=$?
      if [ "$result" != 0 ]; then tail -n 70 "$work/backend.log" >&2; fi
      kill -s TERM "$backend" 2>/dev/null || :
      wait "$backend" 2>/dev/null || :
      exit "$result"
    }
    trap cleanup EXIT
    i=0
    until [ -S "$socket" ]; do
      kill -0 "$backend"; i=$((i + 1)); test "$i" -lt 120; sleep 1
    done
    bun /opt/acceptance.mjs "$socket" /opt/snapotter
  '
