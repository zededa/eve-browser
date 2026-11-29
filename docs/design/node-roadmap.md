# The browser node: what it is, and what is parked

**Status**: living document · last updated 2026-11-29
**Scope**: the EVE node inside the tab (edition, services, networking).
Controller onboarding has its own doc:
[controller-onboarding.md](controller-onboarding.md).

Three larger topics were investigated on 2026-11-29 and **parked** for
later: the Kubernetes edition (EVE-K / ZKS), clustering several tabs, and
UDP. This doc keeps what was learned so the next session starts from
facts, not from scratch.

## 1. What the node is today

- **Edition: EVE's standard pillar, containers only.** The node runs the
  stock `lfedge/eve-pillar:17.14.0-arm64`, the same pillar build EVE-KVM
  and EVE-Xen ship, with hypervisor type `null` (`/run/eve-hv-type`).
  Apps from the controller are containers started by containerd + runc
  in the `eve-user-apps` namespace. There is no QEMU/KVM (a tab has no
  hardware virtualization) and no k3s. The version shown in ZEDEDA,
  `17.14.0-evek`, is our label.
- **Naming.** The project started as "EVE-K Lite" (handoff goal: k3s +
  pillar, containers only). The kernel work made k3s reach `Ready` in a
  tab, but the node itself was built on the standard pillar. The project
  and page are now called **EVE in a browser**; internal identifiers
  (`evek-…` storage names, the repo slug) keep the old prefix so existing
  nodes keep their disks.

### 1.1 EVE services on the node

Compared against EVE 17.14.0's `images/rootfs.yml.in` and pillar's
`device-steps.sh`:

| Service / agent | On the node | Notes |
|---|---|---|
| pillar (onboarding, network, storage, app agents) | yes, the agents EVE needs | stock binaries, started by the page |
| memlogd, newlogd, loguploader | yes | `vector.enabled=false` makes newlogd upload directly |
| edgeview | yes | client must match the EVE version |
| **debug** (sshd, support tools) | **yes, since 2026-11-29** | `lfedge/eve-debug:17.14.0` as `share/debug.erofs`, see 1.2 |
| **collect-info** (via edgeview-collectinfo.sh) | **yes, since 2026-11-29** | bundles in `/persist/eve-info` |
| watchdog | missing | a hung node stays hung until the tab reloads; next candidate |
| memory-monitor, watcher, diag, node-exporter | missing | low impact |
| containerd/runc, init, getty | replaced | Alpine packages / stand-ins |
| storage-init, sysctl | replaced | the page mounts the data disk and sets what EVE needs |
| vector | off on purpose | |
| qemu, vtpm, guacd, vcomlink | not possible | VM apps need hardware virtualization |
| wwan, usbmanager, ledmanager, zfsmanager, rngd, firmware, udev, grub/gpt, measure-config, apparmor, monitor | not applicable | hardware or kernel features a tab lacks |
| zedkube, kube, witness | not present | the Kubernetes edition, section 2 |

Not examined closely: `wstunnelclient`, `scepclient`, `mgmtproxy`.

### 1.2 Debug service and the ZEDEDA shell (done 2026-11-29)

The debug service runs as on a real device: its own root (the stock image
on `/dev/wdd`, uncompressed erofs because the wasm kernel's erofs lz4
path fails on it with `-ENOMEM`, plus a writable overlay), the host binds
from its `build.yml` (`/hostfs`, `/config`, `/persist`, `/run`,
`/run` as `/root/.ssh`), and EVE's cgroup `/eve/services/debug`
(collect-info.sh refuses to run elsewhere). Its `debug-services.sh`
starts sshd and the collect-info watcher.

