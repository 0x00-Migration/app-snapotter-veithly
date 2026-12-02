#!/bin/sh
# Stages relocatable Linux binaries; the application never needs a container.
set -eu
out=/payload
pg=usr/lib/postgresql/17
mkdir -p "$out/bin" "$out/lib" "$out/$pg/bin" "$out/usr/share" "$out/licenses"
for name in initdb postgres pg_ctl pg_isready; do
  cp "/$pg/bin/$name" "$out/$pg/bin/"
done
cp -a "/$pg/lib" "$out/$pg/"
# The desktop's small metadata queries don't use PostgreSQL's LLVM JIT.
rm -rf "$out/$pg/lib/bitcode"
rm -f "$out/$pg/lib/llvmjit.so" "$out/$pg/lib/llvmjit_types.bc"
mkdir -p "$out/usr/share/postgresql"
cp -a /usr/share/postgresql/17 "$out/usr/share/postgresql/"
for name in valkey-server valkey-cli qpdf gs; do
  cp -L "/usr/bin/$name" "$out/bin/"
done
# Ghostscript reads fonts, initialization scripts and ICC profiles at runtime.
for name in ghostscript fonts color poppler; do
  if [ -d "/usr/share/$name" ]; then cp -a "/usr/share/$name" "$out/usr/share/"; fi
done
for cmap in "$out"/usr/share/ghostscript/*/Resource/CMap; do
  rm "$cmap"
  ln -s ../../../fonts/cMap "$cmap"
done
# exiftool is an optional program. Include the Perl runtime and ExifTool's modules.
cp -L /usr/bin/perl /usr/bin/exiftool "$out/bin/"
mkdir -p "$out/perl"
cp -a /usr/share/perl5/Image "$out/perl/"
perl -e 'print "$^V\n"' > "$out/perl-version"
for dir in /usr/share/perl/* /usr/lib/x86_64-linux-gnu/perl/*; do
  [ -d "$dir" ] || continue
  [ -L "$dir" ] && continue
  cp -a "$dir/." "$out/perl/"
done
# Use the target OS's glibc and retain every other resolved ELF dependency.
# Dereference SONAME links so the copied files are self-contained.
find "$out/bin" "$out/$pg" "$out/perl" -type f -exec ldd {} + 2>/dev/null \
  | awk '/=> \// { print $3 }' | sort -u \
  | while IFS= read -r lib; do
    case "${lib##*/}" in
      libc.so.*|libm.so.*|libpthread.so.*|libdl.so.*|librt.so.*|libresolv.so.*|libutil.so.*|libanl.so.*|ld-linux-*) continue ;;
    esac
    cp -L "$lib" "$out/lib/${lib##*/}"
  done
# Include the distro's upstream/source locations and notices, also for ELF dependencies.
{
  for pkg in postgresql-17 valkey-server valkey-tools qpdf ghostscript libgs10-common poppler-data fonts-urw-base35 fonts-droid-fallback libimage-exiftool-perl perl perl-base perl-modules-5.40; do
    dpkg-query -W "$pkg" >/dev/null 2>&1 && printf '%s\n' "$pkg" || :
  done
  for lib in "$out"/lib/*; do dpkg-query -S "*/${lib##*/}" 2>/dev/null | cut -d: -f1 || :; done
} | sort -u | while IFS= read -r pkg; do
  [ -n "$pkg" ] || continue
  dpkg-query -W -f='${binary:Package}\t${Version}\t${source:Package}\t${source:Version}\n' "$pkg"
  if [ -f "/usr/share/doc/$pkg/copyright" ]; then
    cp -L "/usr/share/doc/$pkg/copyright" "$out/licenses/$pkg.txt"
  fi
done > "$out/licenses/packages.tsv"
