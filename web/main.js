// EVE in a browser tab: boot the unkernel guest, build the EVE-shaped
// environment around the stock pillar rootfs (pillar.erofs over HTTP),
// onboard to Adam through the Wisp relay (guest 10.0.2.2 -> relay host
// 127.0.0.1 -> Adam), and run the controller-pushed nginx app.
// A browser port of ../scripts/eve-run.mjs; the facade recipe is the same.
import { createKernel, checkSupport, resetDataDisk } from "/sdk/web.mjs";

const $ = (id) => document.getElementById(id);
// ?node=<slot> picks the local data-disk store, i.e. which node this tab
// runs. The slot is only a local name: the device identity (device cert,
// soft serial, UUID) is generated inside the slot's disk on first boot.
// Without ?node= the tab opens the node used last in this browser. A
// browser with no node yet gets a named slot (eveb-<random>), so the
// address and the node name match; "default" is the historical first
// node's slot (its disk is "evek-eve") and stays for nodes that use it.
const slot = (() => {
  const asked = (new URLSearchParams(location.search).get("node") ?? "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 32);
  if (asked) return asked;
  try {
    const last = localStorage.getItem("evek.last-slot");
    if (last) return last;
    if (localStorage.getItem("evek.serial.default") || localStorage.getItem("evek.profile.default")) return "default";
    const name = "eveb-" + [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(`evek.zc-name.${name}`, name); // the slot's name is the node name
    return name;
  } catch { return "default"; }
})();
try { localStorage.setItem("evek.last-slot", slot); } catch {}
const DATA_DISK = slot === "default" ? "evek-eve" : `evek-eve-${slot}`;
// ?config=<dir under /share> picks the /config seed (controller + PKI);
// default is the Adam seed, eve-config-orch points at eve-orchestrator.
const configDir = ((new URLSearchParams(location.search).get("config") ?? "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 32)) || "eve-config";

// ---- Controller profiles ----------------------------------------------
// A controller, to EVE, is the contents of /config. A profile names the
// seed dir (PEMs) and how the `server` file is produced; zedcloud adds
// management-API fields for auto-registration. The API token lives only
// in this page's memory and goes per-request to our same-origin /zapi
// proxy — it is never persisted anywhere.
const PROFILES = {
  adam:     { label: "Adam (local lab)",          configDir: "eve-config",          serverFrom: "seed",  admin: "adam" },
  orch:     { label: "eve-orchestrator (local)",  configDir: "eve-config-orch",     serverFrom: "seed",  admin: null },
  zedcloud: { label: "ZEDEDA orchestration service", configDir: "eve-config-zedcloud", serverFrom: "field", admin: "zedcloud" },
};
// what this deployment offers (served by server.mjs as /site.js): a hosted
// site lists only the controllers that can work there (no local Adam)
const SITE = window.EVEK_SITE ?? { hosted: false, profiles: ["adam", "orch", "zedcloud"], inbound: true };
for (const id of Object.keys(PROFILES)) if (!SITE.profiles.includes(id)) delete PROFILES[id];
const DEFAULT_PROFILE = Object.keys(PROFILES)[0] ?? "zedcloud";
const fromConfigParam = Object.entries(PROFILES).find(([, p]) => p.configDir === configDir)?.[0];
if (!fromConfigParam && configDir !== "eve-config" && !SITE.hosted)
  PROFILES.custom = { label: `custom (${configDir})`, configDir, serverFrom: "seed", admin: null };
// a slot is bound to the profile it first booted with (its identity was
// minted for that controller); "fresh device" unbinds
const BOUND_KEY = `evek.profile.${slot}`;
let profileId = localStorage.getItem(BOUND_KEY) ?? fromConfigParam ?? (PROFILES.custom ? "custom" : DEFAULT_PROFILE);
if (!PROFILES[profileId]) profileId = DEFAULT_PROFILE;

// Page-side soft serial: known before boot, so a real controller can be
// told about the device first. The seed writes it into /config once per
// identity; after boot the actual value is read back (pre-existing
// identities keep theirs).
const SERIAL_KEY = `evek.serial.${slot}`;
// each node (slot) keeps its own name: shown in the Node menu and the tab
// title, and used as the node name in ZEDEDA. A name is frozen once the
// node is registered (NAME_KEY). Until then the default is unique per
// device, "eveb-" + the first 6 hex digits of its serial, so first runs in
// different browsers never collide in one project. Nodes set up before
// that keep the names they were registered with (evek-<slot>, or the old
// browser-wide field for the default slot).
const NAME_KEY = (s) => `evek.zc-name.${s}`;
const hex6 = () => [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(16).padStart(2, "0")).join("");
function nodeName(s) {
  const named = localStorage.getItem(NAME_KEY(s));
  if (named) return named;
  if (localStorage.getItem(`evek.profile.${s}`)) // set up before names were frozen
    return (s === "default" && localStorage.getItem("evek.zc-name")) || `evek-${s}`;
  const id = (localStorage.getItem(`evek.serial.${s}`) ?? "").replace(/^[a-z]+-/, "").slice(0, 6);
  return id ? `eveb-${id}` : `eveb-${s}`;
}
const newSerial = () => "eveb-" + [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");
let serial = localStorage.getItem(SERIAL_KEY) ?? newSerial();
localStorage.setItem(SERIAL_KEY, serial);
const term = new Terminal({ fontSize: 12, fontFamily: "ui-monospace, Menlo, monospace", convertEol: false, scrollback: 8000, theme: { background: "#0b0f14" } });
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
term.open($("term"));
fit.fit();
addEventListener("resize", () => fit.fit());
new ResizeObserver(() => fit.fit()).observe($("term")); // follows the drag handles too

// ---- resizable layout ----------------------------------------------------
// Two handles split the page into terminal / log / side column. Sizes are
// per browser (localStorage); double-click a handle to reset it; arrow keys
// move a focused handle.
{
  const KEY = "evek.layout", root = document.documentElement;
  let size = {};
  try { size = JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}; } catch {}
  const apply = () => {
    if (size.side) root.style.setProperty("--side-w", `${size.side}px`); else root.style.removeProperty("--side-w");
    if (size.term) root.style.setProperty("--term-h", `${size.term}%`); else root.style.removeProperty("--term-h");
  };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(size)); } catch {} };
  const setSide = (px) => {
    const main = document.querySelector("main").getBoundingClientRect();
    size.side = Math.round(Math.max(280, Math.min(px, main.width - 28 - 12 - 380)));
  };
  const setTerm = (pct) => { size.term = Math.round(Math.max(15, Math.min(88, pct)) * 10) / 10; };
  const sideFromX = (x) => document.querySelector("main").getBoundingClientRect().right - 14 - x - 6;
  const termFromY = (y) => { const r = $("leftcol").getBoundingClientRect(); return ((y - r.top - 5) / r.height) * 100; };
  apply();
  for (const [id, axis] of [["g-col", "col"], ["g-row", "row"]]) {
    const el = $(id);
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      el.classList.add("active");
      document.body.classList.add("dragging", axis);
      const move = (ev) => { if (axis === "col") setSide(sideFromX(ev.clientX)); else setTerm(termFromY(ev.clientY)); apply(); };
      const up = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        el.classList.remove("active");
        document.body.classList.remove("dragging", axis);
        save();
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    });
    el.addEventListener("dblclick", () => { delete size[axis === "col" ? "side" : "term"]; apply(); save(); });
    el.addEventListener("keydown", (e) => {
      const step = e.shiftKey ? 5 : 1;
      if (axis === "col" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        setSide((size.side ?? $("g-col").nextElementSibling.getBoundingClientRect().width) + (e.key === "ArrowLeft" ? 16 : -16) * step);
      } else if (axis === "row" && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        setTerm((size.term ?? 55) + (e.key === "ArrowUp" ? -2 : 2) * step);
      } else return;
      e.preventDefault(); apply(); save();
    });
  }
  // a narrower window can make a saved side width too wide: clamp on resize
  addEventListener("resize", () => { if (size.side) { setSide(size.side); apply(); } });
}

const logEl = $("log");
function log(line, cls = "") {
  const d = document.createElement("div");
  if (cls) d.className = cls;
  d.textContent = line;
  logEl.append(d);
  logEl.scrollTop = logEl.scrollHeight;
}

const STAGES = [
  ["boot", "Boot Linux (wasm kernel, aarch64 userland)"],
  ["pillar", "Mount pillar rootfs (erofs + overlay)"],
  ["env", "EVE-shaped environment + /config seed"],
  ["facade", "Facade: zboot, containerd/runc, xtables, /bin/eve"],
  ["certs", "Device certificate (software TPM)"],
  ["register", "Register node at the controller"],
  ["nim", "onboot.sh, zedbox, nim (network manager)"],
  ["onboard", "Onboard (client selfRegister)"],
  ["push", "Controller-side app setup"],
  ["agents", "Agents up, config fetched from controller"],
  ["app", "Apps (deployed from the controller)"],
];
for (const [id, label] of STAGES) {
  const li = document.createElement("li");
  li.id = "st-" + id;
  li.innerHTML = `<span class="dot"></span>${label}`;
  $("stages").append(li);
}
function mark(id, state) { // pending | run | ok | fail
  const li = $("st-" + id);
  li.className = state;
}

let vm = null;
let nodeRunning = false; // a kernel is up (or coming up) in this tab
let onboardedNow = false; // this start onboarded the node (vs. re-verified it)
let hasDebug = false;    // the server offers EVE's debug service image
const diskDev = { services: "", debug: "" }; // guest device of each optional disk ("" = not attached)
// The node's network relay: this site (default) or this computer, where
// web/local-relay.mjs runs (chosen under More → Network, per browser). A
// local relay sends the traffic out from the visitor's own network and
// lets apps' port maps listen on their computer.
const LOCAL_RELAY = "ws://127.0.0.1:8091";
const SITE_WS = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
function relayChoice() { try { return localStorage.getItem("evek.relay") === "local" ? "local" : ""; } catch { return ""; } }
const relayBase = () => (relayChoice() === "local" ? LOCAL_RELAY : SITE_WS);
/** A local relay that isn't running fails the start here, clearly, rather
 * than the node's traffic quietly going through the site. */
async function checkLocalRelay() {
  const ok = await new Promise((res) => {
    let ws;
    try { ws = new WebSocket(`${LOCAL_RELAY}/wisp/`); } catch { res(false); return; }
    ws.binaryType = "arraybuffer";
    // generous: the browser may first ask whether this site may reach the computer
    const t = setTimeout(() => { ws.close(); res(false); }, 60000);
    ws.onmessage = () => { clearTimeout(t); ws.close(); res(true); }; // the relay's first credit packet
    ws.onerror = () => { clearTimeout(t); res(false); };
  });
  if (!ok) throw new Error(`no relay answers at ${LOCAL_RELAY} on this computer. Start it (cd web && npm install && node local-relay.mjs), or set More → Network back to "Through this site".`);
}
let deviceUuid = "";
// the guest reaches this page's server at 10.0.2.2:<port> (hostLoopback);
// the server says which port, since behind a TLS proxy the page's own
// port (443) is not where the server listens
const SVC_BASE = SITE.svcBase ?? `${location.protocol}//10.0.2.2:${location.port || (location.protocol === "https:" ? "443" : "80")}`;
let watchTimers = []; // intervals tied to the running kernel

