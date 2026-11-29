#!/bin/sh
# Add CONFIG_IP_SET_HASH_NET to the kw_defconfig patch (fixup + rebase),
# re-export the series, and rebuild everything. Run inside the build
# container (docker/run.sh scripts/apply-ipset-hashnet.sh ... but note the
# script lives in the project, so pass it via stdin or bake the commands).
set -eu
cd /work/unkernel
K=vendor/src/linux-wasm-kernel
BASE=7595a62d45ee1a2297eafa5f2ef5d0a45142d84d
G() { git -C "$K" -c user.name=unkernel -c user.email=unkernel@localhost -c core.abbrev=11 "$@"; }
if ! grep -q IP_SET_HASH_NET "$K/arch/wasm/configs/kw_defconfig"; then
  DEFCONFIG_COMMIT=$(G log --format='%H %s' | awk '/wasm: add kw_defconfig$/{print $1}')
  cat >> "$K/arch/wasm/configs/kw_defconfig" <<'CFG'
# EVE-K: zedrouter's NI reconciler creates hash:net ipsets (ipv4.local /
# ipv6.local hold the network instance's local subnets); without the type
# the NI fails and dnsmasq for the app bridge never starts
CONFIG_IP_SET_HASH_NET=y
CFG
  G commit -aq --fixup="$DEFCONFIG_COMMIT"
  G rebase --autosquash "$BASE"
  echo "rebase done"
fi
rm -f kernel/patches/linux/*.patch
G format-patch -N -o /work/unkernel/kernel/patches/linux "$BASE"..kw-arm64-user | tail -1
kernel/build.sh all
echo BUILD-DONE
grep -c "CONFIG_IP_SET_HASH_NET=y" vendor/build/*/.config vendor/build/**/.config 2>/dev/null || true
