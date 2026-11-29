#!/usr/bin/env bash
# zcli against the lab's zedcloud account, with the credentials confined
# to a Docker volume the agent never reads: one-time setup (you, not the
# agent) logs in interactively inside the container —
#
#   docker volume create evek-zcli-config
#   docker run --rm -v evek-zcli-config:/cfg alpine chown -R 1000:1000 /cfg
#     # (zcli runs as uid 1000; a fresh volume is root-owned)
#   docker run -it --rm --platform linux/amd64 \
#     -v evek-zcli-config:/home/zcli/.config zededa/zcli
#   (inside)  zcli configure --server=zedcontrol.<cluster>.zededa.net ...
#             zcli login ...
#
# After that, every invocation here is a one-shot container that reads
# the stored session (~/.config/ZEDEDA/zcli.json on the volume). Revoke
# access any time: delete the token in the ZEDEDA UI, or
# `docker volume rm evek-zcli-config`.
# The caller's working directory is mounted at /work (and is the
# container's cwd), so file arguments (--manifest=…, export-manifest
# output) use plain relative paths.
set -euo pipefail
exec docker run --rm -i --platform linux/amd64 \
  -v evek-zcli-config:/home/zcli/.config \
  -v "$PWD":/work -w /work \
  zededa/zcli zcli "$@"
