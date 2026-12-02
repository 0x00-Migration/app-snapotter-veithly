#!/bin/sh
set -eu
native=$1
chmod 755 "$native"
mkdir -p "$native/commands"
for name in ffmpeg ffprobe qpdf gs valkey-server valkey-cli exiftool; do
  cp "$(dirname "$0")/native-command" "$native/commands/$name"
  chmod 755 "$native/commands/$name"
done
