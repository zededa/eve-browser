#!/usr/bin/env bash
# Run a command inside the unkernel build container.
#   docker/run.sh                 interactive shell
#   docker/run.sh ./setup.sh      run setup
# The repo is bind-mounted at /work/unkernel; vendor/ lives on the named
# volume evek-vendor (kernel tree, toolchain, build outputs) for native
# filesystem speed.
set -euo pipefail
cd "$(dirname "$0")/.."

IMG=evek-unkernel-build
docker volume create evek-vendor >/dev/null

exec docker run --rm -it \
  -v "$PWD/unkernel:/work/unkernel" \
  -v evek-vendor:/work/unkernel/vendor \
  -w /work/unkernel \
  -e JOBS="${JOBS:-}" \
  "$IMG" "${@:-/bin/bash}"