async function sh(cmd, show = true) {
  const r = await vm.exec("/usr/bin/sudo", ["/bin/sh", "-c", cmd], { pty: false });
  const [out, err] = await Promise.all([new Response(r.stdout).text(), new Response(r.stderr).text()]);
  await r.exited;
  if (show) {
    const t = (out + err).trim();
    if (t) log(t);
  }
  return out + err;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (buf) => {
  const u = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Write bytes to a guest file via exec, chunked: an exec frame tops out
 * at 64 KB, and the zedcloud seed's CA bundle is far bigger. */
async function writeGuestFile(gpath, buf) {
  const u = new Uint8Array(buf);
  await sh(`: > ${gpath}`, false);
  const CHUNK = 45000; // base64 of 45 KB ≈ 60 KB, under the frame limit
  for (let i = 0; i < u.length; i += CHUNK)
    await sh(`printf '%s' '${b64(u.subarray(i, i + CHUNK))}' | base64 -d >> ${gpath}`, false);
}

async function stage(id, fn) {
  mark(id, "run");
  try { await fn(); mark(id, "ok"); }
  catch (e) { mark(id, "fail"); log(`stage ${id} failed: ${e?.message ?? e}`, "err"); throw e; }
}

/** One tab per slot: hold a Web Lock on the data-disk name for as long
 * as this page lives; a second tab on the same slot is refused instead
 * of corrupting the disk. */
let haveSlot = false;
function acquireSlot() {
  if (haveSlot || !navigator.locks) return Promise.resolve(true); // held already, or no Web Locks
  return new Promise((res) => {
    navigator.locks.request("kwdisk:" + DATA_DISK, { ifAvailable: true }, (lock) => {
      haveSlot = lock !== null;
      res(haveSlot);
      if (lock) return new Promise(() => {}); // hold until the tab closes
    }).catch(() => res(true));
  });
}

async function boot(opts = {}) {
  $("boot").disabled = true;
  bootFailed = false;
  for (const [id] of STAGES) mark(id, "");    // clear a previous run's marks
  if (!opts.reboot && !(await acquireSlot())) {
    log(`node "${nodeName(slot)}" is already running in another window or tab of this browser; use Node → + New node… for a second node`, "err");
    busyElsewhere = true;
    updateGuide();
    return;
  }
  const sup = await checkSupport();
  if (sup && sup.ok === false) { log("browser not supported: " + sup.problems.join("; "), "err"); return; }
  nodeRunning = true;
  updateGuide();
  if (!opts.reboot && $("fresh").checked) {
    log("fresh boot: resetting the data disk (device identity included)");
    await resetDataDisk({ name: DATA_DISK });
    // the new serial (and default name) were made when the reset was chosen
  }
  // the slot is bound to this controller once onboarding succeeds (bindSlot)
  profileId = $("ctrl").value;
  const profile = PROFILES[profileId] ?? PROFILES.adam;
  $("ctrl").disabled = true;
  $("ctrlinfo").textContent = profile.label;
  const cpus = crossOriginIsolated ? 2 : 1;
  $("cpus").textContent = `${cpus} cpu${cpus > 1 ? "s" : ""}${crossOriginIsolated ? " (isolated)" : ""}`;

  await stage("boot", async () => {
    const template = new Uint8Array(await (await fetch("/assets/kwdata.kwsparse.gz")).arrayBuffer());
    // EVE's debug service (sshd, collect-info) is optional: a third disk
    // when the server has the image
    hasDebug = await fetch("/share/debug.erofs", { method: "HEAD" }).then((r) => r.ok).catch(() => false);
    // the stock EVE services (device logs, Edge View) as a disk too, so the
    // node needs nothing from the relay's machine; an older server without
    // it falls back to the node downloading them (SVC_BASE)
    const hasServices = await fetch("/share/services.erofs", { method: "HEAD" }).then((r) => r.ok).catch(() => false);
    // optional disks follow data (wdb) and pillar (wdc): wdd, wde, …
    const extra = [...(hasServices ? ["services"] : []), ...(hasDebug ? ["debug"] : [])];
    for (const n of ["services", "debug"])
      diskDev[n] = extra.includes(n) ? `/dev/wd${String.fromCharCode(100 + extra.indexOf(n))}` : "";
    if (relayChoice() === "local") { await checkLocalRelay(); log(`network: through this computer (${LOCAL_RELAY})`, "dim"); }
    vm = await createKernel({
      worker: true,
      kernel: new URL("/assets/unkernel.wasm", location.href).href,
      distro: new URL("/assets/alpine.erofs", location.href).href,
      // "getty" makes domainmgr skip startGetty (it would chroot the empty
      // /hostfs and fatal); the rest matches the bundled command line.
      cmdline: "console=hvc0 rdinit=/init getty",
      cpus,
      memoryMiB: 2048,
      net: {
        kind: "net",
        backend: { kind: "wisp", servers: `${relayBase()}/wisp/` },
        // guest 10.0.2.2 -> the relay machine's 127.0.0.1 (Adam in the local lab)
        hostLoopback: true,
      },
      disks: [
        // > 4 GiB free: below 4096 MB free EVE's agents run a slow
        // clear-space loop over /persist at every start
        { kind: "data", template, name: DATA_DISK, size: 6 * 2 ** 30 },
        { kind: "http", url: new URL("/share/pillar.erofs", location.href).href, readOnly: true },
        ...extra.map((n) => ({ kind: "http", url: new URL(`/share/${n}.erofs`, location.href).href, readOnly: true })),
      ],
      onProgress: (p) => { if (p.stage) log(`[boot] ${p.stage}${p.loaded ? ` ${Math.round(p.loaded / 1048576)} MiB` : ""}`, "dim"); },
    });
    globalThis.vm = vm; // for debugging from the devtools console
    vm.onOutput((b) => term.write(b));
    term.onData((d) => vm.write(d));
    // vm.exited settles with {code, reason}: halt codes are 0 power off,
    // 1 halt, 2 restart (a controller-requested reboot ends as 2)
    vm.exited.then((r) => {
      const code = r?.code ?? r;
      log(`kernel exited (${r?.reason ?? "?"}, code ${code})`, code === 2 ? "warn" : "err");
      portmaps.stop();
      for (const t of watchTimers.splice(0)) clearInterval(t);
      if (code === 2) {
        // boot the same node again: same identity, same controller
        log("rebooting the node…", "okline");
        setTimeout(() => boot({ reboot: true }).catch(onBootFailed), 1500);
      } else {
        $("appstate").textContent = "node stopped";
        $("boot").disabled = false;
        nodeRunning = false;
        updateGuide();
      }
    }).catch(() => {});
    await sh("echo guest up: $(uname -m) $(uname -r)");
  });

  // pillar rootfs: erofs (wdc) + writable overlay upper on the data disk
  await stage("pillar", () => sh(
    "mkdir -p /mnt/pillar /data/eve/upper /data/eve/work /eve && mount -t erofs -o ro /dev/wdc /mnt/pillar && mount -t overlay overlay -olowerdir=/mnt/pillar,upperdir=/data/eve/upper,workdir=/data/eve/work /eve && echo pillar-root-ok"));

  await stage("env", async () => {
    // seed files for /config (device identity + controller address + PKI)
    const dir = profile.configDir;
    const files = ["onboard.cert.pem", "onboard.key.pem", "root-certificate.pem", "v2tlsbaseroot-certificates.pem"];
    await sh("mkdir -p /tmp/eve-config", false);
    for (const f of files) {
      const r = await fetch(`/share/${dir}/` + f);
      if (!r.ok) throw new Error(`fetch ${dir}/${f}: ${r.status}`);
      await writeGuestFile(`/tmp/eve-config/${f}`, await r.arrayBuffer());
    }
    // /config/server: from the profile's field (zedcloud) or the seed dir
    let server;
    if (profile.serverFrom === "field") server = zcAddrs()?.device ?? "";
    else {
      const r = await fetch(`/share/${dir}/server`);
      if (!r.ok) throw new Error(`fetch ${dir}/server: ${r.status}`);
      server = (await r.text()).trim();
    }
    if (!/^[A-Za-z0-9.-]+(:\d+)?$/.test(server)) throw new Error(`bad controller address "${server}"`);
    await sh(`printf '%s' '${server}' > /tmp/eve-config/server`, false);
    $("ctrlinfo").textContent = `${profile.label} · ${server}`;
    // the page's serial goes into the seed; existing identities keep theirs
    await sh(`printf '%s' '${serial}' > /tmp/eve-config/soft_serial`, false);
    await sh(`
set -e
mkdir -p /data/persist /eve/persist /eve/config /eve/run /eve/dev /eve/proc /eve/sys /eve/tmp /eve/hostfs
mount --bind /data/persist /eve/persist
# 755 like EVE's /run: it is also the debug service's /root/.ssh, and
# sshd (StrictModes) refuses keys under a world-writable directory
mount -t tmpfs -o mode=755 tmpfs /eve/run
mkdir -p /eve/run/global
mount --rbind /dev /eve/dev
mount -t proc proc /eve/proc
mount --rbind /sys /eve/sys
mkdir -p /data/eve-config
mount --bind /data/eve-config /eve/config
if [ ! -s /eve/config/server ]; then
  cp /tmp/eve-config/* /eve/config/
  chmod 600 /eve/config/onboard.key.pem
  echo config-seeded
fi
# no hardware serial in this guest: the soft serial (sent by the client,
# accepted by controllers) is the device's registrable name. It is part
# of the identity, so it is written once and kept afterwards.
if [ ! -s /eve/config/soft_serial ]; then
  cp /tmp/eve-config/soft_serial /eve/config/soft_serial 2>/dev/null || printf 'evek-%s' "$(head -c6 /dev/urandom | od -An -tx1 | tr -d ' \n')" > /eve/config/soft_serial
fi
echo "soft-serial: $(cat /eve/config/soft_serial)"
cp /etc/resolv.conf /eve/etc/resolv.conf
mkdir -p /sys/fs/cgroup/eve
echo '+cpu +memory +pids' > /sys/fs/cgroup/cgroup.subtree_control || true
# EVE's own init enables routing; zedrouter's NAT from the app bridge to
# the uplink (app Internet access) is dead without it
echo 1 > /proc/sys/net/ipv4/ip_forward
echo eve-env-ok`);
    // pre-existing identities keep their serial: show the real one
    const actual = (await sh("cat /eve/config/soft_serial 2>/dev/null", false)).trim();
    if (/^[A-Za-z0-9-]{4,40}$/.test(actual) && actual !== serial) {
      serial = actual;
      localStorage.setItem(SERIAL_KEY, serial);
      $("serial").textContent = serial;
      log(`existing identity: serial is ${serial}`, "dim");
    }
  });

  await stage("facade", () => sh(`
mkdir -p /eve/persist/log /eve/persist/status /eve/persist/agentdebug /eve/persist/tmp /eve/persist/certs /eve/run/global
# nim parks after restoring a persisted DPCL (no re-test): start it empty
rm -rf /eve/persist/status/nim/DevicePortConfigList
# stale crash markers send zedagent to its backup config
rm -f /eve/persist/reboot-reason* /eve/persist/reboot-stack* /eve/persist/log/reboot-* 2>/dev/null
rm -rf /eve/persist/agentdebug 2>/dev/null
printf IMGA > /eve/run/eve.id
# containers flavor: /run/eve-hv-type=null or domainmgr waits for kvm forever
printf null > /eve/run/eve-hv-type
# zboot facade over two loop devices (no real EVE partitions here)
[ -f /data/eve/imga.img ] || dd if=/dev/zero of=/data/eve/imga.img bs=1M count=8 2>/dev/null
[ -f /data/eve/imgb.img ] || dd if=/dev/zero of=/data/eve/imgb.img bs=1M count=8 2>/dev/null
# this guest has /dev/loop-control but no /dev/loopN nodes: make them
[ -b /dev/loop0 ] || mknod /dev/loop0 b 7 0
[ -b /dev/loop1 ] || mknod /dev/loop1 b 7 1
losetup /dev/loop0 2>/dev/null || losetup /dev/loop0 /data/eve/imga.img
losetup /dev/loop1 2>/dev/null || losetup /dev/loop1 /data/eve/imgb.img
[ -f /eve/usr/bin/zboot.real ] || mv /eve/usr/bin/zboot /eve/usr/bin/zboot.real
cat > /eve/usr/bin/zboot <<'ZEOF'
#!/bin/sh
cmd="$1"; shift 2>/dev/null || true
case "$cmd" in
  curpart) echo IMGA ;;
  partdev) [ "$1" = IMGB ] && echo /dev/loop1 || echo /dev/loop0 ;;
  partdevsize) echo 8388608 ;;
  partstate) [ "$1" = IMGA ] && echo active || echo unused ;;
  # a controller-requested reboot ends here: really restart the kernel
  # (the page sees exit code 2 and boots the node again). sync first:
  # reboot -f is immediate, and EVE has just persisted that it processed
  # the reboot command — losing that write makes the next boot repeat it.
  reset) sync; sleep 1; reboot -f 2>/dev/null; busybox reboot -f 2>/dev/null; exit 0 ;;
  poweroff) sync; sleep 1; poweroff -f 2>/dev/null; busybox poweroff -f 2>/dev/null; exit 0 ;;
  set_partstate|*) exit 0 ;;
esac
ZEOF
chmod +x /eve/usr/bin/zboot
# containerd/runc for the chroot (EVE ships them in a separate package
# container); Alpine's are the same upstream
grep -q community /etc/apk/repositories || sed -n 's#/main\$#/community#p' /etc/apk/repositories >> /etc/apk/repositories
apk update 2>&1 | tail -1
apk add containerd runc 2>&1 | tail -1
apk add containerd-ctr 2>&1 | tail -1 || true
for b in /usr/bin/containerd /usr/bin/containerd-shim-runc-v2 /usr/bin/ctr /usr/bin/runc /sbin/runc /usr/sbin/runc; do
  [ -f "$b" ] && cp -f "$b" /eve/usr/bin/
done
echo runtime-copied
# pillar's libxt_CONNMARK.so has only the match, not the target: use
# Alpine's full xtables stack
apk add iptables ip6tables 2>&1 | tail -1
# socat carries inbound port mappings: guest loopback -> the app
apk add socat 2>&1 | tail -1
# stock EVE services that live beside pillar on real EVE-OS (each its own
# container there): device logs (memlogd + logwrite, newlogd) and
# edgeview. They come on the services disk (build-services-erofs.sh) and
# are copied whenever the disk has a different build, so a new image
# updates the node; an older server without that disk serves them for
# download. Best-effort: a missing binary only disables that service.
SVCDEV=${diskDev.services}
if [ -n "$SVCDEV" ] && [ -b "$SVCDEV" ]; then
  mkdir -p /mnt/services
  mountpoint -q /mnt/services || mount -t erofs -o ro "$SVCDEV" /mnt/services
fi
for f in newlog/memlogd newlog/logwrite newlog/newlogd edgeview/edge-view edgeview/edge-view-init.sh; do
  b=/eve/usr/bin/\${f#*/}
  if [ -f /mnt/services/$f ]; then
    cmp -s /mnt/services/$f "$b" || { cp -f /mnt/services/$f "$b.tmp" && chmod +x "$b.tmp" && mv "$b.tmp" "$b"; } || { rm -f "$b.tmp"; echo "EVE service binary $f unavailable"; }
  else
    [ -x "$b" ] || { wget -q -O "$b.tmp" ${SVC_BASE}/share/$f && chmod +x "$b.tmp" && mv "$b.tmp" "$b"; } || { rm -f "$b.tmp"; echo "EVE service binary $f unavailable"; }
  fi
done
cp -f /usr/sbin/xtables-nft-multi /eve/usr/sbin/xtables-nft-multi 2>/dev/null
cp -f /usr/lib/xtables/*.so /eve/usr/lib/xtables/ 2>/dev/null
for l in /usr/lib/libmnl.so* /usr/lib/libnftnl.so* /usr/lib/libxtables.so*; do
  [ -e "$l" ] && cp -fn "$l" /eve/usr/lib/ 2>/dev/null
done
echo xtables-updated
# OCI prestart hooks run "/bin/eve exec pillar <script>": here pillar IS
# the root, the dom0 helper reduces to running the command
cat > /eve/bin/eve <<'EVEOF'
#!/bin/sh
# "eve exec [--fork] <service> cmd…": every service shares EVE's root here;
# from the debug service's root (EVE's / is at /hostfs) step into it
if [ "$1" = exec ]; then
  shift; [ "$1" = --fork ] && shift; shift
  [ -d /hostfs/opt/zededa ] && exec chroot /hostfs "$@"
  exec "$@"
fi
# "eve enter <service>": a shell in that service (pillar = EVE's root)
if [ "$1" = enter ]; then
  [ -d /hostfs/opt/zededa ] && [ "\${2:-pillar}" != debug ] && exec chroot /hostfs /bin/sh -l
  exec /bin/sh -l
fi
exit 0
EVEOF
chmod +x /eve/bin/eve
# domainmgr fatals if it cannot spawn a console getty: stub it
printf '#!/bin/sh\\nexec sleep 2147483647\\n' > /eve/usr/bin/getty && chmod +x /eve/usr/bin/getty
# The content store and volumemgr's state persist across reboots, like
# real EVE: apps come back without re-downloading. (The early bring-up
# wiped both every boot against a torn bolt db that lived under
# /persist/vault — the root moved to /persist/containerd-user since.)
# They must live and die together: wiping one but not the other gives
# domainmgr ghost snapshots.
rm -rf /run/containerd* 2>/dev/null
mkdir -p /eve/persist/containerd /eve/persist/vault/containerd /eve/persist/vault/volumes
cat > /eve/etc/containerd/config.toml <<'CEOF'
version = 2
root = "/persist/containerd"
state = "/run/containerd"
[grpc]
  address = "/run/containerd/containerd.sock"
[debug]
  level = "info"
CEOF
printf 17.14.0-evek > /eve/run/eve-release
# storage-init writes the /persist filesystem type (collect-info reads it)
printf ext4 > /eve/run/eve.persist_type
# EVE's memory reservation: real EVE's init caps the "eve" cgroup and the
# agents read that cap (memory.max) as memory.eve.limit; uncapped ("max")
# EVE reserves everything and refuses every app ("Remaining memory bytes
# 0"). 650 MiB of the tab's 2 GiB leaves about 1.3 GiB for apps.
mkdir -p /sys/fs/cgroup/eve && echo $((650 * 1024 * 1024)) > /sys/fs/cgroup/eve/memory.max
# the image's /etc/hosts is empty (EVE binds the host's): without a
# localhost entry Edge View's "tcp/localhost:22" (the ZEDEDA shell) fails
printf '127.0.0.1\\tlocalhost localhost.localdomain\\n' > /eve/etc/hosts
echo facade-ok`));

  await stage("certs", async () => {
    await sh("chroot /eve sh -c '[ -s /config/device.cert.pem ] && echo device-cert-exists || timeout 120 /opt/zededa/bin/tpmmgr createSoftDeviceCert 2>&1 | tail -2'");
    await sh("chroot /eve sh -c '[ -s /persist/certs/ecdh.cert.pem ] && echo soft-certs-exist || timeout 120 /opt/zededa/bin/tpmmgr createSoftCerts 2>&1 | tail -2'");
  });

  await stage("register", async () => {
    if (profile.admin !== "zedcloud") { log("no pre-registration needed for this controller", "dim"); return; }
    if (!$("zc-token").value.trim()) {
      // the token lives only in page memory, so it is gone after a
      // reload or an automatic reboot — and an already-registered node
      // does not need the account side at all to onboard again
      log(localStorage.getItem(BOUND_KEY)
        ? "already registered with ZEDEDA: no registration needed"
        : "no API token: assuming this node was created in ZEDEDA already", localStorage.getItem(BOUND_KEY) ? "dim" : "warn");
      return;
    }
    await zedcloudRegister();
  });

  await stage("nim", async () => {
    await sh(`
mkdir -p /eve/run/global/DevicePortConfig
cat > /eve/run/global/DevicePortConfig/override.json <<EOF
{
    "Version": 1, "TimePriority": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
    "Ports": [
        { "Dhcp": 4, "Free": true, "IfName": "eth0", "IsMgmt": true, "Name": "Management" }
    ]
}
EOF
mkdir -p /eve/run/watchdog/file /eve/run/watchdog/pid
chroot /eve sh -c '/opt/zededa/bin/onboot.sh 2>&1 | grep -viE "level=(trace|debug)" | tail -5'
chroot /eve sh -c 'nohup /opt/zededa/bin/zedbox > /persist/zedbox.log 2>&1 &' ; echo zedbox-started
sleep 8
chroot /eve sh -c 'nohup /opt/zededa/bin/nim > /persist/nim.log 2>&1 &' ; echo nim-started`);
    log("waiting 40 s for nim to test and publish the port config…", "dim");
    await sleep(40000);
    await sh("ip addr show eth0 | grep 'inet '");
  });

  await stage("onboard", async () => {
    const t0 = Date.now();
    // a device that onboarded before only re-verifies its identity here
    const firstTime = !(await sh("[ -s /eve/persist/status/uuid ] && echo yes", false)).includes("yes");
    onboardedNow = firstTime;
    const out = await sh("chroot /eve sh -c 'cd / && timeout 240 /opt/zededa/bin/client selfRegister getUuid 2>&1 | grep -viE \"level=(trace|debug)\" | tail -40'", false);
    log(out.split("\n").slice(-8).join("\n").trim());
    // the uuid file survives a failed client run, so judge by the
    // client's own success line, not by the file
    if (!/client done|getUUID succeeded/.test(out)) {
      const deleted = /device info not found|304 \(Not Modified\)/.test(out);
      throw new Error(deleted
        ? "the controller no longer knows this device's identity (its node was deleted): use More → Reset this node and connect again to create it anew"
        : "the client could not confirm the device's identity with the controller (see the log above)");
    }
    deviceUuid = (await sh("cat /eve/persist/status/uuid 2>/dev/null", false)).trim();
    if (!/^[0-9a-f-]{36}$/.test(deviceUuid)) throw new Error("no device UUID after client run");
    $("uuid").textContent = deviceUuid;
    const secs = Math.round((Date.now() - t0) / 1000);
    log(firstTime ? `onboarded in ${secs} s as ${deviceUuid}`
                  : `identity verified with the controller in ${secs} s (already onboarded as ${deviceUuid})`, "okline");
    bindSlot(profileId);
  });

  await stage("push", async () => {
    if (profile.admin !== "adam") {
      log("apps for this node are managed at the controller (deploy there to see them run here)", "dim");
      return;
    }
    const r = await fetch(`/api/push?uuid=${deviceUuid}`, { method: "POST" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error ?? `push: HTTP ${r.status}`);
    log("nginx app config set in Adam for this device", "okline");
  });

  await stage("agents", async () => {
    // pillar spawns the user containerd itself and Fatalfs zedbox if it
    // exits: never start our own, strip [cgroup] from user.toml in place,
    // and point its root away from /persist/vault (bolt hangs there).
    await sh(`
[ -f /eve/etc/containerd/user.toml.orig ] || cp /eve/etc/containerd/user.toml /eve/etc/containerd/user.toml.orig
sed -e "/^.cgroup.\$/,+1d" -e "s#/persist/vault/containerd#/persist/containerd-user#" /eve/etc/containerd/user.toml.orig > /eve/etc/containerd/user.toml
mkdir -p /eve/persist/containerd-user
chroot /eve sh -c "nohup /usr/bin/containerd -c /etc/containerd/config.toml > /persist/containerd-sys.log 2>&1 &"
sleep 6
ls /eve/run/containerd/containerd.sock 2>&1`);
    await sh("chroot /eve sh -c 'for a in vaultmgr tpmmgr nodeagent baseosmgr zedagent; do nohup /opt/zededa/bin/$a > /dev/null 2>&1 & sleep 2; done; echo lean-agents-started'");
    let fresh = false;
    for (let i = 0; i < 10 && !fresh; i++) {
      await sleep(30000);
      const t = await sh("[ /eve/persist/checkpoint/lastconfig -nt /eve/run/eve.id ] && echo FRESH || echo stale", false);
      log(`t+${(i + 1) * 30}s config checkpoint: ${t.trim()}`, "dim");
      fresh = t.includes("FRESH");
    }
    if (!fresh) log("no fresh config yet; starting app agents anyway", "warn");
    await sh("chroot /eve sh -c 'for a in zedmanager zedrouter volumemgr downloader verifier domainmgr msrv loguploader; do nohup /opt/zededa/bin/$a > /dev/null 2>&1 & sleep 2; done; echo app-agents-started'");
    // EVE's out-of-pillar services. newlogd needs the controller config
    // item vector.enabled=false (we run no vector); with it, device logs
    // flow memlogd -> newlogd -> loguploader -> the controller. The
    // edgeview supervisor starts edge-view whenever a session token
    // arrives, like real EVE's service loop.
    await sh(`
rm -f /eve/run/memlogdq.sock /eve/run/linuxkit-external-logging.sock
if [ -x /eve/usr/bin/memlogd ] && [ -x /eve/usr/bin/logwrite ] && [ -x /eve/usr/bin/newlogd ]; then
  chroot /eve /usr/bin/memlogd -daemonize -socket-log /run/linuxkit-external-logging.sock -socket-query /run/memlogdq.sock
  chroot /eve sh -c 'setsid /usr/bin/logwrite -n pillar tail -n 300 -F /persist/zedbox.log </dev/null >/dev/null 2>&1 &'
  # its console goes nowhere: newlogd builds its vector writer before it
  # reads vector.enabled=false and then retries that socket forever (~2
  # lines/s), harmlessly — logs still batch and upload directly
  chroot /eve sh -c 'setsid /usr/bin/newlogd </dev/null >/dev/null 2>&1 &'
  echo device-logs-started
fi
if [ -x /eve/usr/bin/edge-view-init.sh ] && [ -x /eve/usr/bin/edge-view ]; then
  chroot /eve sh -c 'setsid /usr/bin/edge-view-init.sh </dev/null >>/persist/edgeview.log 2>&1 &'
  echo edgeview-supervisor-started
fi
# EVE's debug service, as on a real device: its own root (the stock
# lfedge/eve-debug image on its own disk, writable overlay on the data disk)
# with the host binds from its build.yml, running its debug-services.sh:
# sshd (keys = /run/authorized_keys, which pillar fills from
# debug.enable.ssh; refuses to start when remote access is disabled) and
# the collect-info watcher Edge View uses for support bundles
DBGDEV=${diskDev.debug}
if [ -n "$DBGDEV" ] && [ -b "$DBGDEV" ]; then
  R=/evedebug
  mkdir -p /mnt/debug /data/debug/upper /data/debug/work $R
  mountpoint -q $R || { mount -t erofs -o ro "$DBGDEV" /mnt/debug &&
    mount -t overlay overlay -olowerdir=/mnt/debug,upperdir=/data/debug/upper,workdir=/data/debug/work $R; }
  bind() { [ -e "$R$2" ] || touch "$R$2"; mountpoint -q "$R$2" || mount --bind "$1" "$R$2"; }
  bind /eve /hostfs; bind /eve/config /config; bind /eve/run /run; bind /eve/tmp /tmp
  bind /sys /sys; bind /eve/etc /hostroot/etc; bind /eve/run /root/.ssh
  # recursive, like a container's /dev: sshd's terminals need /dev/pts
  mountpoint -q $R/dev || mount --rbind /dev $R/dev
  bind /eve/bin/eve /bin/eve; bind /eve/etc/resolv.conf /etc/resolv.conf
  bind /sys/fs/cgroup /sys/fs/cgroup
  mountpoint -q $R/persist || mount --rbind /eve/persist $R/persist
  mountpoint -q $R/proc || mount -t proc proc $R/proc
  # EVE's cgroup for this service (cgroupsPath); collect-info.sh checks it
  mkdir -p /sys/fs/cgroup/eve/services/debug
  sh -c "echo \\$\\$ > /sys/fs/cgroup/eve/services/debug/cgroup.procs; exec chroot $R sh -c 'setsid /sbin/tini -s /usr/bin/debug-services.sh </dev/null >>/persist/debug-services.log 2>&1 &'"
  echo debug-service-started
fi`);
  });

  await stage("app", async () => {
    if (profile.admin !== "adam") {
      // this stage then means "watching the controller", not a workload
      // that ran: nothing is auto-deployed for these profiles
      $("st-app").lastChild.textContent = "Apps: none yet — watching the controller";
      log("node is ready for apps — deploy any app to it from ZEDEDA and it appears here", "dim");
      appWatch();           // keep the panel live as the controller acts
      return;
    }
    // watch the pipeline: download -> verify -> volume -> network -> runc
    for (let i = 0; i < 40; i++) {
      await sleep(30000);
      const s = await sh(`
echo "zedbox=$(ps | grep -c zedbox)"
for f in /eve/run/zedmanager/AppInstanceStatus/*.json; do grep -aoE '"(DisplayName|State|Activated)"[^,}]*' $f 2>/dev/null | head -3; done
for f in /eve/run/volumemgr/VolumeStatus/*.json /eve/persist/status/volumemgr/VolumeStatus/*.json; do [ -f $f ] && grep -aoE '"(State|Progress)"[^,}]*' $f | head -2; done
ps | grep 'nginx' | grep -v grep | head -2
echo "fserr=$(dmesg | grep -c 'EXT4-fs error (device wdb)')"`, false);
      const fserr = Number(/fserr=(\d+)/.exec(s)?.[1] ?? 0);
      if (fserr > 0)
        throw new Error(`the data disk is corrupted (${fserr} ext4 errors on /dev/wdb, e.g. two kernels once shared this slot); use More → Reset this node, or create a new node`);
      const nginx = /nginx: master/.test(s);
      const act = /"Activated":true/.test(s);
      $("appstate").textContent = act ? (nginx ? "RUNNING" : "activated") :
        /"State":1(0[0-9]|10)/.test(s) ? "installing…" : /State/.test(s) ? "downloading…" : "waiting for config…";
      log(`t+${(i + 1) * 30}s app: ${s.replace(/\s+/g, " ").trim().slice(0, 200)}`, "dim");
      if (nginx && act) {
        const ps = s.split("\n").filter((l) => /nginx/.test(l)).join("\n");
        log("nginx is running inside the browser-tab EVE node:\n" + ps, "okline");
        return;
      }
    }
    throw new Error("nginx did not come up within 20 min");
  });

  if (profile.admin === "adam") $("appstate").textContent = "RUNNING";
  log(onboardedNow ? `EVE node up: onboarded to ${controllerLabel()} and managed by it.`
                   : `EVE node up and managed by ${controllerLabel()} (already onboarded).`, "okline");
  // port maps listen on the relay's machine: offered when that is this
  // computer (local page server or local relay), or the site opts in
  if (SITE.inbound || relayChoice() === "local") portmaps.start();
  else $("portmap").textContent = "not offered on this site (use More → Network → This computer)";
}

/** Keep the app panel current while the controller deploys and removes
 * apps (profiles with no auto-pushed demo app). */
function appWatch() {
  let last = "";
  watchTimers.push(setInterval(async () => {
    try {
      const s = await sh(`for f in /eve/run/zedmanager/AppInstanceStatus/*.json; do grep -aoE '"(DisplayName|Activated)"[^,}]*' $f 2>/dev/null | head -2; done`, false);
      const apps = [...s.matchAll(/"DisplayName":"([^"]+)"\s*"Activated":(\w+)/g)]
        .map((m) => `${m[1]}${m[2] === "true" ? " (running)" : " (starting)"}`);
      const now = apps.join(", ") || "none yet — deploy one from ZEDEDA";
      $("appstate").textContent = now;
      $("st-app").lastChild.textContent = apps.length
        ? `Apps: ${now}` : "Apps: none yet — watching the controller";
      if (now !== last) { log(`apps: ${now}`, "dim"); last = now; }
    } catch {}
  }, 30000));
}

/**
 * The inbound side of the apps' PORTMAP ACEs (node port -> app port), read
 * from what the node received from the controller: zedrouter's published
 * AppNetworkStatus holds each app interface's ACLs and its assigned IP.
 * The browser has no listening sockets, so the relay plays the uplink: it
 * listens on 127.0.0.1:<node port> on its host and splices each connection
 * over /inbound to this page, which delivers it into the guest with
 * vm.connect() to a socat on the guest's loopback that forwards to the
 * app. Reconciled every 15 s, so controller changes apply without a reboot.
 */
const portmaps = (() => {
  const SEP = "--evek-ans--";
  const active = new Map(); // node port -> {sig, app, appIp, appPort, state}
  const conns = new Map();  // relay connection id -> {sock, writer, pending}
  let ws = null, busy = false, timer = null;

  /** Desired TCP mappings, keyed by node port. */
  async function desired() {
    const out = await sh(`for f in /eve/run/zedrouter/AppNetworkStatus/*.json; do [ -f "$f" ] && { cat "$f"; echo; echo ${SEP}; }; done`, false);
    const want = new Map();
    for (const chunk of out.split(SEP)) {
      let st;
      try { st = JSON.parse(chunk.trim()); } catch { continue; }
      if (!st?.Activated) continue;
      for (const ad of st.AppNetAdapterList ?? []) {
        const appIp = ad.AssignedAddresses?.IPv4Addrs?.[0]?.Address;
        for (const acl of ad.ACLs ?? []) {
          for (const act of acl.Actions ?? []) {
            if (!act.PortMap) continue;
            const m = Object.fromEntries((acl.Matches ?? []).map((x) => [x.Type, String(x.Value)]));
            const proto = (m.protocol ?? "").toLowerCase(), port = Number(m.lport), appPort = Number(act.TargetPort);
            const where = `${st.DisplayName}/${ad.Name} rule "${acl.Name}"`;
            // TODO(udp): relay UDP PORTMAPs. Outbound UDP works (SDK
            // 0.2.0-261128: guest flows ride Wisp UDP streams), but inbound
            // needs a way to hand the guest a datagram it did not ask for:
            // vm.connect() is TCP only and the relay's /inbound is TCP.
            if (proto !== "tcp" && proto !== "6") { warnOnce(`${where}: only TCP port maps are relayed (got "${proto}"; UDP needs inbound datagram support in unkernel)`); continue; }
            if (!(port > 0 && port < 65536 && appPort > 0 && appPort < 65536)) { warnOnce(`${where}: bad ports ${m.lport} -> ${act.TargetPort}`); continue; }
            if (!appIp) continue; // no address yet; picked up on a later pass
            if (want.has(port)) { warnOnce(`${where}: node port ${port} is already mapped; ignored`); continue; }
            want.set(port, { app: st.DisplayName, appIp, appPort, sig: `${appIp}:${appPort}` });
          }
        }
      }
    }
    return want;
  }

  const warned = new Set();
  function warnOnce(msg) { if (!warned.has(msg)) { warned.add(msg); log(`portmap: ${msg}`, "warn"); } }

  // Find socat by its own argv in /proc: pgrep -f would match this sh -c,
  // whose command line contains the pattern.
  const killForwarder = (port) => sh(`for d in /proc/[0-9]*; do case "$(tr '\\0' ' ' < $d/cmdline 2>/dev/null)" in "socat TCP-LISTEN:${port},"*) kill \${d#/proc/} 2>/dev/null;; esac; done; true`, false);
  async function startForwarder(port, appIp, appPort) {
    const listening = `netstat -tln 2>/dev/null | grep -q "127.0.0.1:${port} "`;
    const up = await sh(`if ! ${listening}; then setsid socat TCP-LISTEN:${port},bind=127.0.0.1,reuseaddr,fork TCP:${appIp}:${appPort} </dev/null >/dev/null 2>&1 & fi; sleep 1; ${listening} && echo forwarder-up`, false);
    return up.includes("forwarder-up");
  }

  function render() {
    const rows = [...active].filter(([, a]) => a.state === "live").map(([p, a]) => `localhost:${p} → ${a.app} ${a.appIp}:${a.appPort}`);
    $("portmap").textContent = rows.length ? rows.join("\n") : "—";
  }

  // binary data frames pass through as is; control messages go as JSON
  function send(msg) {
    if (ws?.readyState !== WebSocket.OPEN) return;
    ws.send(typeof msg === "string" || msg instanceof Uint8Array ? msg : JSON.stringify(msg));
  }

  function connectRelay() {
    if (ws && ws.readyState <= WebSocket.OPEN) return;
    ws = new WebSocket(`${relayBase()}/inbound`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => { for (const [p, a] of active) if (a.state !== "error") { a.state = "pending"; send({ t: "listen", port: p }); } };
    ws.onclose = () => {
      for (const c of conns.values()) c.sock?.close().catch(() => {});
      conns.clear();
      for (const a of active.values()) if (a.state === "live") a.state = "pending";
      render();
    };
    ws.onmessage = onRelayMessage;
  }

  async function onRelayMessage(e) {
    if (typeof e.data !== "string") {
      const id = new DataView(e.data).getUint32(0, true);
      const c = conns.get(id);
      if (!c) return;
      // bytes can arrive while "open" still awaits vm.connect(): buffer them
      if (c.writer) c.writer.write(new Uint8Array(e.data, 4)).catch(() => {});
      else c.pending.push(new Uint8Array(e.data.slice(4)));
      return;
    }
    const m = JSON.parse(e.data);
    const a = active.get(m.port);
    if (m.t === "listening" && a) {
      a.state = "live";
      log(`portmap live: http://localhost:${m.port}/ → ${a.app} ${a.appIp}:${a.appPort}`, "okline");
      render();
    } else if (m.t === "error" && a) {
      a.state = "error"; // not retried until the controller changes this mapping
      log(`portmap: the relay cannot listen on ${m.port}: ${m.error}`, "err");
      render();
    } else if (m.t === "open") {
      // register synchronously so data frames racing the connect buffer up
      const c = { sock: null, writer: null, pending: [] };
      conns.set(m.id, c);
      try {
        const sock = await vm.connect(m.port);
        if (!conns.has(m.id)) { sock.close().catch(() => {}); return; } // relay closed meanwhile
        c.sock = sock;
        c.writer = sock.writable.getWriter();
        for (const chunk of c.pending.splice(0)) c.writer.write(chunk).catch(() => {});
        (async () => {
          try {
            for await (const chunk of sock.readable) {
              const f = new Uint8Array(4 + chunk.length);
              new DataView(f.buffer).setUint32(0, m.id, true);
              f.set(chunk, 4);
              send(f);
            }
          } catch {}
          if (conns.delete(m.id)) send({ t: "close", id: m.id });
        })();
      } catch (err) {
        log(`portmap: connection on ${m.port} into the guest failed: ${err?.message ?? err}`, "err");
        conns.delete(m.id);
        send({ t: "close", id: m.id });
      }
    } else if (m.t === "close") {
      const c = conns.get(m.id);
      conns.delete(m.id);
      c?.sock?.close().catch(() => {});
    }
  }

  async function reconcile() {
    if (busy) return;
    busy = true;
    try {
      connectRelay();
      const want = await desired();
      for (const [p, a] of [...active]) {
        if (want.get(p)?.sig === a.sig) continue;
        active.delete(p);
        send({ t: "unlisten", port: p });
        await killForwarder(p);
        log(`portmap removed: ${p} (${a.app} ${a.sig})`, "dim");
      }
      for (const [p, w] of want) {
        if (active.has(p)) continue;
        if (!(await startForwarder(p, w.appIp, w.appPort))) { log(`portmap: guest forwarder for ${p} did not start`, "err"); continue; }
        active.set(p, { ...w, state: "pending" });
        send({ t: "listen", port: p });
      }
      render();
    } catch (err) {
      log(`portmap: ${err?.message ?? err}`, "err");
    } finally {
      busy = false;
    }
  }

  return {
    start() { if (!timer) { reconcile(); timer = setInterval(reconcile, 15000); } },
    /** The kernel is gone: stop reconciling, drop relay listeners and splices. */
    stop() {
      if (timer) { clearInterval(timer); timer = null; }
      try { ws?.close(); } catch {}   // the relay closes our listeners with it
      ws = null;
      conns.clear();
      active.clear();
      render();
    },
  };
})();

/**
 * Create + activate the edge node in a zedcloud account before the guest's
 * client runs, through the same-origin /zapi proxy (CORS forbids direct
 * calls). The token is read from the form, used per request, stored
 * nowhere. Endpoint paths follow zededa/terraform-provider-zedcloud
 * (POST /v1/devices etc.) — verify against the live cluster at the first
 * real test; names may be given as IDs to bypass the lookup endpoints.
 */
async function zedcloudRegister() {
  const apiBase = zcAddrs()?.api;
  if (!apiBase) throw new Error("ZEDEDA: choose your ZEDEDA orchestrator instance (or paste the URL of its web UI)");
  const token = $("zc-token").value.trim();
  const plan = zcPlan();
  const name = ($("zc-name").value.trim() || nodeName(slot)).replace(/[^A-Za-z0-9._-]/g, "");
  if (!token) throw new Error("ZEDEDA: paste an API token (kept in memory only)");
  if (!plan.ok) throw new Error(`ZEDEDA: ${plan.missing}`);
  const call = async (method, p, body) => {
    const r = await fetch("/zapi" + p, {
      method,
      headers: { "x-evek-zedcloud-api": apiBase, "x-evek-zedcloud-token": token, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 300) }; }
    return { ok: r.ok, status: r.status, j };
  };
  const uuidish = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
  const brief = (j) => JSON.stringify(j).slice(0, 220);
  const resolve = async (what, value, path) => {
    if (uuidish(value)) return value;
    const r = await call("GET", `${path}/name/${encodeURIComponent(value)}`);
    const id = r.j?.id ?? r.j?.objectId;
    if (!r.ok || !id) throw new Error(`ZEDEDA: ${what} "${value}": HTTP ${r.status} ${brief(r.j)} — pass its ID directly if the lookup path differs on this cluster`);
    return id;
  };
  // Look an object up by name; create it if it isn't there. Looking first
  // makes "Try again" safe after a half-finished run.
  const ensure = async (what, path, objName, body) => {
    const g = await call("GET", `${path}/name/${encodeURIComponent(objName)}`);
    const have = g.j?.id ?? g.j?.objectId;
    if (g.ok && have) return have;
    log(`ZEDEDA: creating ${what} "${objName}"`, "dim");
    const c = await call("POST", path, body);
    if (c.ok) {
      const id = c.j?.objectId ?? c.j?.id;
      if (id) return id;
      return resolve(what, objName, path);
    }
    if (c.status === 409) return resolve(what, objName, path); // created meanwhile
    if (c.status === 401 || c.status === 403)
      throw new Error(`ZEDEDA: your account may not create the ${what} "${objName}" (HTTP ${c.status}). ` +
        (what === "model" ? "Ask an administrator to create it, or choose an existing ARM64 model." : `Ask an administrator, or choose an existing ${what}.`));
    throw new Error(`ZEDEDA: creating ${what} "${objName}": HTTP ${c.status} ${brief(c.j)}`);
  };

  const projectId = plan.project.create
    ? await ensure("project", "/v1/projects", plan.project.name, {
        name: plan.project.name, title: plan.project.name, type: "TAG_TYPE_PROJECT",
        description: "EVE in a browser nodes",
      })
    : plan.project.id;
  let modelId = plan.model.id;
  if (plan.model.create) {
    const brandId = await ensure("brand", "/v1/brands", EVEB_MODEL, {
      name: EVEB_MODEL, title: "EVE in a browser", systemMfgName: EVEB_MODEL,
      description: "EVE-OS edge nodes running in a browser tab (https://github.com/zededa/eve-browser)",
    });
    modelId = await ensure("model", "/v1/sysmodels", EVEB_MODEL, eveBrowserModel(brandId));
  }
  // the cluster requires a network on the management interface ("network
  // name is required for management interface eth0"): a DHCP client is
  // enough, the relay's DHCP hands out address and DNS
  const netname = plan.network.name;
  if (plan.network.create)
    await ensure("network", "/v1/networks", netname, {
      name: netname, title: netname, projectId,
      description: "eth0 of EVE in a browser nodes (DHCP client)",
      kind: "NETWORK_KIND_V4_ONLY", ip: { dhcp: "NETWORK_DHCP_TYPE_CLIENT" },
    });
  log(`ZEDEDA: creating edge node "${name}" (serial ${serial})`, "dim");
  const create = await call("POST", "/v1/devices", {
    name, title: name, projectId, modelId,
    serialno: serial,
    // ZEDEDA's default onboarding key — the standard EVE onboarding
    // certificate our seed carries
    obkey: "5d0767ee-0547-4569-b530-387e526f8cb9",
    interfaces: [{ intfname: "eth0", netname, intfUsage: "ADAPTER_USAGE_MANAGEMENT" }],
  });
  let devId = create.j?.objectId ?? create.j?.id;
  if (!create.ok) {
    if (create.status === 409 || /already exist|duplicate/i.test(JSON.stringify(create.j))) {
      const r = await call("GET", `/v1/devices/name/${encodeURIComponent(name)}`);
      devId = r.j?.id ?? r.j?.objectId;
      if (!devId) throw new Error(`ZEDEDA: "${name}" exists but lookup failed: HTTP ${r.status} ${brief(r.j)}`);
      // reuse only our own record (a retry after a half-finished create);
      // a node with this name for another device is not ours to take over
      const theirs = r.j?.serialno ?? r.j?.serialNo ?? "";
      if (theirs !== serial)
        throw new Error(`ZEDEDA: a node named "${name}" already exists in this project for another device${theirs ? ` (serial ${theirs})` : ""}. Choose another name for this node and start again.`);
      log(`ZEDEDA: node "${name}" already exists for this device — reusing it`, "dim");
    } else {
      throw new Error(`ZEDEDA: create: HTTP ${create.status} ${brief(create.j)}`);
    }
  }
  if (devId) {
    localStorage.setItem(NAME_KEY(slot), name); // registered: the name stays
    const a = await call("PUT", `/v1/devices/id/${devId}/activate`);
    if (!a.ok) log(`ZEDEDA: activate: HTTP ${a.status} ${brief(a.j)} (may already be active)`, "warn");
    // config items a browser node needs, as typed booleans (zcli's
    // --config writes only stringValue, which the device reads as false):
    // ghw can't size memory in this kernel, and we run no vector service
    const want = { "memory.apps.ignore.check": true, "vector.enabled": false };
    const d = await call("GET", `/v1/devices/id/${devId}`);
    if (d.ok) {
      const node = d.j;
      node.configItem = [
        ...(node.configItem ?? []).filter((i) => !(i.key in want)),
        ...Object.entries(want).map(([key, v]) => ({ key, boolValue: v, stringValue: String(v), valueType: "" })),
      ];
      const p = await call("PUT", `/v1/devices/id/${devId}`, node);
      log(p.ok ? "ZEDEDA: node config items set (memory check off, vector off)"
               : `ZEDEDA: setting config items: HTTP ${p.status} ${brief(p.j)}`, p.ok ? "dim" : "warn");
    }
  }
  log(`ZEDEDA: edge node "${name}" registered with serial ${serial}`, "okline");
}

/**
 * Connect to the zedcloud account and pull everything provisioning
 * needs: projects, models and networks. The dropdowns become the
 * proposal the user confirms before the first start: the last-used
 * choices, else the "EVE-in-a-browser" model and an "eveb-net" network.
 * Whatever the account lacks is offered as "(created for you)" and made at
 * "Create node and start"; "+ New project…" makes a project too. The token
 * is used per request and stored nowhere.
 */
// The node is always aarch64 (unkernel emulates an ARM64 CPU on any host):
// its model must be ARM64, or ZEDEDA hands it amd64 app images.
const EVEB_MODEL = "EVE-in-a-browser";
const EVEB_NET = "eveb-net";
const NEW = "\u0000new"; // option value: made at "Create node and start"
function eveBrowserModel(brandId) {
  return {
    name: EVEB_MODEL, title: "EVE in a browser (ARM64)", brandId,
    description: "An EVE-OS node in a browser tab: aarch64, 2 CPUs, 2 GiB, eth0 management",
    type: "ARM64", state: "SYS_MODEL_STATE_ACTIVE",
    attr: { Cpus: "2", memory: "2G", storage: "6G" },
    // eth0 only: ZEDEDA treats every port of a model as a management port
    // that needs a network, and the tab has one NIC
    ioMemberList: [{
      ztype: "IO_TYPE_ETH", phylabel: "eth0", phyaddrs: { Ifname: "eth0" },
      logicallabel: "eth0", assigngrp: "eth0", usage: "ADAPTER_USAGE_MANAGEMENT", cost: 0,
    }],
  };
}
let zcNets = [];
function zcOption(sel, value, label, name = label) {
  const o = document.createElement("option");
  o.value = value; o.textContent = label; o.dataset.name = name;
  sel.append(o);
  return o;
}
function zcPick(sel, ...names) {
  for (const n of names) {
    const hit = n && [...sel.options].find((o) => o.dataset.name === n);
    if (hit) { sel.value = hit.value; return; }
  }
}
const zcStored = (f) => { try { return localStorage.getItem(`evek.${f}-name`); } catch { return null; } };
function zcSyncProject() {
  const isNew = $("zc-project").value === NEW;
  $("zc-newproj").hidden = !isNew;
  if (isNew && !$("zc-newproj").value) $("zc-newproj").value = "eve-browser";
}
function zcSyncNetworks() {
  const sel = $("zc-network");
  const isNewProject = $("zc-project").value === NEW;
  const pid = isNewProject ? "" : $("zc-project").value;
  const nets = isNewProject ? [] : zcNets.filter((n) => n.projectId === pid);
  const client = nets.filter((n) => (n.ip?.dhcp ?? "") === "NETWORK_DHCP_TYPE_CLIENT");
  const ordered = [...client, ...nets.filter((n) => !client.includes(n))];
  sel.innerHTML = "";
  // network names are unique in the account, so a project whose
  // "eveb-net" was taken by another project gets "eveb-net-<project>";
  // either one already in this project is used rather than created again
  const projName = isNewProject ? $("zc-newproj").value : $("zc-project").selectedOptions[0]?.dataset.name;
  const projNet = `${EVEB_NET}-${String(projName ?? "").replace(/[^A-Za-z0-9._-]/g, "")}`.replace(/-$/, "");
  const own = ordered.find((n) => n.name === EVEB_NET) ?? ordered.find((n) => n.name === projNet);
  if (!own) {
    const name = zcNets.some((n) => n.name === EVEB_NET) ? projNet : EVEB_NET;
    zcOption(sel, NEW, `${name} (DHCP, created for you)`, name);
  }
  for (const n of ordered) zcOption(sel, n.name, n.name);
  sel.disabled = false;
  zcPick(sel, zcStored("zc-network"), own?.name ?? EVEB_NET);
}
/** What "Create node and start" will use and create, or what is missing. */
function zcPlan() {
  const p = $("zc-project").selectedOptions[0], m = $("zc-model").selectedOptions[0], n = $("zc-network").selectedOptions[0];
  const newProj = $("zc-newproj").value.trim().replace(/[^A-Za-z0-9._-]/g, "");
  const project = p?.value === NEW ? { create: true, name: newProj } : { id: p?.value ?? "", name: p?.dataset.name ?? "" };
  const model = m?.value === NEW ? { create: true, name: EVEB_MODEL } : { id: m?.value ?? "", name: m?.dataset.name ?? "" };
  const network = { create: n?.value === NEW, name: n?.dataset.name ?? "" };
  const missing = !zcConnected ? "press Connect to load your account's projects and models"
    : !project.name ? (project.create ? "give the new project a name" : "choose a project")
    : !model.name ? "choose a model"
    : !network.name ? "choose a network for eth0" : "";
  const creates = [project.create && `project “${project.name}”`, model.create && `model “${model.name}”`,
    network.create && `network “${network.name}”`].filter(Boolean);
  return { ok: !missing, missing, project, model, network, creates };
}
/**
 * One cluster, three addresses. Accepts what a user naturally has: the
 * ZEDEDA web UI URL from the browser (https://zedcontrol.<c>.zededa.net/...)
 * or the device endpoint (zedcloud.<c>.zededa.net[:443]). The device talks
 * to zedcloud.<c>:443; the REST API and the web UI live on zedcontrol.<c>.
 */
function zcAddrs(raw = $("zc-cluster").value) {
  let host = String(raw).trim().replace(/^[a-z]+:\/\//i, "").replace(/[/?#].*$/, "").toLowerCase();
  const port = /:(\d+)$/.exec(host)?.[1];
  host = host.replace(/:\d+$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
  const base = host.replace(/^(zedcloud|zedcontrol)\./, "");
  const named = /^(zedcloud|zedcontrol)\./.test(host);
  const device = named ? `zedcloud.${base}:${port && host.startsWith("zedcloud.") ? port : 443}` : `${host}:${port ?? 443}`;
  const ui = named ? `https://zedcontrol.${base}` : `https://${host}`;
  return { device, api: ui, ui };
}
/** Point the ZEDEDA links at the entered cluster. */
function zcSyncLinks() {
  const a = zcAddrs();
  for (const id of ["zc-open", "apps-open"]) {
    const el = $(id);
    if (!el) continue;
    el.style.display = a ? "" : "none";
    if (a) el.href = a.ui + "/cortex/"; // the current web UI (Cortex); "/" is the old one
  }
}
async function zcConnect() {
  const token = $("zc-token").value.trim();
  if (!token) { $("zc-status").textContent = "paste a token first"; return; }
  const apiBase = zcAddrs()?.api;
  if (!apiBase) { $("zc-status").textContent = "choose your ZEDEDA orchestrator instance first"; return; }
  $("zc-status").textContent = "connecting…";
  const call = async (p) => {
    const r = await fetch("/zapi" + p, { headers: { "x-evek-zedcloud-api": apiBase, "x-evek-zedcloud-token": token } });
    if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
    return r.json();
  };
  try {
    const [pr, mo, ne] = await Promise.all([call("/v1/projects"), call("/v1/sysmodels"), call("/v1/networks")]);
    zcNets = ne.list ?? [];
    const projects = pr.list ?? [];
    const ps = $("zc-project");
    ps.innerHTML = "";
    for (const p of projects) zcOption(ps, p.id, p.name);
    zcOption(ps, NEW, "+ New project…", "");
    ps.disabled = false;
    if (!projects.length) ps.value = NEW;
    zcPick(ps, zcStored("zc-project"));
    zcSyncProject();
    // only ARM64 models fit (lists without a type keep everything)
    const arm = (mo.list ?? []).filter((m) => m.type === undefined || /ARM64/i.test(String(m.type)) || m.type === 4);
    const ms = $("zc-model");
    ms.innerHTML = "";
    if (!arm.some((m) => m.name === EVEB_MODEL)) zcOption(ms, NEW, `${EVEB_MODEL} (ARM64, created for you)`, EVEB_MODEL);
    for (const m of arm) zcOption(ms, m.id, m.name);
    ms.disabled = false;
    zcPick(ms, zcStored("zc-model"), EVEB_MODEL);
    zcConnected = true;
    zcSyncNetworks();
    $("zc-status").textContent = `connected: ${projects.length} project${projects.length === 1 ? "" : "s"}. Check the proposed settings below.`;
  } catch (e) {
    $("zc-status").textContent = `connect failed: ${e?.message ?? e}`;
    zcConnected = false;
  }
  updateGuide();
}
let zcConnected = false;

let bootFailed = false;
// the node (slot) is running in another window or tab of this browser: it
// holds the slot's Web Lock. Checked at load, on focus and every few
// seconds, so the card follows the other window starting and closing.
let busyElsewhere = false;
async function checkBusyElsewhere() {
  if (!navigator.locks || haveSlot) return;
  let held = [];
  try { held = (await navigator.locks.query()).held ?? []; } catch { return; }
  const busy = held.some((l) => l.name === "kwdisk:" + DATA_DISK);
  if (busy !== busyElsewhere) { busyElsewhere = busy; updateGuide(); }
}
/** The node onboarded: from now on it belongs to this controller (and, for
 * ZEDEDA, to this cluster), starts without a token, and a pending reset
 * is done. Until then a failed first start keeps the setup editable. */
function bindSlot(id) {
  localStorage.setItem(BOUND_KEY, id);
  if (id === "zedcloud" && (!localStorage.getItem(CLUSTER_KEY) || $("fresh").checked) && uiHost($("zc-cluster").value))
    localStorage.setItem(CLUSTER_KEY, uiHost($("zc-cluster").value));
  $("fresh").checked = false;
  resetUndo = null;
  updateGuide();
}
// the ZEDEDA cluster a node was created on (per node; the drop-down is per browser)
const CLUSTER_KEY = `evek.cluster.${slot}`;
function controllerLabel() {
  const id = localStorage.getItem(BOUND_KEY) ?? $("ctrl").value;
  if (id !== "zedcloud") return PROFILES[id]?.label ?? id;
  const host = localStorage.getItem(CLUSTER_KEY) || uiHost($("zc-cluster").value);
  const known = (SITE.clusters ?? []).find((c) => c.host === host);
  return known ? known.label : host ? `ZEDEDA (${host})` : "ZEDEDA";
}

/**
 * The start card: the node's state, the setup steps while it is new (or
 * being reset), and one main button. A ZEDEDA node is "set up" once its
 * slot is bound (it onboarded before and boots without a token); a new one
 * goes ZEDEDA → API token + Connect → check the proposed settings, and its
 * button reads "Create node and start" until then.
 */
function updateGuide() {
  const zc = $("ctrl").value === "zedcloud";
  const reset = $("fresh").checked;
  const bound = Boolean(localStorage.getItem(BOUND_KEY)) && !reset;
  const needsSetup = zc && !bound;
  const hasCluster = Boolean(zcAddrs());
  const hasToken = Boolean($("zc-token").value.trim());
  const step = !needsSetup ? 0 : !hasCluster ? 1 : !zcConnected ? 2 : 3;

  // state line
  const elsewhere = busyElsewhere && !nodeRunning;
  const [badge, cls, text] =
    elsewhere ? ["In use", "busy", "This node is running in another window or tab of this browser."]
    : bootFailed ? ["Failed", "failed", "A step failed (see the log). Restart the node to try again."]
    : nodeRunning ? ["Running", "running", `Managed by ${controllerLabel()}`]
    : reset ? ["Reset", "reset", "Starts as a new device: its disk and identity will be erased."]
    : bound ? ["Set up", "ready", `Registered with ${controllerLabel()}`]
    : ["New", "new", zc ? "Not set up yet: connect it to your ZEDEDA account." : "Not started yet."];
  $("state-badge").textContent = badge;
  $("state-badge").className = `badge ${cls}`;
  $("state-text").textContent = text;

  // setup block: only for a node that is not bound to a controller yet
  // (a failed first start keeps it, so the name can be changed and retried)
  $("setup").hidden = elsewhere || bound || (nodeRunning && !bootFailed);
  $("ctrl").hidden = Object.keys(PROFILES).length < 2;
  $("zcfields").style.display = zc ? "" : "none";
  for (const el of document.querySelectorAll("#zcfields .step")) {
    const n = Number(el.dataset.step);
    el.classList.toggle("done", n < step);
    el.classList.toggle("now", n === step);
    el.querySelector(".num").textContent = n < step ? "✓" : String(n);
  }
  $("zc-details").hidden = !zcConnected;
  const sel = $("zc-cluster-sel"), input = $("zc-cluster");
  const typing = input.style.display !== "none";
  (typing ? input : sel).classList.toggle("attn", needsSetup && step === 1);
  (typing ? sel : input).classList.remove("attn");
  $("zc-token").classList.toggle("attn", needsSetup && step === 2 && !hasToken);
  $("zc-connect").classList.toggle("go", needsSetup && step === 2 && hasToken);

  // the one main button, and what it will do
  const b = $("boot"), note = $("boot-note");
  note.replaceChildren();
  b.classList.toggle("secondary-btn", nodeRunning || bootFailed);
  if (elsewhere) {
    b.textContent = "In use in another window";
    b.disabled = true;
    const add = document.createElement("button");
    add.className = "linkbtn plain"; add.type = "button";
    add.textContent = "Create a second node instead";
    add.addEventListener("click", () => newNodeDialog());
    note.append(add);
    $("reset-node").disabled = true;
    $("stop-node").hidden = true;
    return;
  }
  if (bootFailed && needsSetup) { b.textContent = "Try again"; b.disabled = false; note.textContent = "Fix the details above if needed, then try again (the node restarts and registers again)."; }
  else if (bootFailed) { b.textContent = "Restart node"; b.disabled = false; note.textContent = "Restarts EVE with the same identity; reloading the page works too."; }
  else if (nodeRunning) { b.textContent = "Restart node"; b.disabled = false; note.textContent = "Restarts EVE with the same identity, like a reboot from ZEDEDA."; }
  else if (needsSetup) {
    b.textContent = "Create node and start";
    const plan = zcPlan();
    b.disabled = !plan.ok;
    const node = `node “${$("zc-name").value.trim() || nodeName(slot)}”`;
    const what = [...plan.creates, node];
    note.textContent = !zcConnected ? "Complete the steps above first."
      : !plan.ok ? `To continue: ${plan.missing}.`
      : `Creates ${what.length > 1 ? what.slice(0, -1).join(", ") + " and " + what.at(-1) : node}` +
        `${plan.project.create ? "" : ` in ${plan.project.name}`}, then starts it.`;
  } else {
    b.textContent = "Start node";
    b.disabled = false;
    note.textContent = bound ? "Starts with its existing identity; no token needed." : "";
  }
  if (reset && !nodeRunning) {
    const keep = document.createElement("button");
    keep.className = "linkbtn"; keep.type = "button"; keep.style.color = "var(--link)"; keep.style.marginLeft = "6px";
    keep.textContent = "Keep this node instead";
    keep.addEventListener("click", undoReset);
    note.append(keep);
  }
  $("reset-node").disabled = !bound;
  $("stop-node").hidden = !nodeRunning;
}

// ---- ZEDEDA cluster drop-down ---------------------------------------------
// Options: the clusters this site proposes (SITE.clusters, from the server's
// EVEK_CLUSTERS) plus ones the visitor added (this browser only), plus
// "Add another". The hidden #zc-cluster input stays the value zcAddrs()
// reads, and is shown for typing a new address.
const CUSTOM_CLUSTERS_KEY = "evek.zc-clusters";
const uiHost = (raw) => { const a = zcAddrs(raw); return a ? new URL(a.ui).host : ""; };
function customClusters() {
  try { return (JSON.parse(localStorage.getItem(CUSTOM_CLUSTERS_KEY) ?? "[]") ?? []).filter((h) => typeof h === "string" && uiHost(h)); }
  catch { return []; }
}
function setCluster(host) {
  $("zc-cluster").value = host;
  try { localStorage.setItem("evek.zc-cluster", host); } catch {}
  zcConnected = false; // a different account: Connect again
  zcSyncLinks();
  updateGuide();
}
function buildClusterSelect(selected) {
  const known = (SITE.clusters ?? []).map((c) => ({ label: c.label, host: c.host }));
  const added = customClusters().filter((h) => !known.some((k) => k.host === h)).map((h) => ({ label: h, host: h }));
  const sel = $("zc-cluster-sel");
  sel.replaceChildren(
    new Option("Choose your ZEDEDA orchestrator instance…", ""),
    ...[...known, ...added].map((c) => new Option(c.label === c.host ? c.host : `${c.label} · ${c.host}`, c.host)),
    new Option("+ Add another orchestrator instance…", "__add"));
  sel.options[0].disabled = true;
  sel.value = [...sel.options].some((o) => o.value === selected) ? selected : "";
}
function addCluster(raw) {
  const host = uiHost(raw);
  if (!host) { $("zc-status").textContent = "That doesn't look like a ZEDEDA orchestrator address; paste the URL of its web UI."; return false; }
  const list = customClusters();
  if (!list.includes(host) && !(SITE.clusters ?? []).some((c) => c.host === host)) {
    list.push(host);
    try { localStorage.setItem(CUSTOM_CLUSTERS_KEY, JSON.stringify(list)); } catch {}
  }
  $("zc-status").textContent = "";
  buildClusterSelect(host);
  $("zc-cluster").style.display = "none";
  setCluster(host);
  return true;
}

// ---- page init ---------------------------------------------------------
function onBootFailed() { bootFailed = true; updateGuide(); }
// the main button starts the node, or restarts a running (or failed) one
$("boot").addEventListener("click", () => {
  if (nodeRunning || bootFailed) restartNode();
  else boot().catch(onBootFailed);
});
/** Restart: EVE goes down like a controller-requested reboot (sync, then
 * reboot -f, kernel exit code 2) and the page boots it again with the same
 * identity. Stop: power off (exit code 0); "Start node" brings it back. */
function guestPower(cmd, note) {
  if (!vm) return;
  $("boot").disabled = true;
  $("boot-note").textContent = note;
  log(note, "warn");
  sh(`sync; (sleep 1; ${cmd} -f) >/dev/null 2>&1 &`, false).catch(() => {});
}
function restartNode() { guestPower("reboot", "Restarting the node (same identity)…"); }
function stopNode() { guestPower("poweroff", "Stopping the node…"); }
$("slot").textContent = slot;
$("serial").textContent = serial;
$("copyserial").addEventListener("click", () => navigator.clipboard?.writeText(serial).catch(() => {}));

const ctrlSel = $("ctrl");
for (const [id, p] of Object.entries(PROFILES)) {
  const o = document.createElement("option");
  o.value = id; o.textContent = p.label;
  ctrlSel.append(o);
}
ctrlSel.value = profileId;
const syncCtrl = () => { $("zcfields").style.display = ctrlSel.value === "zedcloud" ? "" : "none"; updateGuide(); };
ctrlSel.addEventListener("change", syncCtrl);
// a bound slot keeps its controller unless the user asks for a fresh device
const boundNow = localStorage.getItem(BOUND_KEY);
if (boundNow) { $("ctrlinfo").textContent = PROFILES[boundNow]?.label ?? boundNow; ctrlSel.disabled = true; }
// "Reset this node": the next start wipes the disk and makes a new identity
$("reset-node").addEventListener("click", () => {
  const name = nodeName(slot);
  if (!confirm(`Reset ${name}?\n\nThis erases the node's disk in this browser and gives it a new identity. ` +
    `In ZEDEDA it becomes a new edge node (delete the old "${name}" there if you no longer need it).`)) return;
  if (nodeRunning) {
    // a running node's disk can't be wiped under it: reload (powers it
    // off) straight into the reset steps
    try { sessionStorage.setItem(`evek.reset.${slot}`, "1"); } catch {}
    location.reload();
    return;
  }
  $("more").open = false;
  beginReset();
  updateGuide();
});
/** A reset gets its new serial, and with it a new unique default name, as
 * soon as it is chosen, so step 3 shows the name the new node will have.
 * "Keep this node instead" puts both back. The disk is wiped at start. */
let resetUndo = null;
function beginReset() {
  resetUndo = { serial, name: localStorage.getItem(NAME_KEY(slot)) };
  serial = newSerial();
  localStorage.setItem(SERIAL_KEY, serial);
  localStorage.setItem(NAME_KEY(slot), `eveb-${serial.slice(5, 11)}`);
  $("fresh").checked = true;
  ctrlSel.disabled = false;
  showIdentity();
}
function undoReset() {
  if (resetUndo) {
    serial = resetUndo.serial;
    localStorage.setItem(SERIAL_KEY, serial);
    if (resetUndo.name) localStorage.setItem(NAME_KEY(slot), resetUndo.name);
    else localStorage.removeItem(NAME_KEY(slot));
    resetUndo = null;
  }
  $("fresh").checked = false;
  showIdentity();
  updateGuide();
}
function showIdentity() {
  $("serial").textContent = serial;
  $("zc-name").value = nodeName(slot);
  document.title = `${nodeName(slot)} · EVE in a browser`;
  setTimeout(() => refreshNodes(), 0); // the Node menu shows the name too
}
try {
  if (sessionStorage.getItem(`evek.reset.${slot}`)) {
    sessionStorage.removeItem(`evek.reset.${slot}`);
    beginReset();
  }
} catch {}
$("stop-node").addEventListener("click", () => { $("more").open = false; stopNode(); });
// remember non-secret zedcloud fields across visits (never the token);
// the dropdowns remember their chosen *names* to re-propose after Connect
{
  // the last-used cluster (older pages saved the device endpoint; normalize)
  const saved = uiHost(localStorage.getItem("evek.zc-cluster") ?? "");
  const known = (SITE.clusters ?? []).map((c) => c.host);
  if (saved && !known.includes(saved) && !customClusters().includes(saved)) addCluster(saved);
  // a node that is set up shows the ZEDEDA it was created on
  const slotCluster = localStorage.getItem(BOUND_KEY) === "zedcloud" ? (localStorage.getItem(CLUSTER_KEY) ?? "") : "";
  if (slotCluster && !known.includes(slotCluster) && !customClusters().includes(slotCluster)) addCluster(slotCluster);
  const initial = slotCluster || saved || (known.length === 1 ? known[0] : "");
  buildClusterSelect(initial);
  if (initial) $("zc-cluster").value = initial;
  // nothing to choose from yet: start with the address field
  if (!known.length && !customClusters().length) { $("zc-cluster-sel").value = "__add"; $("zc-cluster").style.display = ""; }
  $("zc-cluster-sel").addEventListener("change", (e) => {
    if (e.target.value === "__add") {
      $("zc-cluster").value = ""; $("zc-cluster").style.display = ""; $("zc-cluster").focus();
      zcConnected = false; zcSyncLinks(); updateGuide();
    } else {
      $("zc-cluster").style.display = "none";
      setCluster(e.target.value);
    }
  });
  $("zc-cluster").addEventListener("input", () => { zcSyncLinks(); updateGuide(); });
  $("zc-cluster").addEventListener("change", () => { if ($("zc-cluster").value.trim()) addCluster($("zc-cluster").value); });
  $("zc-cluster").addEventListener("keydown", (e) => { if (e.key === "Enter") $("zc-cluster").blur(); });
}
$("zc-token").addEventListener("input", updateGuide);
syncCtrl();
// the node name belongs to this node (slot), not to the browser
$("zc-name").value = nodeName(slot);
$("zc-name").addEventListener("change", () => {
  localStorage.setItem(NAME_KEY(slot), $("zc-name").value.trim());
  document.title = `${nodeName(slot)} · EVE in a browser`;
  refreshNodes();
});
localStorage.removeItem("evek.zc-api"); // the old management-API override field
zcSyncLinks();

// ---- About overlay, header links ----------------------------------------
const about = $("about");
$("about-open").addEventListener("click", () => about.showModal());
$("about-close").addEventListener("click", () => about.close());
about.addEventListener("click", (e) => { if (e.target === about) about.close(); }); // backdrop
// first visit: explain the page before anything else
try { if (!localStorage.getItem("evek.seen-about")) { about.showModal(); localStorage.setItem("evek.seen-about", "1"); } } catch {}
if (SITE.login) $("signout").style.display = "";
for (const f of ["zc-project", "zc-model", "zc-network"])
  $(f).addEventListener("change", () => {
    const o = $(f).selectedOptions[0];
    if (o && o.value !== NEW) localStorage.setItem(`evek.${f}-name`, o.dataset.name ?? o.textContent);
    updateGuide();
  });
$("zc-connect").addEventListener("click", () => zcConnect());
$("zc-token").addEventListener("keydown", (e) => { if (e.key === "Enter") zcConnect(); });
$("zc-project").addEventListener("change", () => { zcSyncProject(); zcSyncNetworks(); updateGuide(); });
$("zc-newproj").addEventListener("input", () => { zcSyncNetworks(); updateGuide(); });
$("zc-name").addEventListener("input", updateGuide);
$("relay").value = relayChoice();
$("relay").addEventListener("change", () => {
  try { localStorage.setItem("evek.relay", $("relay").value); } catch {}
  $("relay-note").textContent = nodeRunning ? "Takes effect when the node next starts." : "";
});
// ---- nodes on this browser ---------------------------------------------
// Each node is a slot: its own data disk (IndexedDB "kwdisk:<disk>-v1"),
// serial and controller binding. The URL always names the slot, so a node
// can be bookmarked; the Node menu lists every slot that has a disk.
{
  const u = new URL(location.href);
  if (u.searchParams.get("node") !== slot) { u.searchParams.set("node", slot); history.replaceState(null, "", u); }
  document.title = `${nodeName(slot)} · EVE in a browser`;
}
const diskOf = (s) => (s === "default" ? "evek-eve" : `evek-eve-${s}`);
async function listNodes() {
  const slots = new Set([slot]);
  try {
    for (const d of await indexedDB.databases()) {
      const m = /^kwdisk:evek-eve(?:-([A-Za-z0-9._-]+))?-v\d+$/.exec(d.name ?? "");
      if (m) slots.add(m[1] ?? "default");
    }
  } catch {}
  let held = new Set();
  try { held = new Set(((await navigator.locks?.query())?.held ?? []).map((l) => l.name)); } catch {}
  return [...slots].sort((a, b) => nodeName(a).localeCompare(nodeName(b)))
    .map((s) => ({ slot: s, name: nodeName(s), busy: s !== slot && held.has("kwdisk:" + diskOf(s)) }));
}
let knownSlots = [];
async function refreshNodes() {
  const nodes = await listNodes();
  knownSlots = nodes.map((n) => n.slot);
  const sel = $("nodesel");
  sel.replaceChildren(...nodes.map((n) => {
    const o = document.createElement("option");
    o.value = n.slot;
    o.textContent = n.name + (n.name !== n.slot && n.slot !== "default" ? `  (${n.slot})` : "") + (n.busy ? "  · running in another tab" : "");
    return o;
  }), Object.assign(document.createElement("option"), { value: "__new", textContent: "+ New node…" }));
  sel.value = slot;
}
/** Open another node: in place, unless this tab's node is running (then a
 * new tab, so switching never powers a node off). */
function openNode(s) {
  const url = `?node=${encodeURIComponent(s)}`;
  if (nodeRunning) window.open(url, "_blank");
  else location.href = url;
}
const newDlg = $("newnode-dlg");
function newNodeDialog() {
  // unique by default, so colleagues creating nodes in one project don't collide
  let name;
  do name = `eveb-${hex6()}`; while (knownSlots.includes(name));
  $("newnode-name").value = name;
  $("newnode-err").textContent = nodeRunning ? "This node keeps running; the new one opens in a new tab." : "";
  newDlg.showModal();
  $("newnode-name").select();
}
$("nodesel").addEventListener("change", (e) => {
  const v = e.target.value;
  e.target.value = slot; // the menu shows this tab's node until we navigate
  if (v === "__new") newNodeDialog();
  else if (v !== slot) openNode(v);
});
$("newnode-cancel").addEventListener("click", () => newDlg.close());
$("newnode-form").addEventListener("submit", (e) => {
  const name = $("newnode-name").value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(name)) {
    e.preventDefault();
    $("newnode-err").textContent = "Use letters, digits, '.', '_' or '-' (up to 32, starting with a letter or digit).";
    return;
  }
  if (knownSlots.includes(name) || name === "default") {
    e.preventDefault();
    $("newnode-err").textContent = "A node with that name already exists in this browser. Pick it from the Node menu.";
    return;
  }
  localStorage.setItem(NAME_KEY(name), name); // the slot's name is the node name too
  openNode(name);
});
refreshNodes();
addEventListener("focus", refreshNodes); // pick up nodes made or started in other tabs
log(`ready (node "${nodeName(slot)}", controller "${PROFILES[profileId].label}")`);

// the same node open in two windows: the second one shows "In use"
checkBusyElsewhere();
setInterval(checkBusyElsewhere, 4000);
addEventListener("focus", checkBusyElsewhere);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkBusyElsewhere(); });

// ---- site updates ----------------------------------------------------------
// The deploy writes /version.json ({version, mode}). The page notes the
// version it loaded with and checks again every minute (and when the tab
// becomes visible). On a new version it shows a slim bar at the top:
// "Reload and restart node" reloads the page and starts the node again
// (same identity, no token needed). mode "force" does that by itself after
// a countdown, but never in the middle of a start. Locally there is no
// version.json, so nothing shows.
{
  const AUTO_KEY = `evek.autostart.${slot}`;
  const bar = $("update-bar"), text = $("update-text"), go = $("update-go");
  let loaded = null, latest = null, dismissed = null, timer = null;
  const isBound = () => Boolean(localStorage.getItem(BOUND_KEY)) && !$("fresh").checked;
  const midStart = () => nodeRunning && !bootFailed && !$("st-app").classList.contains("ok");
  function reloadIntoNew() {
    if (nodeRunning && isBound()) { try { sessionStorage.setItem(AUTO_KEY, "1"); } catch {} }
    location.reload();
  }
  function show(v) {
    latest = v.version;
    const restart = nodeRunning && isBound();
    go.textContent = restart ? "Reload and restart node" : "Reload";
    text.textContent = restart
      ? "EVE in a browser was updated. Reload to use the new version; your node restarts with the same identity."
      : "EVE in a browser was updated. Reload to use the new version.";
    bar.hidden = false;
    clearInterval(timer); timer = null;
    if (v.mode === "force") {
      let left = 15;
      timer = setInterval(() => {
        if (midStart()) { text.textContent = "EVE in a browser was updated. The page restarts once your node has finished starting."; return; }
        left -= 1;
        text.textContent = `EVE in a browser was updated. ${restart ? "Restarting your node" : "Reloading"} in ${left} s (dismiss to cancel).`;
        if (left <= 0) { clearInterval(timer); reloadIntoNew(); }
      }, 1000);
    }
  }
  async function check() {
    let v;
    try { const r = await fetch("/version.json", { cache: "no-store" }); if (!r.ok) return; v = await r.json(); } catch { return; }
    if (!v?.version) return;
    if (loaded === null) { loaded = v.version; return; }
    if (v.version !== loaded && v.version !== dismissed && v.version !== latest) show(v);
  }
  go.addEventListener("click", reloadIntoNew);
  $("update-dismiss").addEventListener("click", () => {
    bar.hidden = true; dismissed = latest; clearInterval(timer); timer = null;
  });
  check();
  setInterval(check, 60_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
  // back from an update reload: start the node again
  try {
    if (sessionStorage.getItem(AUTO_KEY)) {
      sessionStorage.removeItem(AUTO_KEY);
      if (isBound()) { log("site updated: starting the node again", "okline"); setTimeout(() => $("boot").click(), 300); }
    }
  } catch {}
}
