#!/usr/bin/env bash
# Rebuild share/pillar.erofs (the stock EVE pillar rootfs as a read-only
# erofs image the page serves) from the published container image. The
# file is ~80 MB of derived data and gitignored; run this after cloning
# or to move to a new pillar release. Requires Docker.
set -euo pipefail
cd "$(dirname "$0")/.."
IMG=${1:-lfedge/eve-pillar:17.14.0-arm64}

echo "extracting $IMG …"
c=$(docker create --platform linux/arm64 "$IMG" /bin/true)
trap 'docker rm -f "$c" >/dev/null 2>&1 || true' EXIT
rm -rf pillar/image && mkdir -p pillar/image
docker export "$c" | tar -x -C pillar/image

echo "packing share/pillar.erofs …"
mkdir -p share
# zstd, not lz4: the browser kernel's erofs lz4 path fails reads with
# -ENOMEM (pillar's binaries then segfault). Alpine's erofs-utils has no
# zstd, Debian's has.
docker run --rm -v "$PWD/pillar/image:/in:ro" -v "$PWD/share:/out" -e DEBIAN_FRONTEND=noninteractive debian:trixie-slim sh -c \
  'apt-get -qq update >/dev/null && apt-get -qq install -y --no-install-recommends erofs-utils >/dev/null &&
   mkfs.erofs -z zstd /out/pillar.erofs.new /in && mv /out/pillar.erofs.new /out/pillar.erofs'
ls -la share/pillar.erofs
echo "done — boot a node once to confirm the kernel mounts it"
