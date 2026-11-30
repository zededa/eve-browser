# Deploying the page + relay (hosted mode)

One container serves the page, the artifacts and the relay. Hosted mode
(`EVEK_HOSTED=1`, the image's default) turns on what a public
deployment needs; locally, plain `node web/server.mjs` keeps today's
open lab behavior.

## Build and run

A ready-made image is published by CI: `ghcr.io/zededa/eve-browser`
(`latest` follows `main`). To build your own:

```bash
scripts/build-pillar-erofs.sh          # once: regenerate share/pillar.erofs
docker build -t evek-browser .
docker run --rm -p 8090:8090 \
  -e EVEK_ALLOW="orchestrator.example.com:8443" \
  evek-browser
```

TLS is required off localhost (JSPI and SharedArrayBuffer need a
secure, cross-origin-isolated context; the page already sends
COOP/COEP). Either hand `EVEK_TLS_CERT`/`EVEK_TLS_KEY` PEM paths to the
container, or terminate TLS in a reverse proxy that forwards WebSockets
(`/wisp`, `/inbound`) and preserves the `Host` header (the hosted-mode
Origin check compares against it).

## Hosting on a domain (GCP VM + Caddy)

`scripts/deploy-gcp.sh` puts the container on a small Debian VM behind
[Caddy](https://caddyserver.com), which gets and renews the Let's Encrypt
certificate. You choose the host name; everything else has a default
(`e2-small` in `us-west1-b`, resources named `eve-browser*`, gcloud's
current project). The script's header lists every setting.

```bash
gcloud auth login                              # once, in your own terminal
export EVEK_DOMAIN=www.example.com             # required
export EVEK_APEX=example.com                   # optional: bare domain redirects to EVEK_DOMAIN
scripts/deploy-gcp.sh create                   # static IP, firewall 80/443, VM; prints the DNS records to add
scripts/deploy-gcp.sh password                 # prompts; stores only a scrypt hash (deploy/.secrets/, gitignored)
scripts/deploy-gcp.sh push                     # build (linux/amd64), copy, start; repeat to update
scripts/deploy-gcp.sh status
```

**Updates without interrupting nodes.** `push` hashes everything that
needs a restart (server code, dependencies, disk images, container
settings) and compares it with what is running. If only page files
changed (`web/index.html`, `main.js`, icons), it copies them into the
server's page directory (`EVEK_PAGE_DIR`, mounted into the container) and
restarts nothing. Otherwise it rebuilds the image and restarts; running
nodes see a short network blip and reconnect on their own (unkernel SDK
`0.2.0-261128` or later). `--full` always rebuilds and restarts.

Each push writes `version.json` into the page directory. Open tabs check
it every minute and show a slim bar at the top, "EVE in a browser was
updated", with **Reload and restart node** (the node starts again with
its identity, no token needed). `push --force-restart` makes tabs do that
by themselves after a 15 s countdown, never in the middle of a node's
start; dismissing the bar cancels it.

For an instance you keep running, put its settings (`EVEK_DOMAIN`,
`GCP_PROJECT`, resource names, ...) in a `KEY=value` file outside this
repository, together with its runbook, and point `EVEK_DEPLOY_ENV` at it:
`EVEK_DEPLOY_ENV=/path/to/my-site.env scripts/deploy-gcp.sh push`.
Instance details (which project, DNS provider, who holds the password)
don't belong in this public repo.

**A staging copy.** Run a second instance (its own settings file: another
`EVEK_DOMAIN`, `VM` and `ADDRESS_NAME`, and `EVEK_SECRETS=deploy/.secrets/staging`
so its password and build files stay apart), push every release there
first, and check it before pushing the same commit to the main site:

```bash
cd web && EVEK_SITE_PASSWORD_FILE=… npm run -s smoke -- https://staging.example.com --expect $(git rev-parse --short HEAD)
```

`smoke-site.mjs` signs in and checks the headers, the version served,
everything the page and a node download (including that the pillar disk
is zstd-compressed: the browser kernel can't read lz4), that private files
stay private, the relay (ZEDEDA reachable, other destinations and other
sites' pages refused) and the ZEDEDA API proxy. It doesn't boot a node:
do that once on staging too.

Visitors see a sign-in form until they enter the site password; the
session is an HttpOnly cookie for 7 days (`/logout` ends it). Five wrong
attempts lock an address out for 15 minutes. Caddy strips any
`Authorization` header before the app, and the zedcloud token travels in
its own `x-evek-zedcloud-token` header, so the two never mix.

## What hosted mode changes

| Concern | Behavior with `EVEK_HOSTED=1` |
|---|---|
| Relay egress | Allowlist only: `*.zededa.net`, Alpine CDN, Docker registry/auth/CDN, NTP, plus `EVEK_ALLOW` (comma-separated `host[:port]`, leading dot = subdomains) |
| WebSockets & APIs | Same-Origin only (browser cross-site use is refused) |
| Budgets | 512 relay streams per connection; excess refused as "throttled" |
| Local Adam APIs | `/api/*` disabled (docker-exec backend is a lab tool) |
| Inbound portmaps | Off (they would only listen inside the server); `EVEK_INBOUND_BIND=<addr>` turns them on |
| zedcloud proxy | `/zapi/*` forwards only to `*.zededa.net` (or `EVEK_ZEDCLOUD_HOSTS` for labs/mocks); the token comes in `x-evek-zedcloud-token` and goes out as `Authorization: Bearer`, never stored or logged |
| Controllers | Only `EVEK_PROFILES` (default `zedcloud`); the page lists only these (via `/site.js`) |
| `/share/` | Only `pillar.erofs`, `debug.erofs`, `services.erofs`, `newlog/`, `edgeview/` and the offered profiles' seeds; other seeds and lab files 404 |

## Environment reference

| Variable | Default | Meaning |
|---|---|---|
| `EVEK_HOSTED` | unset (image: `1`) | enable the hardening above |
| `EVEK_BIND` / `EVEK_PORT` | `127.0.0.1` / `8090` (image: `0.0.0.0`) | listener |
| `EVEK_TLS_CERT` / `EVEK_TLS_KEY` | unset | serve HTTPS/WSS directly |
| `EVEK_ALLOW` | empty | extra relay egress destinations |
| `EVEK_ZEDCLOUD_HOSTS` | empty | extra `/zapi` targets (plain http allowed on loopback entries, for mocks) |
| `EVEK_INBOUND_BIND` | `127.0.0.1` (hosted: portmaps off unless set) | where PORTMAP listeners bind |
| `EVEK_PROFILES` | hosted `zedcloud`, else `adam,orch,zedcloud` | controllers the page offers |
| `EVEK_CLUSTERS` | empty | ZEDEDA clusters the page proposes in its drop-down: comma-separated `host` or `Label=host` (the web UI host, e.g. `zedcontrol.<cluster>.zededa.net`); visitors can add others in their browser |
| `EVEK_PASSWORD_HASH` | unset (no login) | site password, `scrypt$salt$hash` from `node web/hash-password.mjs` |
| `EVEK_SESSION_SECRET` | random per start | signs session cookies (set it so restarts keep people signed in) |
| `EVEK_TRUST_PROXY` | unset | take client addresses from `X-Forwarded-For` (login lockout behind Caddy) |
| `EVEK_PAGE_DIR` | `web/` | where the page files are served from; the deploy mounts a directory here so page updates need no restart |

## Notes

- Every visitor gets their own node (IndexedDB is per browser); the
  relay host's IP is every node's egress IP. Size the host for a few
  concurrent guests (each browser does the CPU work; the relay only
  moves bytes).
- The zedcloud flow on a hosted page is token-in-browser: the visitor
  pastes an API token into the Controller card; it stays in page
  memory, rides each `/zapi` request, and is never persisted. The
  local-lab alternative (zcli in Docker) is in
  [design/controller-onboarding.md](design/controller-onboarding.md).
- The image carries only the ZEDEDA seed (EVE's public standard
  onboarding cert). The Adam and eve-orchestrator lab seeds hold keys
  from your own controller install; they stay local and gitignored
  ([share/LAB-SEEDS.md](../share/LAB-SEEDS.md)).
- Build artifacts the image needs (gitignored, regenerate after
  cloning): `share/pillar.erofs` (`scripts/build-pillar-erofs.sh`),
  `share/debug.erofs` (`scripts/build-debug-erofs.sh`), `share/newlog/`
  and `share/edgeview/` (`scripts/extract-eve-services.sh`), then
  `share/services.erofs` from those (`scripts/build-services-erofs.sh`).
  The page attaches `services.erofs` as a disk, so the node takes its
  device-log and Edge View programs from it instead of downloading them
  from the server (an older server without it still serves `newlog/` and
  `edgeview/` for download).
