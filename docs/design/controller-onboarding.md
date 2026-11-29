# Controller onboarding from the browser

**Status**: design + roadmap · living document
**Goal**: open the page, pick a controller — local Adam, a local or
hosted eve-orchestrator (ZEDEDA's lightweight controller, not yet public),
or a real zedcloud account — press Boot, and watch the node onboard and
run pushed apps. No terminal, no files to edit. Good enough to demo
EVE in a browser against a real orchestrator from one browser window in
under five minutes.

This doc records both **committed** work (phased, below) and the
**ideas parking lot**, so future sessions and discussions build on the
same state. Update it as decisions land. The node itself (edition, EVE
services, the debug shell) and the parked EVE-K / clustering / UDP work
are in [node-roadmap.md](node-roadmap.md).

## 1. Where we are

What a node needs to onboard is already fully parameterized; only the
selection is not yet in the UI:

- A controller, to EVE, is just the contents of `/config`: `server`
  (host:port), `onboard.cert.pem/.key.pem`, `root-certificate.pem`,
  `v2tlsbaseroot-certificates.pem`, plus our generated `soft_serial`.
  The page seeds these from `share/<dir>/` at first boot, and
  `?config=<dir>` already picks the dir (`eve-config` = Adam,
  `eve-config-orch` = eve-orchestrator on :8443).
- The relay carries the guest to any TCP endpoint: `10.0.2.2:<port>`
  lands on the relay host's loopback (local controllers), real
  hostnames resolve and connect outward (zedcloud). TLS is end-to-end
  from the guest; the relay never sees controller traffic contents.
- Identity is per node slot (IndexedDB disk): device cert + soft serial
  are generated at first boot and survive reloads. **A slot's identity
  is bound to the controller it was seeded for** — switching controller
  means a fresh slot or a "fresh device" boot.
- Admin-side operations today go through `server.mjs` (`/api/*` →
  `docker exec` into Adam) and the page auto-pushes
  `adam/nginx-app.json` to the device after onboarding.

## 2. Design: controller profiles

One concept carries all three targets: a **controller profile**.

```jsonc
{
  "name": "zedcloud (alpha)",          // shown in the UI
  "kind": "adam | orchestrator | zedcloud | custom",
  "server": "zedcloud.<cluster>.zededa.net:443",   // → /config/server
  "configDir": "share/eve-config-…",   // PEM seed source (local kinds)
  "admin": {                            // optional, server.mjs side
    "kind": "adam-docker | evectl | zcli-docker | none",
    "endpoint": "http://localhost:8080"
  }
}
```

- The page grows a **Controller card** above Boot: a dropdown with the
  built-in profiles + "custom", shown only before the first boot of a
  slot (afterwards it displays what the slot is bound to).
- The chosen profile is stored per slot (localStorage) and materialized
  exactly as today: fetch the seed files, write `/config`. The existing
  `?config=` param stays as the scriptable form of the same choice.
- **The serial is the handshake with real controllers.** The page shows
  the slot's soft serial (with a copy button) *before* boot — for
  zedcloud and orchestrator flows the user registers that serial on the
  controller first, then boots. For Adam the onboard cert allows any
  serial, so this step is skipped.
- `server.mjs`'s admin API becomes profile-aware: the Adam `docker
  exec` backend stays; an `evectl` backend (or the orchestrator's
  HTTP/JSON management API on :8080) is added; zedcloud gets **no
  admin backend** — the user drives the ZEDEDA UI/zcli themselves, which
  is exactly the demo story ("the real console manages a browser tab").
- Auto-push of `nginx-app.json` becomes part of the *Adam profile only*
  (it is a lab convenience, wrong against shared controllers).

## 3. The three onboarding paths

### 3.1 Adam (works today)

Zero-config lab default: `gen-adam-pki.sh` seeds everything, onboard
cert registered with serial `*`, auto-push demo app. Stays the
out-of-the-box path.

### 3.2 eve-orchestrator (local, then hosted)

It speaks the standard EVE v2 device API on **:8443 (mTLS)** with a
management API/CLI (`evectl`, :8080) — `evectl node register my-device
--serial ABC123` matches our soft-serial flow exactly.

- The seed (`share/eve-config-orch/`, server `10.0.2.2:8443`) already
  exists and the page accepts `?config=eve-config-orch`; first joint
  task is simply to *run* it end to end and fix what surfaces
  (AuthContainer expectations with `strict_auth`, cert chain shape —
  Adam taught us controllers are picky here; Adam's integrity-token
  lesson may repeat).
- UI flow: pick "eve-orchestrator", page shows the serial, user runs
  `evectl node register … --serial <it>` (or the page does it through
  the admin backend when the orchestrator is local), boot, onboard.
- App push: via `evectl`/management API, not Adam's JSON blob. Decide
  with the orchestrator team whether the demo app ships as an
  orchestrator-side recipe or stays a page-side push.
- A **hosted** orchestrator is then just a profile whose `server` is
  its FQDN — the relay already dials out. This is the fastest path to
  "real orchestrator, any browser".

### 3.3 zedcloud (a real account)

EVE's standard onboarding fits a browser node surprisingly well:

- **Seed**: `server` = the cluster FQDN (e.g.
  `zedcloud.<cluster>.zededa.net`), the **standard EVE onboarding
  certificate** and zedcloud's real root certificates — all of which
  ship in EVE-OS installers (`conf/`), none of which are secrets we
  must mint. Add them as `share/eve-config-zedcloud-<cluster>/` or
  fetch at build time.
- **Auto-onboard via zcli (committed)**: the account side is automated
  with the same pattern as the Adam backend — `server.mjs` shells into
  the official `zededa/zcli` container, so **credentials never enter
  this codebase or the browser**. One-time user setup creates a
  dedicated config volume and logs in interactively:

  ```bash
  docker volume create evek-zcli-config
  docker run -it --rm -v evek-zcli-config:/root/.zcli zededa/zcli
  # inside: zcli configure …  &&  zcli login …
  ```

  After that the flow is hands-free: the page generates the slot's
  soft serial **page-side, before boot** (today it is generated inside
  the guest at seed time — moves up as part of this phase), calls
  `POST /api/zedcloud/onboard {name, serial}`, and the backend runs
  one-shot containers (`docker run --rm -v evek-zcli-config:/root/.zcli
  zededa/zcli zcli …`) to `edge-node create` with the profile's
  project + model, the standard onboarding key and that serial, and to
  admit/activate it. Then boot: the node self-registers and is already
  expected. A `GET /api/zedcloud/status` preflight (session check)
  tells the page whether the backend is ready.
- **Manual serial-first (fallback, always works)**: same flow minus
  the backend — the page shows the serial, the user creates the edge
  node in the ZEDEDA UI or runs zcli themselves, then boots. This is the
  path when no zcli volume is configured, and the only path on a
  shared/hosted page.
- **Hosted-mode variant of "zcli's concept"**: a hosted relay has no
  user Docker, so automation there means the zedcloud REST API with a
  token pasted into the page, held in browser memory and forwarded
  per-request through `server.mjs` (CORS rules out direct browser
  calls), stored nowhere. Deferred to P3 and gated on the same
  security review as the rest of hosted mode.
- **Network**: DNS + TLS 443 through the relay already proven
  (docker.io pulls). No relay changes expected.
- **Known unknowns to test early** (each could block and none is
  design-changing): exact zcli verbs/flags (`edge-node create
  --serial`, onboarding-key selection, admit vs auto-admit on serial
  match) and whether a stored session survives long enough between
  demos; does the target cluster admit software-TPM (non-TPM) devices;
  which **hardware model** to select for a device that reports
  `default`; EVE 17.14.0 API compatibility with the cluster; whether
  attestation policy requires more than our soft-TPM flow delivered to
  Adam.

## 4. Hosted demo mode (the "rapid demo" endgame)

Serve page + relay from one small public host → anyone opens a URL,
picks "zedcloud" or "hosted orchestrator", registers the shown serial,
and has a managed EVE node in their tab. Prerequisites, in order:

1. **Relay hardening** — today it is an open proxy bound to loopback.
   Before any public bind: outbound allowlist per profile (the
   controller's host:port, the distro/registry mirrors, NTP), per-page
   session tokens on `/wisp` and `/inbound`, connection/byte budgets.
   Inbound PORTMAP listeners on a shared host need per-session ports or
   host-routing and must be opt-in.
2. **HTTPS** (JSPI + SAB need a secure, cross-origin-isolated context
   off localhost) — wss:// follows automatically.
3. **Boot-time polish**: cache `unkernel.wasm`/erofs aggressively;
   consider unkernel **snapshots** (`encodeSnapshot`) so a demo tab
   resumes a pre-onboarded-to-nothing state in seconds and spends its
   time only on onboarding.

## 5. Roadmap

### Committed

| Phase | Deliverable | Notes |
|---|---|---|
| P1 | Controller card in the page (profiles, per-slot binding, serial display + copy) | subsumes `?config=`; Adam unchanged as default |
| P1 | eve-orchestrator local end-to-end: onboard, app push via evectl, document in README | first real test of its device API against a stock pillar; coordinate with the orchestrator agent working in this repo |
| P1 | `server.mjs` admin backends: adam-docker (existing) + evectl/mgmt-API | zedcloud: none, by design |
| P2 | zedcloud seed + **auto-onboard via the zcli-docker backend** (volume `evek-zcli-config`, page-side serial, `/api/zedcloud/onboard` + status preflight); manual serial-first as the no-backend fallback; run against a real account once and record the model/TPM/attestation answers here | needs: cluster name + an account with edge-node create rights; `zededa/zcli` image (already on the lab host) |
| P2 | Auto-push restricted to Adam profile; demo-app story per controller documented | |
| P3 | Hosted demo: relay hardening (allowlist, tokens, budgets), HTTPS/COI, then a public instance | gate: security review of §4.1 |
| P3 | Snapshot-accelerated boot for demos | depends on unkernel snapshot support in worker mode |

### Ideas parking lot (not committed)

- Inbound UDP PORTMAPs (outbound UDP works since the SDK upgrade; TODO(udp) in
  `web/main.js`; findings in [node-roadmap.md §4](node-roadmap.md#4-udp-outbound-done-inbound-parked)).
- EVE-K / ZKS (Helm from ZEDEDA) and clustering several tabs: parked
  with a staged plan in [node-roadmap.md §2–3](node-roadmap.md#2-parked-the-kubernetes-edition-eve-k-and-zks).
- Base-OS update demo: exercise `zboot`/IMGB with a fake baseos image —
  the shim and loop devices already exist.
- Multi-app catalog page: a row of pushable demo apps per controller.
- A "share this node" link: expose one PORTMAP through a public relay
  URL for the duration of a demo.
- Browser-side `evectl`-lite: minimal orchestrator console in the page,
  so one tab shows node + controller side by side.
- Upstream conversations: pillar's trimmed `libxt_CONNMARK.so`, the
  `startGetty` hard-fatal on empty `/hostfs`, both hit by any
  containerized-pillar environment.

## 6. Decisions log

| Date | Decision |
|---|---|
| 2026-11-28 | Controller = contents of `/config`; selection via seed dirs (`?config=`), to be wrapped by UI profiles, not replaced |
| 2026-11-28 | Serial-first onboarding (register the page's soft serial at the controller) is the committed flow for orchestrator and zedcloud; device-cert pre-registration rejected (token handling, worse demo) |
| 2026-11-28 | No zedcloud management-plane access from this codebase; the ZEDEDA UI/zcli stay in the user's hands |
| 2026-11-28 | Superseded in part: zedcloud onboarding is automated through a **zcli-docker admin backend** (one-shot `zededa/zcli` runs against a user-owned config volume), mirroring the Adam backend. Credentials stay in the user's volume; our code and the browser never see them. Manual serial-first remains the fallback and the hosted-page path |
| 2026-11-28 | The soft serial moves page-side (generated before boot and written into the seed) so controllers can be told about the device before it ever boots |
| 2026-11-28 | Auto-push of the demo app is an Adam-profile behavior only (once profiles exist) |
| 2026-11-28 | UDP PORTMAPs deferred until unkernel has an inbound datagram path (outbound UDP already works) |
| 2026-11-29 | Correction to the UDP entry above: outbound UDP does **not** work either. unkernel's network stack forwards only TCP and DNS lookups ([node-roadmap.md §4](node-roadmap.md#4-udp-outbound-done-inbound-parked)) |
| 2026-11-29 | Hosted at www.eve-os.io (GCP VM + Caddy, password-gated, ZEDEDA-only); page shows "ZEDEDA" / "ZEDEDA orchestration service" (ZedControl is only the UI hostname); project renamed **EVE in a browser** |
| 2026-11-29 | EVE's debug service (sshd, collect-info) runs on every node; the ZEDEDA (Cortex) shell works. EVE-K/ZKS, clustering and UDP parked ([node-roadmap.md](node-roadmap.md)) |
| 2026-11-29 | The node's model is **ARM64**: the tab's CPU is always emulated aarch64, and ZEDEDA picks app image architecture from the model, so an AMD64 model (ZedVirtual-4G) gets amd64 images that cannot run. Connect proposes the **EVE-in-a-browser** model (brand of the same name, type ARM64, 2 CPUs / 2G / 6G, **eth0 only**: ZEDEDA treats every model port as a management port needing a network) and lists only ARM64 models; an **eveb-net** network (DHCP client, `NETWORK_KIND_V4_ONLY`; network names are account-wide, so `eveb-net-<project>` if another project has it); and **+ New project…**. Missing ones are created at "Create node and start" (look up by name first, so retries are safe); HTTP 401/403 on create says the account lacks the right. Verified end to end: an arm64 nginx ran ONLINE on an EVE-in-a-browser node |
| 2026-11-29 | App memory check fixed at the root: EVE reads `memory.eve.limit` from the `eve` cgroup's `memory.max`; the page's boot left it `max`, so EVE reserved everything ("Remaining memory bytes 0"). The facade caps it at 650 MiB (≈1.3 GiB left for apps), as EVE's own init does on hardware; apps start without the user setting anything in ZEDEDA |
| 2026-11-29 | unkernel SDK upgraded to `0.2.0-261128-df6d726`: **outbound UDP works** (node and apps), no relay or kernel change needed; inbound UDP port maps stay parked |
| 2026-11-29 | Open-source release: the public repository starts from a squashed history; the development history stays in a private repository. Instance-specific deploy settings and the runbook live outside this repo |
| 2026-11-29 | License: Apache-2.0, copyright ZEDEDA, Inc. (`LICENSE`, `NOTICE`); third-party files keep theirs (kernel bundle GPL-2.0 with source in `zededa/eve-unkernel`, Alpine image, EVE certs, CA bundle) |
| 2026-11-28 | zedcloud form simplified to endpoint + token + **Connect**: the page pulls projects/models/networks from the account and proposes the provisioning in dropdowns (last-used, else ZedVirtual-4G + a DHCP-client network); the user confirms before Boot. Free-text project/model entry removed |

## 7. Status (2026-11-28: P3 pulled forward)

By user decision we jumped to P3 ("package only" hosting; live zedcloud
account to be provided for the first real test). Implemented and
verified locally:

- **Controller card** in the page: Adam / eve-orchestrator / zedcloud
  profiles, per-slot binding (fresh device unbinds), page-side serial
  with copy button, zedcloud fields (cluster, management API, token —
  memory only, project, model, node name; non-secrets remembered).
- **zedcloud auto-registration**: a `register` stage before onboarding
  resolves project/model (names or IDs), creates the edge node with the
  page's serial and the standard onboarding key, and activates it —
  through the same-origin `/zapi` proxy (CORS). Verified end to end
  against a mock management API: create carried the right serial and
  Authorization; idempotent on 409.
- **Relay hardening** (`EVEK_HOSTED=1`): egress allowlist
  (+`EVEK_ALLOW`), same-Origin WebSockets/APIs, 512-stream budget,
  local Adam APIs off, portmap bind opt-in, optional direct TLS.
  Verified: foreign-Origin upgrade refused, own-Origin accepted,
  disallowed `/zapi` target 400, `/api/*` 404.
- **Packaging**: Dockerfile (+.dockerignore), `scripts/build-pillar-erofs.sh`,
  [docs/DEPLOY.md](../DEPLOY.md). Adam full regression stayed green on
  the final code (all stages, portmap 200).

**Live zedcloud run (2026-11-28, a production ZEDEDA cluster): the
browser node went ONLINE in the ZEDEDA UI.** Confirmed in one run:

- API paths as modeled: `/v1/projects[,/name/{n}]`, `/v1/sysmodels/name/{n}`,
  `/v1/networks`, `POST /v1/devices`, `PUT /v1/devices/id/{id}/activate`.
- One surprise, now handled: create **requires a network on the
  management interface** (`interfaces: [{intfname: "eth0", netname,
  intfUsage: "ADAPTER_USAGE_MANAGEMENT"}]`); the page auto-picks a
  DHCP-client network from the project (optional override field).
- The expired standard onboarding cert is accepted (matched by key);
  the public-CA bundle works as v2tlsbaseroot (cluster TLS chained to
  GTS Root R4); `ZedVirtual-4G` is a fine model; the soft-TPM device
  attested and fetched config; zedcloud's UUID = the created node's id.
- registered → booting → **online** in the ZEDEDA UI, ~3 min from Boot.
- A second node onboarded with the simplified flow: paste
  token → Connect (live account lists) → confirm the proposed
  dropdowns → Boot; fresh create path, all stages green, nothing typed
  but the token.

Pending: deploying an app from the ZEDEDA UI to the browser node (the
page's app watch is ready); a real **eve-orchestrator** end-to-end run
(other agent's track); an actual public deployment; snapshots.
Consequence of the jump: the zcli-docker backend (P2) is unbuilt — the
token-in-browser variant exists instead; both remain on the table.

## 8. Agent-driven account testing (zcli / terraform)

To let the agent exercise real zedcloud flows (deploy apps, reboot,
edgeview, portmaps-from-cloud) without the token ever entering the
chat transcript, the repository, or the agent's context:

**The credential boundary.** The user logs in once, interactively,
inside the zcli container; the session lands in
`~/.config/ZEDEDA/zcli.json` on a dedicated Docker volume:

```bash
docker volume create evek-zcli-config
docker run --rm -v evek-zcli-config:/cfg alpine chown -R 1000:1000 /cfg   # zcli is uid 1000
docker run -it --rm --platform linux/amd64 \
  -v evek-zcli-config:/home/zcli/.config zededa/zcli
# inside: zcli configure -s zedcontrol.<cluster>.zededa.net -T '<token>'
#         (or -u user + zcli login)
```

From then on the agent runs one-shot containers via
[scripts/zc.sh](../../scripts/zc.sh) (`scripts/zc.sh node list -o
json`): the session is read by zcli inside the container, the agent
sees only command output. Revocation is instant and user-owned: delete
the token in the ZEDEDA UI or `docker volume rm evek-zcli-config`.

**Agent commitments** (standing rules for any session using this):
never read or print the volume's contents or any file under it; never
copy credentials anywhere; mutating operations only against a
dedicated project (create one, e.g. `evek-lab`, and log in with a user
scoped to it if possible); destructive operations (node delete,
offboard, app purge) only with explicit user confirmation; everything
the agent runs is visible in the session transcript.

**Terraform variant** (for codified, repeatable demo environments):
the `zededa/zedcloud` provider takes its token from an environment
variable. Same boundary, file-based: the user writes
`~/.config/evek/zedcloud.env` (`chmod 600`, outside the repo) with
`ZEDEDACLOUD_URL`/token variables; a wrapper sources it and runs
terraform without echoing the environment. Start with zcli (matches
the account, no state to manage); adopt terraform when we want the
whole demo environment declared as code.

**Test matrix this unlocks** (each lands as a status note here):

| Case | What it proves |
|---|---|
| Deploy app from account (`zcli` edge-app-instance) | **DONE 2026-11-28**: an nginx app deployed via zcli, pulled from docker.io through the relay, RUN_STATE_ONLINE in zedcloud. Pipeline: `evek-dockerhub` datastore → `evek-nginx-alpine` image (+ `image uplink` to go READY) → `evek-nginx` PodManifest (template: export-manifest of an existing container app) → a local network instance network-instance → instance with `--network-instance=eth0:<ni>`. Findings: zedcloud validates image arch against the **model's** arch (set the image to the model's arch; multi-arch tags resolve natively on-device); the wasm node needs `memory.apps.ignore.check` — **as a typed bool**: `zcli edge-node update --config=k:v` fills only stringValue and the device parses BoolValue=false, so set it via API PUT with `boolValue: true` (zcli gap worth reporting); a memory-parked app needs an app-level kick (restart) after the knob arrives |
| PORTMAP from the cloud config | **DONE 2026-11-28**: the manifest's 8072→80 ACE surfaced automatically — `curl localhost:8072` on the relay host returns nginx (3.6 ms), app on zedcloud's default NI subnet (10.1.0.128) |
| App restart / purge | partial: `restart` exercised (does not retrigger a failed download; EVE's 10-min downloader retry does, verified). Purge untested |
| Node reboot from the ZEDEDA UI | **DONE 2026-11-28**: full circle works hands-off — reboot accepted via raw `PUT /v1/devices/id/{id}/reboot` (zcli's `edge-node reboot` refuses REGISTERED nodes with no reason given), device quiesces, the zboot shim really reboots (`sync; reboot -f` — without the sync EVE's just-persisted reboot counter is lost and the node reboots twice), kernel exits code 2, the page's `vm.exited` handler boots the node again (NOT `vm.exit` — that property doesn't exist and optional chaining hid it), identity re-verified in 5 s, app back from the persisted content store. The ZEDEDA UI shows "Unknown - Power Failure" as reboot reason because the facade clears `/persist/reboot-reason*` each boot — candidate improvement |
| Edgeview | **DONE 2026-11-28**: remote access into the browser node works. Device side: `zcli edge-node start-edgeview` → zedagent writes `/run/edgeview/edge-view-config` (works stock); the service is the `edge-view` binary from `lfedge/eve-edgeview:<eve-version>-arm64` grafted to `/usr/bin` and run as `edge-view -server -token <JWT from that config>` — it connects outbound to the dispatcher through the relay. Client side: `zcli edge-node get-edgeview-script`, **but pin the docker image to the device's EVE version** — the script's bare `lfedge/eve-edgeview` (= an 18-month-old `latest`) pairs silently as "no device online". Verified: `route` query returned EVE's live tables with the device banner. Now automatic: the page runs EVE's own `edge-view-init.sh` supervisor, which starts edge-view whenever a token is present and restarts it when the token changes — after a reboot the node reconnected to the dispatcher with no manual step |
| eth0 network hygiene | **DONE 2026-11-28**: a controller-origin port config whose network has no DNS fails EVE's testing forever, and nim's periodic re-tests of it broke the node's DNS in bursts (stalling downloads). Fixed with a dedicated `evek-net` (DHCP client, DNS 10.0.2.3 = the guests' resolver) attached to eth0/eth1 via `edge-node update --adapter-network-config` (the `--network=` form is broken in zcli 17.5.0: `iface:net` crashes with KeyError, `net:usage` corrupts the interface list). The Connect flow should prefer/create such a network — parked |
| Offboard / delete + re-onboard | identity lifecycle, serial reuse |

### Proposed next tests (2026-11-28, prioritized)

**High value, low effort:**

| Test | Why / what we expect |
|---|---|
| App image update | **DONE 2026-11-28**: image object retagged to `nginx:1.27-alpine`, `edge-app-instance refresh --purge` → served version flipped 1.31.10 → 1.27.5 in 24 s. Finding: manifests cloned from the template carry `ignorepurge: true` on the drive, and zedcloud then refuses purge outright — set it false in `evek-nginx` (`edge-app update --manifest`) |
| Logs to the ZEDEDA UI | **DONE 2026-11-28, automatic on every boot; Adam verified too** (Adam's per-device log store went 0 → 536 KB via `/api/v2/edgedevice/id/<uuid>/newlogs`): device logs batch and upload (19–43 KB gzip batches reaching `keepSentQueue`, i.e. accepted by the controller). No vector needed: EVE's own config item **`vector.enabled=false`** makes newlogd write batches directly. Pipeline: `memlogd` + `logwrite` (`linuxkit/memlogd:v1.3.0`; logwrite feeds `zedbox.log`, standing in for LinuxKit init's stdout plumbing) → `newlogd` (`lfedge/eve-newlog:<ver>`) → pillar's `loguploader` agent. The register stage sets `vector.enabled=false` and `memory.apps.ignore.check=true` as typed booleans at node creation (zcli stores only stringValue); Adam nodes get them in nginx-app.json. Binaries come from `scripts/extract-eve-services.sh`. Quirk: newlogd retries vector's socket forever after startup (~2 lines/s) even with vector off — harmless, its console goes to /dev/null |
| Edgeview TCP proxy | **DONE 2026-11-28**: `ev.sh tcp/127.0.0.1:8072` → `localhost:9001` on the Mac served the in-tab nginx 1.27.5 — cloud-brokered inbound, no relay. Findings: targeting the app's own IP is refused by device policy ("App VNC access must be enabled"); the device loopback portmap is allowed. With `numInst: 1` a stale session can wedge the device process — restart `edge-view -server` on the node |
| Offboard / re-onboard | **DONE 2026-11-29** on a throwaway node (created ahead of time with `zcli edge-node create --onboarding-key --serial <page serial> --adapter-network-config`, then onboarded by the page with no token). **Offboard is reversible**: the record vanishes (404), the running node keeps its UUID and gets 404 on config; recreating with the same serial restores the *same* UUID, REGISTERED at once, and the node resumes fetching config ~20 s later with no reboot. **Plain delete strands the device identity**: the recreated record gets a new id, and zedcloud answers the device inconsistently — `getUuid` → 400 "device info not found", `register` → 304 Not Modified (the certificate counts as registered but belongs to no node). EVE's client retries `getUuid` forever (its in-place recovery hangs), so the new record is never claimed. (An earlier reading that zedcloud "returned the deleted UUID" was wrong: the page reported a stale `/persist/status/uuid` left by a failed client run — fixed, the onboard stage now requires the client's success line and names the deleted-identity case.) **Two recoveries, both verified**: (1) **clear before delete** — `zcli edge-node update <node> --clear-onboarding-certs`, then delete and recreate with the same serial: `register` returns 200 and `getUuid` binds the device to the new id, ONLINE with no reboot and no new identity; (2) after a plain delete, a fresh identity ("fresh device" boot + create for its new serial), onboarded in 23 s. Rule for demos and docs: always `--clear-onboarding-certs` before deleting a node you may re-create |
| App purge | The matrix's open half: `edge-app-instance refresh --purge`, volume rebuilt from the persisted content store |

**Medium effort:**

| Test | Why |
|---|---|
| Multiple apps + two NIs | App-to-app traffic, per-app ACL isolation on one node; second network instance |
| Persistent data volume | Attach a blank volume to the app; verify data survives app restart and node reboot (meaningful now that the store persists) |
| Fleet deploy | 3–5 browser nodes in one project, one app pushed to all via deployment tag / bulk job — "a fleet of browser tabs" is the scale story |
| cloud-init custom config | `--custom-configuration` user-data delivered into a container app |
| Scoped access | A token/user scoped to one project only, validating the least-privilege story for shared demos |

**Longer / theater-grade:**

| Test | Why |
|---|---|
| Base-OS update | Push an EVE image: download to IMGB (our loop files must grow from 8 MB), zboot partition dance, "browser node accepts an OS update". API path is real even if the reboot into IMGB is faked |
| Robustness set | Token expiry mid-demo, wrong-serial onboarding attempt (security posture), relay outage and recovery, DPC fallback (half-covered by the DNS saga) |
| Maintenance ops | maintenance mode, deactivate, prepare-power-off via raw API (zcli gates unknown) |

## 9. Supporting a new EVE image

"EVE" in a browser node is one swappable artifact — the stock pillar
rootfs served as the read-only lower layer (`share/pillar.erofs`) —
plus a thin facade that touches a short, known list of its surfaces.
Two paths, which compose:

### 9.1 Rebuild-time upgrade (the real mechanism)

1. `scripts/build-pillar-erofs.sh lfedge/eve-pillar:<NEW>-arm64`
   (already takes the image as an argument). Keep versions side by
   side as `pillar-<ver>.erofs`; the page's disk URL is configurable,
   so a `?pillar=` parameter / profile field gives per-node A/B of EVE
   versions — two tabs, two EVE releases, same controller.
2. Re-pin the companions that must track the EVE version: the
   `eve-edgeview` image (version skew pairs as "no device online",
   proven) and, when a release demands it, kernel options (hash:net
   taught us Kconfig needs follow EVE's network stack).
3. Qualify with the Adam lab: the stage list is the smoke test — every
   facade touchpoint that could shift between releases is exercised by
   one full boot (agent names and boot order, zboot CLI surface,
   `user.toml` shape, the `/bin/eve` hook contract, xtables userland,
   the `/run` file contracts). Pillar is bit-for-bit stock, so there
   is no fork to rebase — an upgrade is a rebuild plus whatever few
   deltas the stage list surfaces.
4. Housekeeping this exposes (small fixes worth doing): derive
   `/run/eve-release` from the image at erofs-build time instead of
   the hard-coded `17.14.0-evek` in main.js, and stamp it into a
   `share/pillar.version` the page reads.

### 9.2 Cloud-driven base-OS update (the EVE-native choreography)

zedcloud pushes a baseos image; EVE downloads it, writes the inactive
partition (IMGB via our zboot shim + loop files), flips partition
state, reboots into it, confirms, commits. What's real vs. staged for
a wasm node:

- **Real and worth testing**: the whole control plane — baseosmgr
  download/verify (needs loop files grown from 8 MB to image size),
  zboot `set_partstate`/`curpart` transitions, the reporting ZEDEDA UI
  renders (our fake partitions already show as IMGA "17.14.0-evek"
  ACTIVE / IMGB INITIAL in swList). The shim must start persisting
  partition state in `/data/eve/zboot-state` instead of answering a
  static IMGA/active, or the update can never "take".
- **Staged by necessity**: actually booting the downloaded image. It
  is a metal EVE-OS (its own kernel); a wasm node can't run it. The
  credible hybrid: the page maps the pushed baseos version to a served
  `pillar-<ver>.erofs`, and on the update reboot (kernel exit 2) boots
  the node with the new lower layer and flips the shim's partition
  state — zedcloud sees download → activation reboot → device
  reporting the new version, and the node genuinely runs the new
  pillar. The honest asterisk: the kernel and non-pillar services come
  from our build, not the downloaded image.
- Reading the pillar out of the *downloaded* image in-guest (full
  fidelity) would need squashfs support in the kernel and in-guest
  extraction — parked unless we want it; the version-mapping hybrid
  delivers the same demo truthfully enough if narrated as such.

## 10. Open questions

1. eve-orchestrator: does its device API accept our software-only cert
   chain and AuthContainer as-is (`strict_auth` on/off)? What is its
   integrity-token/attestation posture?
2. zedcloud: model selection for a wasm node; non-TPM device policy on
   the demo cluster; minimum EVE API version; exact zcli verbs for
   create + admit and the standard onboarding key's name; session
   lifetime in the config volume (how often a demo host must re-login).
3. Profiles UX: is per-slot binding enough, or do demos need "same
   identity, new controller" (device migration)? Current answer: fresh
   slot per controller.
4. Hosted mode: one shared relay host vs per-user ephemeral instances;
   who owns the public endpoint and its abuse surface?
5. Where does the demo-app definition live for the orchestrator —
   page-side push (like Adam) or orchestrator-side recipe?
