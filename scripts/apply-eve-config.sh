#!/usr/bin/env bash
# Apply the EVE-K config additions to the unkernel kernel tree as fixups
# of the kw_defconfig and SMP patches (run inside the build container).
set -euo pipefail
cd /work/unkernel
K=vendor/src/linux-wasm-kernel
G="git -C $K -c user.name=unkernel -c user.email=unkernel@localhost"

DEFCONFIG_COMMIT=$($G log --format='%H %s' | awk '/wasm: add kw_defconfig$/{print $1}')
SMP_COMMIT=$($G log --format='%H %s' | awk '/wasm: SMP$/{print $1}')
BASE=7595a62d45ee1a2297eafa5f2ef5d0a45142d84d
echo "defconfig commit: $DEFCONFIG_COMMIT, smp commit: $SMP_COMMIT"

if grep -q "EVE-K" $K/arch/wasm/configs/kw_defconfig; then
    echo "already applied"; exit 0
fi

cat >> $K/arch/wasm/configs/kw_defconfig <<'EOF'

# EVE-K (k3s node): the cgroup controllers kubelet and runc need. cpuset
# is SMP-only (CPUSETS depends on SMP) and lives in kw_smp.config.
CONFIG_CGROUP_SCHED=y
CONFIG_FAIR_GROUP_SCHED=y
CONFIG_MEMCG=y
CONFIG_BLK_CGROUP=y
CONFIG_CGROUP_DEVICE=y
CONFIG_CGROUP_FREEZER=y
# EVE-K: bridge + netfilter for the CNI and kube-proxy's iptables mode
# (MASQUERADE/REJECT/statistic/mangle are what kube-proxy and the bridge
# CNI's ipMasq insert).
CONFIG_BRIDGE=y
CONFIG_BRIDGE_NETFILTER=y
CONFIG_NETFILTER=y
CONFIG_NETFILTER_ADVANCED=y
CONFIG_NF_CONNTRACK=y
CONFIG_NF_NAT=y
CONFIG_NF_TABLES=y
CONFIG_NFT_COMPAT=y
CONFIG_NETFILTER_XTABLES=y
# this kernel gates the iptable_* table modules behind legacy switches
CONFIG_NETFILTER_XTABLES_LEGACY=y
CONFIG_IP_NF_IPTABLES_LEGACY=y
CONFIG_NETFILTER_XT_MARK=y
CONFIG_NETFILTER_XT_MATCH_COMMENT=y
CONFIG_NETFILTER_XT_MATCH_CONNTRACK=y
CONFIG_NETFILTER_XT_MATCH_MULTIPORT=y
CONFIG_NETFILTER_XT_MATCH_ADDRTYPE=y
CONFIG_NETFILTER_XT_MATCH_STATISTIC=y
CONFIG_IP_NF_IPTABLES=y
CONFIG_IP_NF_FILTER=y
CONFIG_IP_NF_NAT=y
CONFIG_IP_NF_MANGLE=y
CONFIG_IP_NF_TARGET_MASQUERADE=y
CONFIG_IP_NF_TARGET_REJECT=y
# EVE-K: nf_tables ip family and expressions, for iptables-nft and
# kube-proxy nftables mode (NF_TABLES and NFT_COMPAT alone give no family)
CONFIG_NF_TABLES_IPV4=y
CONFIG_NFT_CT=y
CONFIG_NFT_NAT=y
CONFIG_NFT_MASQ=y
CONFIG_NFT_REJECT=y
CONFIG_NFT_LIMIT=y
CONFIG_NFT_LOG=y
CONFIG_NFT_NUMGEN=y
# EVE-K: kubelet writes /proc/sys/kernel/keys/root_maxkeys at start and
# fails hard without the key retention service
CONFIG_KEYS=y
# EVE-K: runc on cgroup v2 enforces the device cgroup with BPF_CGROUP_DEVICE
# programs; without these every pod sandbox fails at create
CONFIG_BPF_SYSCALL=y
CONFIG_CGROUP_BPF=y
# EVE-K: cgroup v2 cpu.max exists only with CFS bandwidth control; runc
# writes it for every container with a CPU limit
CONFIG_CFS_BANDWIDTH=y
EOF
$G commit -a --fixup="$DEFCONFIG_COMMIT" -q

cat >> $K/arch/wasm/configs/kw_smp.config <<'EOF'
# EVE-K: the cpuset controller for kubelet (CPUSETS depends on SMP)
CONFIG_CPUSETS=y
EOF
$G commit -a --fixup="$SMP_COMMIT" -q

$G rebase --autosquash "$BASE"
echo "rebase done:"; $G log --oneline -3
