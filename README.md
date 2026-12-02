# EVE in a browser

A ZEDEDA **EVE node running inside a browser tab**. One page boots Linux
(compiled to WebAssembly), chroots the stock EVE pillar over an
EVE-shaped facade, onboards to a controller, and runs container
workloads pushed from that controller — download, verify, network
instance, ACLs, runc, the whole EVE pipeline, in a tab. The same kernel
also takes a k3s v1.37 node to `Ready`.

Status (2026-11-29, all verified end to end):

- **ZEDEDA**: the node onboards to a real ZEDEDA account from the page
  (address + API token + Connect; the page creates and activates the
  node), runs apps deployed from ZEDEDA, reboots on command, uploads
  device and app logs, and supports Edge View, collect-info and the
  ZEDEDA web shell (EVE's own debug service with sshd runs on the node).
- **Hosted**: a password-gated instance runs at https://www.eve-os.io
  ([docs/DEPLOY.md](docs/DEPLOY.md)).
- **Onboarding (lab)**: the browser node self-registers with a local
  [Adam](https://github.com/lf-edge/adam) controller in ~20 s, attests,
  and holds the full managed loop (config / info / metrics / certs)
  with a persistent device identity across page reloads.
- **Workloads**: `nginx:alpine` pushed from the controller runs inside
  the tab (containerd + runc, EVE's null hypervisor for containers).
- **App networking, out**: apps reach the real Internet through one
  WebSocket (the app fetched example.com: NAT → node stack → relay).
- **App networking, in**: EVE `PORTMAP` rules from the controller are
  relayed, so `curl http://localhost:8070/` on the host serving the
  page reaches nginx inside the tab. Mappings follow controller changes
  live. (TCP only for now; inbound UDP needs unkernel support.)
- **Several nodes per browser**: `?node=<slot>` gives each tab its own
  disk and device identity; each shows up as its own device in Adam.

## How it works

```
Browser tab                                   Host (Mac/PC)
┌───────────────────────────────────────┐    ┌──────────────────────────┐
│ page (web/main.js)                    │    │ web/server.mjs           │
│  stages · console · status · portmaps │    │  static files (Range)    │
│            │ vm.exec / vm.connect     │    │  Wisp relay  /wisp/   ───┼──► Internet
│ ┌─────────────────────────────────┐   │    │  inbound     /inbound    │    (apk, docker.io,
│ │ unkernel: Linux 7.3 on wasm     │   │    │  Adam API    /api/*      │     controllers…)
│ │  Web Worker, 2 CPUs (JSPI+SAB)  │   │    └─────────┬────────────────┘
│ │  aarch64 userland (kwemu JIT)   │   │              │ docker exec
│ │ ┌─────────────────────────────┐ │   │    ┌─────────▼───────────┐
│ │ │ Alpine root (erofs, HTTP)   │ │   │    │ Adam controller     │
│ │ │ /eve = stock pillar 17.14.0 │ │   │    │ (container, :8080)  │
│ │ │   erofs + overlay + facade  │ │   │    └─────────────────────┘
│ │ │   zedbox, ~30 agents        │ │   │
│ │ │   app: nginx (runc, bn1)    │ │   │    IndexedDB: data disk per
│ │ └─────────────────────────────┘ │   │    node slot (identity, /persist)
│ └─────────────────────────────────┘   │
└───────────────────────────────────────┘
```

- **The guest** is [unkernel](https://github.com/pithings/unkernel):
  Linux compiled to one wasm module with a software aarch64 CPU (JIT),
  so the unmodified arm64 EVE pillar binaries run as-is. We build it
  from our fork, [zededa/eve-unkernel](https://github.com/zededa/eve-unkernel),
  with ~30 extra kernel options EVE and k3s need (cgroup controllers,
  bridge + netfilter, ipsets, BPF device cgroup, CFS bandwidth —
  [kernel-config-eve.fragment](kernel-config-eve.fragment) records each
  with its reason).
- **EVE itself is bit-for-bit stock**: the `lfedge/eve-pillar:17.14.0`
  rootfs is served as a read-only erofs disk, mounted under a writable
  overlay. Everything EVE expects from the rest of EVE-OS is a thin
  facade built at boot by the page: a `zboot` shim over loop devices, a
  `/bin/eve` hook shim, containerd/runc from Alpine, a full xtables
  userland, `/run/eve-hv-type=null`, a static device-port config, and a
  generated soft serial (no hardware serial in a wasm guest). The
  complete recipe is the staged script in [web/main.js](web/main.js),
  which is a port of the Node harness [scripts/eve-run.mjs](scripts/eve-run.mjs).
- **All networking rides one WebSocket** to a tiny
  [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) relay in
  `server.mjs`: the guest's user-mode TCP/IP stack multiplexes every
  connection (controller polls, apk, registry pulls, app egress) over
  it, and the relay opens the real sockets — so the node's public IP is
  the relay host's. The guest address `10.0.2.2` maps to the relay
  host's loopback, which is how it reaches local controllers. Inbound
  has no protocol path, so the relay plays the uplink for `PORTMAP`
  rules: it listens on the mapped port and splices each connection into
  the guest via the SDK's vsock channel.
- **Persistence** is an IndexedDB-backed data disk per node slot: the
  device identity (`/config`), `/persist`, and the pillar overlay all
  live there, so a reload warm-boots the same device in ~3 min.

## Running it

The quickest way is the published container image, which carries
everything (page, relay, EVE disk images) and offers ZEDEDA as the
controller:

```bash
docker run --rm -p 127.0.0.1:8090:8090 ghcr.io/zededa/eve-browser   # then open http://localhost:8090
```

To build and run from source instead (also for the Adam local lab):

Prerequisites on the host: Node ≥ 20, Docker (for the Adam
controller), and the large artifacts in place (see below).

```bash
# 1. Adam with real PKI (once): container evek-adam on 127.0.0.1:8080
scripts/gen-adam-pki.sh        # CA + server/signing/encrypt certs + eve-config seed

# 2. stock EVE services grafted beside pillar (device logs, edgeview);
#    optional — without them those two features are off
scripts/extract-eve-services.sh 17.14.0
scripts/build-services-erofs.sh    # packs them as share/services.erofs (a disk the page attaches)

# 3. the page
cd web && npm install && node server.mjs    # http://localhost:8090/
```

Open the page, pick a controller in the **Controller card** (Adam
local lab, eve-orchestrator, or a ZEDEDA zedcloud account — for
zedcloud an API token pasted there stays in page memory and registers
the node, creating the ARM64 **EVE-in-a-browser** model, an `eveb-net`
network or a project if the account lacks them), press
**Create node and start**. Stages tick through boot → facade → register → onboard →
app; the right panel shows the device UUID, app state and live port
mappings. "fresh device" wipes the slot's disk (new identity, new
serial, controller choice unlocked); **New node ↗** opens an extra
node in a new tab; `?config=<dir>` picks a custom seed under `share/`.
For a public deployment (hosted mode, TLS, egress allowlist) see
[docs/DEPLOY.md](docs/DEPLOY.md).

**Recommended browser: Chrome.** Safari 27+ works too (a node ran in
Safari 27.2). The page needs JSPI (Chrome 137 or later); with cross-origin
isolation (the server sends COOP/COEP) the guest gets 2 CPUs in a Web
Worker.

### The network relay on your own computer

By default a node's traffic goes through the relay of the site that
serves the page. It can go through your own computer instead:

```bash
cd web && npm install && node local-relay.mjs   # ws://127.0.0.1:8091
```

then choose **More → Network → Through this computer** on the page (per
browser; it applies at the next start). The node's traffic then leaves
from your network: your LAN and internal orchestrators are reachable, the
site's allowlist doesn't apply, and apps' port maps listen on your
computer (`http://localhost:<port>`), also on a hosted site. The relay
accepts only pages from `https://www.eve-os.io` and the local page server
(`EVEK_RELAY_ORIGINS` changes the list), so other websites can't use it
to reach your network. Chrome may ask once whether the site may connect
to your computer. If the relay isn't running, the node's start fails
with a message saying so rather than falling back to the site.

### Tests and CI

```bash
cd web && npm test        # relay (TCP, UDP, credit, allowlist, origin check) and hosted-mode server
```

GitHub Actions ([.github/workflows/ci.yml](.github/workflows/ci.yml))
runs the syntax checks and tests on every push and pull request. On
`main` and `v*` tags it also builds the EVE disk images from the
published lfedge images and pushes the container image to
`ghcr.io/zededa/eve-browser` (`latest`, `sha-<commit>`, and the version
for tags), for linux/amd64 and linux/arm64.

Two tests for a deployed copy of the site (see [docs/DEPLOY.md](docs/DEPLOY.md)):
`web/smoke-site.mjs` (sign-in, downloads, disk formats, relay, API proxy)
and `web/e2e/zedcloud-boot.mjs`, which boots a real node in headless
Chromium against a ZEDEDA account and deletes it after. The second needs
an API token: run it from your own machine or a private CI repository,
not from this public one's secrets.

## Repository layout

| Path | What |
|---|---|
| `web/` | The page: `server.mjs` (static + relay + Adam API), `relay.mjs` (Wisp relay + inbound port maps), `local-relay.mjs` (the relay alone, for your own computer), `main.js` (boot orchestration = the facade recipe), `index.html` |
| `web-ready/` | Artifacts the page serves: `unkernel.wasm` (our kernel build), Alpine erofs, data-disk template |
| `share/` | `pillar.erofs` (stock pillar rootfs, rebuilt from the image — gitignored), `eve-config*/` controller seeds, `k3s` binary (gitignored) |
| `scripts/` | `eve-run.mjs` (Node harness, the reference recipe), k3s harnesses, Adam PKI generator, kernel-fixup scripts |
| `adam/` | `nginx-app.json` (the pushed EdgeDevConfig: datastore, volume, network instance, app, ACLs + PORTMAP), `run/` controller state (gitignored) |
| `pillar/image/` | Extracted `lfedge/eve-pillar:17.14.0-arm64` fs (gitignored, derived) |
| `docker/` | The Linux build container for unkernel (LLVM 22, Zig, Node 24) |
| `kernel-config-eve.fragment` | Every kernel option added for EVE/k3s, with reasons |
| `spike/` | The original handoff document and probe scripts |
| `docs/design/` | Design and roadmap documents |

## The unkernel dependency

Two halves, deliberately separate:

- **SDK (JS)**: the page uses the published `unkernel` npm package
  (pinned in `web/package.json`) for `createKernel`, disks, the network
  stack and the vsock channel. It is served from `node_modules` as-is.
- **Kernel (wasm)**: we do *not* use the npm package's bundled kernel —
  the page passes our own `web-ready/unkernel.wasm`, built from
  upstream [pithings/unkernel](https://github.com/pithings/unkernel)
  plus our kernel-config commits in
  [zededa/eve-unkernel](https://github.com/zededa/eve-unkernel) (the
  config is also recorded in [kernel-config-eve.fragment](kernel-config-eve.fragment)). Rebuild:
  clone it to `unkernel/`, then `docker/run.sh` → `kernel/build.sh all`,
  and copy `vendor/build/{bundle,distro,disk}` outputs into `web-ready/`
  (`scripts/apply-ipset-hashnet.sh` shows the config-fixup + rebuild
  pattern; config changes are fixups to the `kw_defconfig` patch).

SDK and kernel must come from the same unkernel release line (the
host↔kernel ABI is versioned).

## Important details and caveats

- **Controller seeds**: only the ZEDEDA seed is in git (EVE's public
  standard onboarding cert and CA roots). The Adam and eve-orchestrator
  lab seeds carry keys from your own controller install, so they are
  generated locally and gitignored: [share/LAB-SEEDS.md](share/LAB-SEEDS.md).
- **Controller config is code**: the page re-pushes `adam/nginx-app.json`
  to Adam on every boot — edit the file, not just Adam. Adam wants
  plain-Go JSON (numeric enums), and a network instance **must** carry
  `"ipType": 1` or its whole `ip` block is silently ignored.
- **Facade gotchas** (each cost a debug cycle; details in git history):
  the data disk must keep > 4 GiB free or EVE runs a slow clear-space
  loop; `/dev/loopN` nodes must be mknod'ed; `net.ipv4.ip_forward=1`;
  never start a user containerd (pillar spawns its own and fatals if it
  exits); processes started via the page's exec channel need `setsid`
  to survive it.
- **Edition**: the node runs EVE's standard pillar (the build EVE-KVM
  uses) with the `null` hypervisor: container apps only, no k3s. The
  Kubernetes edition (EVE-K / ZKS) is parked with a plan in
  [docs/design/node-roadmap.md](docs/design/node-roadmap.md).
- **Limits**: no inbound connections to the guest except relayed
  PORTMAPs (TCP only; outbound UDP works, from the node and from apps);
  no KubeVirt/Longhorn/TPM (containers only);
  floating point stays interpreted, so CPU-bound apps are slow; one
  node per browser profile per slot (Web Lock guards the disk).
- **App limits**: the CPU runs Armv8.0-A with FP/AdvSIMD plus AES, PMULL,
  SHA1/2/512/3, CRC32 and LSE (unkernel SDK); a binary built for a newer
  CPU stops with SIGILL (`dmesg`: `unhandled trap sig=4 … insn=…`).
  Apps get about 1.3 GiB of memory (EVE's cgroup takes 650 MiB of the
  tab's 2 GiB). During a ~300 MB image pull the node's controller pings
  timed out and ZEDEDA showed the node as suspect.
- **Security**: by default the relay is an open outbound proxy bound to
  loopback, for the local lab. Anything public must run hosted mode
  (`EVEK_HOSTED=1`: egress allowlist, same-Origin WebSockets, budgets)
  behind TLS — [docs/DEPLOY.md](docs/DEPLOY.md).

## License

Copyright 2026 ZEDEDA, Inc. Licensed under the
[Apache License, Version 2.0](LICENSE).

Third-party components in the repository keep their own licenses, listed
in [NOTICE](NOTICE): mainly the kernel bundle `web-ready/unkernel.wasm`
(Linux and unkernel, GPL-2.0; source in [zededa/eve-unkernel](https://github.com/zededa/eve-unkernel)) and the
Alpine image next to it, plus EVE's onboarding certificates (Apache-2.0)
and a public CA bundle (MPL-2.0) in `share/eve-config-zedcloud/`.

## Related repositories

- https://github.com/pithings/unkernel — upstream unkernel
- https://github.com/zededa/eve-unkernel — our kernel tree (upstream plus the EVE kernel config; the source of `web-ready/unkernel.wasm`)
- https://github.com/lf-edge/adam — the dev controller for the local lab
- eve-orchestrator — ZEDEDA's lightweight controller (in development, not yet public; see the design doc for onboarding plans)
- https://github.com/lf-edge/eve — EVE-OS (pillar 17.14.0 is used stock)

## Next

- Controller onboarding (Adam, eve-orchestrator, ZEDEDA) and its
  decisions log: [docs/design/controller-onboarding.md](docs/design/controller-onboarding.md).
- The node itself and the parked work (EVE-K / ZKS and Helm, clustering
  several tabs, UDP): [docs/design/node-roadmap.md](docs/design/node-roadmap.md).