The ZEDEDA (Cortex) shell flow, verified: Cortex starts an Edge View
session, asks Edge View for `tcp/localhost:22`, and sends a temporary
ed25519 key through `debug.enable.ssh`; pillar writes it to
`/run/authorized_keys` and flips its port-22 rule from REJECT to ACCEPT;
closing the shell revokes it. Three node-side fixes were needed: a
`localhost` entry in EVE's `/etc/hosts` (the image's file is empty),
`/run` mounted `755` (sshd's StrictModes refuses keys under a
world-writable `/root/.ssh`), and `/dev` bound recursively (no
`/dev/pts`, no terminal). Shell into an app container from there:
`nsenter -t <app pid> -m -u -i -n -p -r -w sh` (`ctr task exec` does not
enter the app's root).

## 2. Parked: the Kubernetes edition (EVE-K) and ZKS

**Why**: Helm charts and Kubernetes deployments from ZEDEDA (ZKS). It
would not add VMs: KubeVirt needs hardware virtualization too.

**What EVE-K needs** (EVE 17.14.0):
- **A pillar built with the `k` tag.** The standard pillar compiles
  `zedkube` as a stub (`pkg/pillar/cmd/zedkube/nokube.go`,
  `//go:build !k`). The k pillar is not published on its own; it would be
  extracted from the full image `lfedge/eve:17.14.0-k-arm64` (~1 GB
  compressed).
- **Two more services** (`images/modifiers/hv/k.yq`): `kube`
  (`lfedge/eve-kube:17.14.0-arm64`, ~150 MB compressed: k3s plus EVE's
  kube-init, which installs KubeVirt, CDI, Longhorn and Multus and pulls
  their images) and `witness` (`lfedge/eve-witness:17.14.0-arm64`).
- **Hypervisor type `kubevirt`**, which the node reports to ZEDEDA.

**How ZEDEDA uses it**: the node joins an edge-node cluster
(`zcli edge-node-cluster create --nodes=<node>:<interface>`). ZEDEDA's
normal app deployment keeps working: pillar's kubevirt backend
(`pkg/pillar/hypervisor/kubevirt.go`) turns container apps into k3s pods
(ReplicaSets) and VM apps into KubeVirt VMs. Helm charts are added
alongside. How ZKS connects to Rancher was not verified.

**What is already known to work**: k3s v1.37 reaches `Ready` on this
kernel in ~65 s (kernel config in `kernel-config-eve.fragment`; runner
`scripts/k3s-ready.mjs`). The eve-orchestrator work in this repo
(`scripts/orch-agent-test.mjs`, `evek-helm-agent`) shows k3s's embedded
helm-controller installing charts in a tab, for the orchestrator rather
than ZEDEDA.

**Risks**: memory (EVE-K is sized for far more than the tab's 2 GiB);
whether kube-init blocks on KubeVirt/Longhorn health (no `/dev/kvm`, no
iSCSI); image pulls from quay.io / registry.k8s.io (hosted allowlist);
boot time.

**Staged trial, with go/no-go after each stage**, on a fresh node slot:
1. Build the pieces (k pillar extracted from the EVE-K image, `kube` and
   `witness` as erofs disks like the debug service), boot with hv
   `kubevirt`. Go if k3s is `Ready` and memory fits; record what kube-init
   waits on.
2. Single-node edge-node cluster in ZEDEDA. Go if ZEDEDA shows it ready.
3. Deploy a Helm chart from ZEDEDA.

Fallback if stage 1 fails: plain k3s plus the orchestrator's Helm agent
(works today, but not managed by ZEDEDA).

## 3. Parked: clustering several tabs

**Blocked today by networking**: every node is `10.0.2.15` behind its
own user-space NAT, nothing can connect in (except TCP port maps), and
nodes cannot reach each other directly.

**Design**: a virtual LAN on a second network card (`eth1`), one address
per node (e.g. `10.10.0.0/24`), raw Ethernet frames switched either by
the relay (a WebSocket switch; works across machines) or between tabs of
one browser (BroadcastChannel; no server). The ZedVirtual-4G model
already has `eth1`, which would be the cluster interface.

**SDK facts** (unkernel `_chunks/index.d.mts`): one network device per
kernel; a raw-frame interface exists (`NetDevice.send(frame)`,
`Kernel.receiveFrame()`); **worker mode accepts only the built-in specs**
(`direct`, `wisp`), and the page needs worker mode for 2 CPUs. So this is
a change in our unkernel fork (a second NIC and/or a frame-level backend
spec), not only in the page.

**Limits even then**: several GB of browser memory for 3 nodes; hidden
tabs are throttled (etcd heartbeats); disk commits to browser storage
are slow (etcd waits on them).

**Order**: single-node EVE-K first, then the LAN on standard nodes (two
tabs pinging over `eth1`), then a 2–3 node EVE-K cluster.

## 4. UDP: outbound done, inbound parked

**Outbound works (2026-11-29)** with the unkernel SDK `0.2.0-261128-df6d726`,
which carries guest UDP flows over Wisp UDP streams (upstream "js: carry
the guest's UDP through the direct and Wisp backends (#47)"). The relay
in `web/server.mjs` already implemented Wisp UDP, so no relay change was
needed, and the kernel bundle did not need a rebuild (`include/kw_emu.h`
is unchanged since our fork point). Verified on a ZEDEDA-managed node:
DNS straight to `1.1.1.1:53` and NTP to `time.cloudflare.com` from the
node, DNS to `1.1.1.1` from inside an app container (through EVE's app
NAT), and a full boot with onboarding, app and port map unchanged. In
hosted mode UDP destinations go through the same allowlist as TCP (NTP
is on it; arbitrary DNS servers are not, and do not need to be: EVE
resolves through the gateway).

**Inbound UDP (UDP port maps) is parked**: the guest can only receive
datagrams on flows it opened. A port map needs the page to hand the
guest an unsolicited datagram, and `vm.connect()` and the relay's
`/inbound` are TCP only. Likely needs an SDK hook to inject datagrams
(or the virtual LAN of section 3, which carries any UDP between nodes
because the guest kernel handles it there).

## 5. Open questions

- Can kube-init run with KubeVirt/Longhorn disabled, or does EVE-K need
  a trimmed kube image ("Lite")?
- What memory ceiling can a tab's kernel have (memory64 / >2 GiB)?
- How does ZEDEDA's ZKS expose clusters to Rancher?
- Does Chrome throttle a worker-mode kernel in a hidden tab enough to
  break cluster heartbeats?
