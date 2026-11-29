# EVE-K Lite in a browser (unkernel) — handoff notes

Goal: a web page that boots a Linux node in the tab, runs k3s, runs ZEDEDA pillar (zedagent),
onboards to a dev controller, and runs container workloads pushed from the controller.
Containers only. No KubeVirt, no Longhorn, no TPM.

## Findings from a 2026-11-27 spike (unkernel 0.2.0-261127-3b71fa5, Node 24)

Works out of the box in the stock unkernel kernel (Linux 7.3.4, aarch64 userland):
- boot to shell 136 ms (Node); Alpine 3.24 distro via `fetchDistro("alpine")`
- namespaces: net, pid, mnt, user (as root; the distro default user is uid 1000, use sudo)
- veth pairs, overlayfs, tmpfs, ext4, erofs, 9p, FUSE; cgroup v2 mounted at /sys/fs/cgroup
- outbound TCP from the guest (directBackend in Node, Wisp in the browser)
- unmodified k3s v1.37.2 arm64 binary: certs + kine + apiserver come up in ~2 s

Blocked by kernel config (cannot be worked around from userland; tried bind mounts and a
tmpfs fake, runc checks the cgroup2 fs magic and kubelet uses openat2 without xdev):
- cgroup controllers: only `pids`. Need `cpu`, `cpuset`, `memory`.
- no bridge, no vxlan, no netfilter (/proc/net/ip_tables_names absent)

## Step 1: rebuild the unkernel kernel

Fork https://github.com/pithings/unkernel. Build needs Linux x86-64/arm64, Zig 0.16,
Node 24, clang 21+ (see README "Build it yourself"). Add to the kernel config:

    CONFIG_CGROUP_SCHED=y CONFIG_FAIR_GROUP_SCHED=y CONFIG_CPUSETS=y CONFIG_MEMCG=y
    CONFIG_BLK_CGROUP=y CONFIG_CGROUP_DEVICE=y CONFIG_CGROUP_FREEZER=y
    CONFIG_BRIDGE=y CONFIG_BRIDGE_NETFILTER=y CONFIG_VETH=y
    CONFIG_NETFILTER=y CONFIG_NF_TABLES=y CONFIG_NF_CONNTRACK=y CONFIG_NF_NAT=y
    CONFIG_NFT_COMPAT=y CONFIG_IP_NF_IPTABLES=y CONFIG_IP_NF_NAT=y CONFIG_IP_NF_FILTER=y
    CONFIG_NETFILTER_XT_MATCH_COMMENT=y CONFIG_NETFILTER_XT_MATCH_CONNTRACK=y
    CONFIG_NETFILTER_XT_MATCH_MULTIPORT=y CONFIG_NETFILTER_XT_MATCH_ADDRTYPE=y
    CONFIG_NETFILTER_XT_MARK=y CONFIG_IP_SET=y (optional) CONFIG_VXLAN=n (not needed)

Verify in the guest: `cat /sys/fs/cgroup/cgroup.controllers` shows cpu cpuset memory pids;
`ip link add br0 type bridge` succeeds; `/proc/net/ip_tables_names` exists.

## Step 2: k3s Ready

Flags that got the apiserver up on the stock kernel (keep until bridge/netfilter work):

    k3s server --flannel-backend=none --disable-kube-proxy --disable-network-policy \
      --disable=coredns,servicelb,traefik,local-storage,metrics-server \
      --snapshotter=native --data-dir=/var/lib/rancher/k3s \
      --kubelet-arg=cgroups-per-qos=false --kubelet-arg=enforce-node-allocatable= \
      --kubelet-arg=fail-swap-on=false

CNI: start with ptp + host-local (veth only). Once bridge + netfilter exist, drop the
disable flags and use the default flannel host-gw or the bridge CNI; kube-proxy in iptables
or nftables mode; re-enable coredns.
Memory: default guest RAM is 2 GB; k3s + a couple of pods fits. 1 CPU in Node; `cpus: 2-4`
in the browser with the SMP bundle.

## Step 3: pillar / zedagent

- Build pillar static for arm64 (same as EVE's lf-edge/eve pillar container, extract binaries).
- Create an "EVE-shaped" rootfs layer over Alpine/Debian: /persist, /config, /run/eve,
  /hostfs expectations, device-steps zedagent needs. Software-only onboarding cert,
  no TPM (attestation reports unavailable).
- Persistent state: in the browser the root is an overlay on an IndexedDB-backed ext4
  disk, so /persist survives reloads. Call `navigator.storage.persist()` in the page.
- Network: outbound only. Controller HTTPS works through a Wisp relay; self-host one
  (wisp-js/server or Epoxy). No inbound; app UIs reach the page via vsock (`vm.connect`).

## Step 4: the page

- Host unkernel.wasm, the distro .erofs (range-read), and the k3s + pillar overlay layer.
- `createKernel({ distro, net: wispBackend([ourRelay]), cpus, display? })`
- Terminal via xterm.js on `vm.onOutput` / `vm.write`; a status panel polling
  `k3s kubectl get nodes,pods -A` through `vm.exec`.
- Snapshots (`encodeSnapshot`) can make "reboot" resume with k3s already Ready.

## Known limits to keep in mind
- No ptrace/seccomp in the guest (strace/gdb do not work; containerd must not require seccomp).
- No IPv6, UDP only DHCP/DNS; no inbound connections.
- FP stays interpreted even under the JIT; CPU-bound pods will be slow.
- Only one kernel per JS thread.

## Probe scripts
probe.mjs / probe2.mjs / probe3.mjs: feature probes. k3s.mjs: mounts ./share via 9p,
copies k3s in, launches it, polls the log every 30 s.
