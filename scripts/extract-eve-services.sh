#!/usr/bin/env bash
# Extract the stock EVE services a browser node grafts next to pillar
# (on real EVE-OS each is its own container) into share/, where the page
# serves them to the guest:
#   share/newlog/   newlogd (lfedge/eve-newlog) + memlogd, logwrite
#                   (linuxkit/memlogd) — device logs to the controller
#   share/edgeview/ edge-view + edge-view-init.sh (lfedge/eve-edgeview)
# The binaries are derived data and gitignored; re-run after cloning or
# when moving to a new EVE release (versions must match the pillar).
set -euo pipefail
cd "$(dirname "$0")/.."
EVE=${1:-17.14.0}
MEMLOGD=${2:-linuxkit/memlogd:v1.3.0}   # what EVE's rootfs.yml pins

extract() { # image dest-dir file...
  local img=$1 dest=$2; shift 2
  docker pull -q --platform linux/arm64 "$img" >/dev/null
  local c; c=$(docker create --platform linux/arm64 "$img" /bin/true)
  mkdir -p "$dest"
  for f in "$@"; do docker cp "$c:$f" "$dest/" ; done
  docker rm "$c" >/dev/null
}

extract "lfedge/eve-newlog:${EVE}-arm64"   share/newlog   /usr/bin/newlogd
extract "$MEMLOGD"                          share/newlog   /usr/bin/memlogd /usr/bin/logwrite
extract "lfedge/eve-edgeview:${EVE}-arm64" share/edgeview /usr/bin/edge-view /usr/bin/edge-view-init.sh
chmod +x share/newlog/* share/edgeview/*
ls -la share/newlog share/edgeview
