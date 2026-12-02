#!/bin/sh
# Run the backend and restart checks as an unprivileged Linux user with no network.
set -eu
cd "$(dirname "$0")/.."
root=$(pwd)
image='oven/bun:1.4.5-debian@sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa'
if [ "$#" -gt 0 ]; then
  case "$1" in /*) archive=$1 ;; *) archive=$root/$1 ;; esac
  test -f "$archive"
  set -- -v "$archive:/input/package.tar.gz:ro"
else
  test -f .acde/backend/src/server.js
  set -- -v "$root/.acde/backend:/opt/snapotter:ro"
fi
exec docker run --rm --init --platform linux/amd64 --network none --user 1000:1000 \
  -v "$root/scripts:/tests:ro" "$@" "$image" sh -ec '
    if [ -f /input/package.tar.gz ]; then
      package=$(mktemp -d)
      tar -xzf /input/package.tar.gz -C "$package"
      exec bun /tests/package-check.mjs "$package/backend"
    fi
    exec bun /tests/package-check.mjs /opt/snapotter
  '
