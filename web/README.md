# EVE in a browser (the Step 4 page)

Boots the full EVE node in a browser tab: unkernel (Linux-on-wasm,
2 CPUs in a Web Worker), stock EVE pillar 17.14.0 chrooted over
pillar.erofs (HTTP range-read disk), onboarding to Adam, and the
controller-pushed nginx container running inside the tab. Verified
end-to-end 2026-11-28: onboarded in 22 s, config FRESH at t+60 s, nginx
serving `Welcome to nginx!` in its app network namespace.

## Run

```sh
cd web && npm install        # once
node server.mjs              # http://localhost:8090/
```

Prereqs on this machine: the Adam container (`evek-adam`, publishes
127.0.0.1:8080) running, `web-ready/` populated (kernel bundle, alpine
erofs, kwdata template) and `share/` (pillar.erofs, eve-config seed).
Press **Boot**; "fresh device" resets the IndexedDB data disk (new
device identity). The whole run is ~3–5 min warm, longer on a first
boot (apk fetches containerd/runc/iptables through the relay).

Several nodes: `?node=<slot>` picks the local data-disk store (default
slot "default" → store `kwdisk:evek-eve-v1`, slot `x` →
`kwdisk:evek-eve-x-v1`). The slot is only a local name — the device
identity (device cert, soft serial, Adam UUID) is generated inside the
slot's disk, so slots never collide across machines. **New node ↗**
opens a tab on a random slot; a Web Lock per slot refuses a second tab
on the same slot. Each node costs ~2 GiB guest RAM + 2 workers.
Abandoned slots leave their IndexedDB stores (and their registered
devices in Adam) behind; "fresh device" resets only the current slot.
Two kernels on one slot corrupt its ext4 data disk (seen once, from a
tab loaded before the lock existed): the app stalls at State 100 and
the console shows `EXT4-fs error (device wdb)`. The app stage now
checks for those errors and fails with a "reboot with fresh device"
message instead of waiting 20 minutes.

## Pieces

- `server.mjs` — static files with Range (the erofs disks are read
  lazily over HTTP), COOP/COEP headers (SharedArrayBuffer for SMP), a
  Wisp v1 relay at `/wisp/` (TCP+UDP; the guest's whole network), and
  `/api/push` (docker exec into evek-adam to set the nginx EdgeDevConfig
  for the new device).
- `main.js` — browser port of `../scripts/eve-run.mjs`: same staged
  facade (zboot shim, containerd/runc via apk, Alpine xtables overlay,
  /bin/eve, getty stub, user.toml rewrite, DPC override), driven over
  `vm.exec`. Console on xterm.js; stages and node status in the panel.
- `index.html` — the page.

## Browser-specific deltas vs the Node harness

- Network is `wispBackend` + `hostLoopback`: guest 10.0.2.2 → relay's
  127.0.0.1 → Adam. apk and docker.io pulls ride the same WebSocket.
- Disks: data disk lives in IndexedDB (`kwdisk:evek-eve-v1`), grown to
  6 GiB so free space stays above EVE's 4096 MB clear-space threshold;
  pillar.erofs is a read-only HTTP disk (wdc).
- /config seed is fetched from `/share/eve-config/` and written via
  exec (no 9p in the browser).
- This guest has `/dev/loop-control` but no `/dev/loopN` nodes: the
  facade mknods loop0/loop1 before losetup (zboot backing).
- No hardware serial in the guest → each identity gets a generated
  `/config/soft_serial` (Adam retries the register with it; without it
  every device claims the empty serial, once per onboard cert).

Inbound access (EVE PORTMAP): the app's interface carries a PORTMAP ACE
(`lport` 8070 → `appPort` 80) in nginx-app.json, which zedrouter turns
into its normal DNAT rules. The page maps whatever the node received:
every 15 s it reads zedrouter's published AppNetworkStatus (each app
interface's ACLs and its assigned IPv4 address), so any app's TCP
PORTMAP is relayed, and mappings added or removed in the controller
follow without a reboot (removal took 25 s in testing). The browser has
no listening sockets, so the relay plays the uplink: the page registers
each node port on `/inbound`, `server.mjs` listens on 127.0.0.1:<port>
and splices each connection over that WebSocket to the page, which
delivers it into the guest with `vm.connect()` to a socat on the
guest's loopback that forwards to the app. `curl http://localhost:8070/`
on the relay host reaches nginx inside the tab. Only TCP maps are
relayed; ports bind to loopback only, and anything that can reach them
reaches the app.

TODO (UDP port maps): UDP PORTMAPs are logged and skipped until the
unkernel SDK can deliver inbound datagrams into the guest. Its NetStack
carries outbound UDP flows (app DNS and NTP work through the relay) but
has no inbound datagram path, and `vm.connect()` opens TCP only. Once
that exists, the relay side is a `dgram` listener per mapped port plus
datagram frames on `/inbound`. Note that the page's
"push" stage re-sends nginx-app.json to Adam on every boot.

App Internet access (verified: the app fetched example.com through the
relay) took four pieces, each of which fails silently without the next:
`CONFIG_IP_SET_HASH_NET` in the kernel (zedrouter's `ipv4.local` set;
without it the NI reconciler never starts dnsmasq), `"ipType": 1` on
the network instance in nginx-app.json (without it zedagent ignores the
whole `ip` block: no bridge IP, no DHCP), an `allow-all` ACE on the app
interface (EVE is default-deny), and `net.ipv4.ip_forward=1` (set by
the env stage; EVE's own init does it on real hardware). App DNS goes
dnsmasq(bn1) → NetStack(10.0.2.3) → Wisp fake addresses, so apps and
the node share one WebSocket to the relay.
