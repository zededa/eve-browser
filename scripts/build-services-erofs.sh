#!/usr/bin/env bash
# Build share/services.erofs: the stock EVE services that run beside pillar
# (device logs: memlogd, logwrite, newlogd; Edge View: edge-view and its
# init script), packed as a read-only erofs image the page attaches as an
# HTTP disk. The node copies them onto its disk at boot, so it needs
# nothing from the relay's machine and works with any relay.
# Input: share/newlog/ and share/edgeview/ from scripts/extract-eve-services.sh.
# Derived data, gitignored; rebuild for a new EVE release. Requires Docker.
set -euo pipefail
cd "$(dirname "$0")/.."
for f in newlog/memlogd newlog/logwrite newlog/newlogd edgeview/edge-view edgeview/edge-view-init.sh; do
  [ -x "share/$f" ] || { echo "missing share/$f: run scripts/extract-eve-services.sh first" >&2; exit 1; }
done
WORK=$(mktemp -d)
trap 'rm -rf "${WORK:?}"' EXIT
mkdir -p "$WORK/in"
cp -a share/newlog share/edgeview "$WORK/in/"
# uncompressed, like debug.erofs: the browser kernel's erofs lz4 path is
# unreliable, and Range reads fetch only the blocks the node reads
docker run --rm -v "$WORK/in:/in:ro" -v "$PWD/share:/out" alpine:3.21 sh -c \
  'apk add -q erofs-utils && mkfs.erofs -L eve-services /out/services.erofs.new /in && mv /out/services.erofs.new /out/services.erofs'
ls -la share/services.erofs
