#!/usr/bin/env bash
# Build share/debug.erofs: EVE's debug service (sshd, collect-info and the
# support tools) from the published container image, as a read-only erofs
# image the page attaches as a third HTTP disk (uncompressed, see below). Over HTTP Range the node
# fetches only the blocks it reads, so the 96 MB image costs a few MB.
# Derived data, gitignored; re-run after cloning or for a new EVE release
# (keep it on the same version as the pillar). Requires Docker.
set -euo pipefail
cd "$(dirname "$0")/.."
IMG=${1:-lfedge/eve-debug:17.14.0-arm64}
WORK=$(mktemp -d)
trap 'rm -rf "${WORK:?}"; docker rm -f "${c:-}" >/dev/null 2>&1 || true' EXIT

echo "extracting $IMG …"
docker pull -q --platform linux/arm64 "$IMG" >/dev/null
c=$(docker create --platform linux/arm64 "$IMG" /bin/true)
mkdir -p "$WORK/image"
# device nodes are skipped: the node binds its own /dev over that dir
docker export "$c" | tar -x --exclude 'dev/*' -C "$WORK/image"
# mount points the node binds host paths onto (EVE's build.yml binds)
mkdir -p "$WORK/image"/{hostfs,hostroot/etc,config,persist,run,tmp,dev,sys,proc,containers,debug,root/.ssh}

echo "packing share/debug.erofs …"
mkdir -p share
# uncompressed: the browser kernel's erofs lz4 path fails on this image
# (-ENOMEM in z_erofs_lz4_decompress); Range reads keep the cost to the
# blocks a node actually reads
docker run --rm -v "$WORK/image:/in:ro" -v "$PWD/share:/out" alpine:3.21 sh -c \
  'apk add -q erofs-utils && mkfs.erofs /out/debug.erofs.new /in && mv /out/debug.erofs.new /out/debug.erofs'
ls -la share/debug.erofs
