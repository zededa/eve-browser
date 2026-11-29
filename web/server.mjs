// EVE in a browser — page server: static files (with Range, for the erofs HTTP
// disks), cross-origin isolation headers (SharedArrayBuffer for SMP), a
// Wisp v1 relay at /wisp/ (the guest's network), and a tiny Adam API
// (list devices, push the nginx app config) shelling into the evek-adam
// container. Run: node server.mjs [port]  (default 8090)
import http from "node:http";
import https from "node:https";
import net from "node:net";
import dgram from "node:dgram";
import { createReadStream, statSync, readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.EVEK_PORT ?? process.argv[2] ?? 8090);
const ROOT = new URL(".", import.meta.url).pathname;
const PROJECT = path.resolve(ROOT, "..");

// ---- Hosted mode -------------------------------------------------------
// EVEK_HOSTED=1 turns on the hardening a public deployment needs:
//  - WebSocket upgrades and state-changing APIs only from our own Origin
//  - the relay only dials an allowlist (controllers, registries, distro
//    mirrors, NTP) instead of being an open proxy
//  - per-connection stream budgets
//  - the local-Adam docker backend is disabled
// EVEK_BIND / EVEK_PORT choose the listener; EVEK_TLS_CERT/EVEK_TLS_KEY
// serve HTTPS (required off-localhost: JSPI + SharedArrayBuffer need a
// secure, cross-origin-isolated context, and wss follows automatically).
const HOSTED = process.env.EVEK_HOSTED === "1";
const BIND = process.env.EVEK_BIND ?? "127.0.0.1";
// extra "host[:port]" entries, comma-separated; a leading dot matches
// subdomains ("*.example.com")
const EXTRA_ALLOW = (process.env.EVEK_ALLOW ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const ALLOW = [
  ".zededa.net",                      // zedcloud device + management APIs
  "dl-cdn.alpinelinux.org",           // apk (containerd, runc, iptables, socat)
  "docker.io", ".docker.io", ".docker.com",   // registry + auth + CDN
  "production.cloudflare.docker.com",
  ".ntp.org", "time.cloudflare.com",  // guest clock
  ...EXTRA_ALLOW,
];
function destAllowed(host, port) {
  if (!HOSTED) return true;
  // the guest fetching from this server itself (10.0.2.2 -> 127.0.0.1)
  if (host === "127.0.0.1" && port === PORT) return true;
  const h = String(host).toLowerCase();
  return ALLOW.some((a) => {
    const [ah, ap] = a.startsWith(".") ? [a, undefined] : a.split(":");
    if (ap !== undefined && Number(ap) !== port) return false;
    return ah.startsWith(".") ? h.endsWith(ah) || h === ah.slice(1) : h === ah;
  });
}
// Controller profiles this site offers (the page shows only these). Adam
// needs the local docker backend, so a hosted site defaults to zedcloud.
const PROFILE_DIRS = { adam: "eve-config", orch: "eve-config-orch", zedcloud: "eve-config-zedcloud" };
const SITE_PROFILES = (process.env.EVEK_PROFILES ?? (HOSTED ? "zedcloud" : "adam,orch,zedcloud"))
  .split(",").map((s) => s.trim()).filter((p) => PROFILE_DIRS[p]);
// Inbound portmaps listen on the relay host, which a remote visitor cannot
// reach; a hosted site offers them only when the operator opts in.
const INBOUND = !HOSTED || process.env.EVEK_INBOUND_BIND !== undefined;
// ZEDEDA clusters the page proposes in its drop-down: EVEK_CLUSTERS is a
// comma-separated list of "host" or "Label=host" (the ZEDEDA web UI host,
// e.g. zedcontrol.<cluster>.zededa.net). Visitors can add their own too.
const SITE_CLUSTERS = (process.env.EVEK_CLUSTERS ?? "").split(",").map((s) => s.trim()).filter(Boolean)
  .map((s) => { const i = s.indexOf("="); const host = (i < 0 ? s : s.slice(i + 1)).trim().toLowerCase();
    return { label: (i < 0 ? host : s.slice(0, i)).trim(), host }; })
  .filter((c) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(c.host) && c.label.length <= 60);
// In hosted mode /share serves only what a node fetches; the rest of share/
// (other controllers' seeds, lab binaries) stays private.
function sharePublic(rel) {
  if (!HOSTED) return true;
  return rel === "pillar.erofs" || rel === "debug.erofs" || rel === "services.erofs" || /^(newlog|edgeview)\/[A-Za-z0-9._-]+$/.test(rel)
    || SITE_PROFILES.some((p) => new RegExp(`^${PROFILE_DIRS[p]}/[A-Za-z0-9._-]+$`).test(rel));
}

// ---- Site password (optional) -----------------------------------------
// EVEK_PASSWORD_HASH="scrypt$<salt b64>$<hash b64>" (web/hash-password.mjs
// makes one) gates the whole site behind a login form and an HttpOnly
// session cookie. A cookie rather than HTTP Basic auth: it rides the relay
// WebSockets and Range fetches, and it keeps the Authorization header free
// (zedcloud tokens travel in their own header and must never mix with it).
const PASSWORD_HASH = process.env.EVEK_PASSWORD_HASH ?? "";
const SESSION_KEY = process.env.EVEK_SESSION_SECRET ? Buffer.from(process.env.EVEK_SESSION_SECRET) : randomBytes(32);
const SESSION_DAYS = 7;
// behind a reverse proxy, client addresses come from X-Forwarded-For
const TRUST_PROXY = process.env.EVEK_TRUST_PROXY === "1";
function passwordOk(pw) {
  const [kind, salt, hash] = PASSWORD_HASH.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = scryptSync(String(pw), Buffer.from(salt, "base64"), want.length);
  return timingSafeEqual(want, got);
}
const sign = (exp) => createHmac("sha256", SESSION_KEY).update(String(exp)).digest("base64url");
function sessionOk(req) {
  if (!PASSWORD_HASH) return true;
  const m = /(?:^|;\s*)evek_session=(\d+)\.([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? "");
  if (!m || Number(m[1]) < Date.now()) return false;
  const want = Buffer.from(sign(m[1])), got = Buffer.from(m[2]);
  return want.length === got.length && timingSafeEqual(want, got);
}
function clientAddr(req) {
  const xff = TRUST_PROXY ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() : "";
  return xff || req.socket.remoteAddress || "?";
}
// the guest fetches EVE service binaries from us over the relay, which
// dials 127.0.0.1 inside this host/container: no cookie, /share/ only
const guestFetch = (req, url) => url.pathname.startsWith("/share/") && /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.socket.remoteAddress ?? "");
const failures = new Map(); // client -> {n, until}
const LOGIN_HTML = (msg, next) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in · EVE in a browser</title>
<link rel="icon" href="/eve-tile.svg" type="image/svg+xml"><link rel="icon" href="/icon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f14;color:#d8dee9;font:15px system-ui,sans-serif}
form{background:#121821;border:1px solid #232c38;border-radius:10px;padding:28px;width:min(320px,calc(100vw - 32px));box-sizing:border-box}
h1{font-size:18px;margin:0 0 6px}p{margin:0 0 18px;color:#8b95a5;font-size:13px}
input{width:100%;box-sizing:border-box;padding:10px;border-radius:6px;border:1px solid #2c3746;background:#0b0f14;color:inherit;font:inherit}
button{margin-top:12px;width:100%;padding:10px;border:0;border-radius:6px;background:#3b82f6;color:#fff;font:inherit;cursor:pointer}
.err{color:#f87171}</style></head><body><form method="post" action="/login">
<h1>EVE in a browser</h1><p class="${msg ? "err" : ""}">${msg || "This preview is invite-only. Enter the site password."}</p>
<input type="hidden" name="next" value="${next.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`)}">
<input type="password" name="password" autocomplete="current-password" autofocus required aria-label="Password">
<button type="submit">Sign in</button></form></body></html>`;
async function login(req, res) {
  const who = clientAddr(req), f = failures.get(who);
  if (f && f.n >= 5 && f.until > Date.now()) { res.writeHead(429, { "Content-Type": "text/html; charset=utf-8" }); res.end(LOGIN_HTML("Too many attempts — try again in 15 minutes.", "/")); return; }
  let body = "";
  for await (const c of req) { body += c; if (body.length > 4096) { res.writeHead(413); res.end(); return; } }
  const form = new URLSearchParams(body);
  const next = /^\/(?!\/)[^\s]*$/.test(form.get("next") ?? "") ? form.get("next") : "/";
  if (!passwordOk(form.get("password") ?? "")) {
    const n = (f && f.until > Date.now() ? f.n : 0) + 1;
    failures.set(who, { n, until: Date.now() + 15 * 60_000 });
    console.log(`login: failed attempt from ${who} (${n})`);
    await new Promise((r) => setTimeout(r, 800));
    res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" }); res.end(LOGIN_HTML("Wrong password.", next)); return;
  }
  failures.delete(who);
  const exp = Date.now() + SESSION_DAYS * 86_400_000;
  res.writeHead(303, {
    "Set-Cookie": `evek_session=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${HOSTED ? "; Secure" : ""}`,
    Location: next,
  });
  res.end();
}

/** In hosted mode, cross-site callers may not use our WebSockets or APIs. */
function originOk(req) {
  if (!HOSTED) return true;
  const o = req.headers.origin;
  if (!o) return true; // non-browser tools; the browser risk is cross-site pages, which always send Origin
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

// ---- zedcloud management proxy ----------------------------------------
// The page cannot call zedcloud's REST API directly (CORS), so
// /zapi/v1/<rest> forwards to https://<x-evek-zedcloud-api>/api/v1/<rest>
// with the x-evek-zedcloud-token header sent on as "Authorization: Bearer".
// The request's own Authorization header is never forwarded (a proxy or
// site login in front of us may use it). The token is
// never stored or logged; the target host must look like a zedcloud
// management endpoint (*.zededa.net, or EVEK_ZEDCLOUD_HOSTS for labs and
// mocks, where "host:port" entries may use plain http on loopback).
const ZC_HOSTS = (process.env.EVEK_ZEDCLOUD_HOSTS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
function zedcloudBase(req) {
  const raw = req.headers["x-evek-zedcloud-api"];
  if (!raw || Array.isArray(raw)) return null;
  let u;
  try { u = new URL(/^https?:\/\//.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  const loop = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  const listed = ZC_HOSTS.includes(u.host) || ZC_HOSTS.includes(u.hostname);
  if (!(u.hostname.endsWith(".zededa.net") || listed)) return null;
  if (u.protocol !== "https:" && !(loop && listed)) return null;
  return u.origin;
}
async function zapi(req, res, url) {
  if (!originOk(req)) { res.writeHead(403); res.end("origin"); return; }
  const base = zedcloudBase(req);
  if (!base) { res.writeHead(400); res.end("bad or disallowed x-evek-zedcloud-api"); return; }
  if (!/^\/zapi\/v\d+\//.test(url.pathname)) { res.writeHead(404); res.end(); return; }
  const target = base + "/api" + url.pathname.slice(5) + url.search;
  const token = req.headers["x-evek-zedcloud-token"];
  if (Array.isArray(token) || (token && !/^[\x21-\x7e]{1,8192}$/.test(token))) { res.writeHead(400); res.end("bad x-evek-zedcloud-token"); return; }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try {
    const r = await fetch(target, {
      method: req.method,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: chunks.length && req.method !== "GET" && req.method !== "HEAD" ? Buffer.concat(chunks) : undefined,
    });
    const body = Buffer.from(await r.arrayBuffer());
    res.writeHead(r.status, { "Content-Type": r.headers.get("content-type") ?? "application/json" });
    res.end(body);
  } catch (e) {
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: `zedcloud proxy: ${e?.message ?? e}` }));
  }
}

const MOUNTS = [
  ["/sdk/", path.join(ROOT, "node_modules/unkernel/dist")],
  ["/xterm/css/", path.join(ROOT, "node_modules/@xterm/xterm/css")],
  ["/xterm/lib/", path.join(ROOT, "node_modules/@xterm/xterm/lib")],
  ["/xterm/fit/", path.join(ROOT, "node_modules/@xterm/addon-fit/lib")],
  ["/assets/", path.join(PROJECT, "web-ready")],
  ["/share/", path.join(PROJECT, "share")],
  // the page itself (index.html, main.js, icons, version.json): from
  // EVEK_PAGE_DIR when set, so a deploy can update it on disk without
  // restarting this process (and with it the relay)
  ["/", process.env.EVEK_PAGE_DIR ? path.resolve(process.env.EVEK_PAGE_DIR) : ROOT],
];

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm",
  ".map": "application/json", ".gz": "application/gzip", ".pem": "text/plain",
  ".erofs": "application/octet-stream", ".txt": "text/plain", ".svg": "image/svg+xml",
  ".png": "image/png", ".ico": "image/x-icon",
};

function resolveFile(urlPath) {
  for (const [prefix, dir] of MOUNTS) {
    if (!urlPath.startsWith(prefix)) continue;
    let rel = urlPath.slice(prefix.length);
    if (prefix === "/" && (rel === "" || rel === "index.html")) rel = "index.html";
    if (prefix === "/" && rel.includes("/")) continue; // page files are flat
    const file = path.normalize(path.join(dir, rel));
    if (!file.startsWith(dir)) return null;
    try { if (statSync(file).isFile()) return file; } catch {}
    if (prefix !== "/") return null;
  }
  return null;
}

function adam(args, stdin, cb) {
  const p = execFile("docker", ["exec", "-i", "evek-adam", "adam", "admin", "--server", "https://localhost:8080", ...args],
    { maxBuffer: 4 << 20 }, cb);
  if (stdin != null) { p.stdin.write(stdin); p.stdin.end(); }
}

const handler = (req, res) => {
  const url = new URL(req.url, "http://x");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cache-Control", "no-cache");

  if (PASSWORD_HASH) {
    if (url.pathname === "/login" && req.method === "POST") { login(req, res); return; }
    if (url.pathname === "/logout") {
      res.writeHead(303, { "Set-Cookie": "evek_session=; Path=/; Max-Age=0", Location: "/" }); res.end(); return;
    }
    // tab icons are public: browsers fetch them apart from the page (and
    // the sign-in page shows them too)
    const icon = /^\/(favicon\.ico|icon-32\.png|apple-touch-icon\.png|eve-(icon|tile)\.svg)$/.test(url.pathname);
    if (!icon && !sessionOk(req) && !guestFetch(req, url)) {
      // pages get the form (it posts back to the same URL); everything else 401
      const page = url.pathname === "/" || url.pathname.endsWith(".html");
      res.writeHead(401, { "Content-Type": page ? "text/html; charset=utf-8" : "text/plain" });
      res.end(page ? LOGIN_HTML("", url.pathname + url.search) : "sign in first");
      return;
    }
  }
  // what this site offers, read by the page before main.js runs
  if (url.pathname === "/site.js") {
    const svcProto = process.env.EVEK_TLS_CERT ? "https" : "http";
    res.writeHead(200, { "Content-Type": "text/javascript" });
    res.end(`window.EVEK_SITE = ${JSON.stringify({
      hosted: HOSTED, profiles: SITE_PROFILES, inbound: INBOUND, login: !!PASSWORD_HASH,
      clusters: SITE_CLUSTERS,
      // the guest reaches this server at 10.0.2.2 (relay host loopback) on
      // its real port, whatever proxy the visitor came through
      svcBase: `${svcProto}://10.0.2.2:${PORT}`,
    })};\n`);
    return;
  }
  if (url.pathname.startsWith("/share/") && !sharePublic(url.pathname.slice(7))) {
    res.writeHead(404); res.end("not found"); return;
  }
  if (url.pathname.startsWith("/zapi/")) { zapi(req, res, url); return; }
  if (url.pathname.startsWith("/api/") && HOSTED) {
    // the Adam docker backend is a local-lab convenience only
    res.writeHead(404); res.end("local APIs are disabled in hosted mode"); return;
  }
  if (url.pathname === "/api/devices") {
    adam(["device", "list"], null, (err, out) => {
      res.writeHead(err ? 500 : 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(err ? { error: String(err) } : { devices: out.trim().split("\n").filter(Boolean) }));
    });
    return;
  }
  if (url.pathname === "/api/push" && req.method === "POST") {
    const uuid = url.searchParams.get("uuid");
    if (!/^[0-9a-f-]{36}$/.test(uuid ?? "")) { res.writeHead(400); res.end("bad uuid"); return; }
    let config;
    try { config = readFileSync(path.join(PROJECT, "adam/nginx-app.json"), "utf8"); }
    catch (e) { res.writeHead(500); res.end(String(e)); return; }
    adam(["device", "config", "set", "--uuid", uuid, "--config-path", "-"], config, (err, out, serr) => {
      res.writeHead(err ? 500 : 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(err ? { error: String(serr || err) } : { ok: true }));
    });
    return;
  }

  const file = resolveFile(url.pathname);
  if (!file) { res.writeHead(404); res.end("not found"); return; }
  const st = statSync(file), size = st.size;
  const type = MIME[path.extname(file)] ?? "application/octet-stream";
  res.setHeader("Content-Type", type);
  res.setHeader("Accept-Ranges", "bytes");
  // validators, so revisits revalidate the big images instead of refetching
  const etag = `"${size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  res.setHeader("ETag", etag);
  res.setHeader("Last-Modified", st.mtime.toUTCString());
  if (req.headers["if-none-match"] === etag) { res.writeHead(304); res.end(); return; }
  if (req.headers["if-range"] && req.headers["if-range"] !== etag) delete req.headers.range;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start < 0 || start > end || start >= size) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` }); res.end(); return;
    }
    res.writeHead(206, { "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
    createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { "Content-Length": size });
    createReadStream(file).pipe(res);
  }
};

const server = process.env.EVEK_TLS_CERT
  ? https.createServer({ cert: readFileSync(process.env.EVEK_TLS_CERT), key: readFileSync(process.env.EVEK_TLS_KEY) }, handler)
  : http.createServer(handler);

// ---- Wisp v1 relay (TCP + UDP) ----------------------------------------
// Packets: [type u8][stream id u32 LE][payload].
//   0x01 CONNECT (type u8: 1 tcp, 2 udp; port u16 LE; hostname utf8)
//   0x02 DATA  0x03 CONTINUE (buffer u32 LE)  0x04 CLOSE (reason u8)
const CREDIT = 256, REPLENISH = 64, MAX_STREAMS = 512;

function packet(type, id, payload) {
  const b = Buffer.alloc(5 + (payload?.length ?? 0));
  b[0] = type; b.writeUInt32LE(id, 1);
  if (payload) payload.copy ? payload.copy(b, 5) : b.set(payload, 5);
  return b;
}

const wss = new WebSocketServer({ noServer: true });
wss.on("connection", (ws) => {
  const streams = new Map(); // id -> {tcp?, udp?, recv}
  ws.send(packet(0x03, 0, (() => { const b = Buffer.alloc(4); b.writeUInt32LE(CREDIT); return b; })()));
  const closeStream = (id, reason) => {
    const st = streams.get(id);
    if (!st) return;
    streams.delete(id);
    st.tcp?.destroy(); st.udp?.close();
    if (ws.readyState === ws.OPEN) ws.send(packet(0x04, id, Buffer.of(reason)));
  };
  ws.on("message", (m) => {
    const buf = Buffer.isBuffer(m) ? m : Buffer.from(m);
    if (buf.length < 5) return;
    const id = buf.readUInt32LE(1), payload = buf.subarray(5);
    if (buf[0] === 0x01) { // CONNECT
      const kind = payload[0], port = payload.readUInt16LE(1), host = payload.subarray(3).toString();
      if (streams.size >= MAX_STREAMS) { ws.send(packet(0x04, id, Buffer.of(0x49))); return; } // throttled
      if (!destAllowed(host, port)) {
        console.log(`relay: blocked ${host}:${port} (hosted allowlist)`);
        ws.send(packet(0x04, id, Buffer.of(0x48))); // blocked by the proxy
        return;
      }
      if (kind === 0x01) {
        const sock = net.connect({ host, port });
        const st = { tcp: sock, recv: 0 };
        streams.set(id, st);
        sock.on("data", (d) => {
          if (ws.readyState !== ws.OPEN) return sock.destroy();
          ws.send(packet(0x02, id, d));
          if (ws.bufferedAmount > 4 << 20) { sock.pause(); setTimeout(function chk() {
            if (ws.bufferedAmount < 1 << 20) sock.resume(); else setTimeout(chk, 50); }, 50); }
        });
        sock.on("close", () => closeStream(id, 0x02));
        sock.on("error", (e) => closeStream(id, e.code === "ECONNREFUSED" ? 0x44 : 0x03));
      } else if (kind === 0x02) {
        const sock = dgram.createSocket("udp4");
        streams.set(id, { udp: sock, host, port, recv: 0 });
        sock.on("message", (d) => { if (ws.readyState === ws.OPEN) ws.send(packet(0x02, id, d)); });
        sock.on("error", () => closeStream(id, 0x03));
      } else closeStream(id, 0x41);
    } else if (buf[0] === 0x02) { // DATA
      const st = streams.get(id);
      if (!st) return;
      if (st.tcp) {
        st.tcp.write(payload);
        if (++st.recv >= REPLENISH) {
          st.recv = 0;
          const b = Buffer.alloc(4); b.writeUInt32LE(CREDIT);
          ws.send(packet(0x03, id, b));
        }
      } else st.udp.send(payload, st.port, st.host);
    } else if (buf[0] === 0x04) {
      const st = streams.get(id);
      if (st) { streams.delete(id); st.tcp?.destroy(); st.udp?.close(); }
    }
  });
  ws.on("close", () => { for (const st of streams.values()) { st.tcp?.destroy(); st.udp?.close(); } streams.clear(); });
});

// ---- Inbound port mappings (EVE PORTMAP, relay side) -------------------
// A page registers {t:"listen", port} on /inbound; the relay then accepts
// TCP on 127.0.0.1:port and splices each connection over the control
// WebSocket: JSON {t:"open"|"close", id} + binary frames [id u32 LE][data].
// The page delivers them into the guest (vm.connect to its forwarder).
const inbound = new WebSocketServer({ noServer: true });
inbound.on("connection", (ws) => {
  const listeners = new Map(); // port -> net.Server
  const conns = new Map();     // id -> net.Socket
  let nextId = 1;
  ws.on("message", (m, isBinary) => {
    if (isBinary) {
      const buf = Buffer.isBuffer(m) ? m : Buffer.from(m);
      conns.get(buf.readUInt32LE(0))?.write(buf.subarray(4));
      return;
    }
    let msg;
    try { msg = JSON.parse(m.toString()); } catch { return; }
    if (msg.t === "listen" && Number.isInteger(msg.port) && msg.port > 0 && msg.port < 65536) {
      if (listeners.has(msg.port)) { ws.send(JSON.stringify({ t: "listening", port: msg.port })); return; }
      const srv = net.createServer((sock) => {
        const id = nextId++;
        conns.set(id, sock);
        ws.send(JSON.stringify({ t: "open", id, port: msg.port }));
        sock.on("data", (d) => {
          const f = Buffer.alloc(4 + d.length);
          f.writeUInt32LE(id); d.copy(f, 4);
          ws.send(f);
          if (ws.bufferedAmount > 4 << 20) { sock.pause(); setTimeout(function chk() {
            if (ws.bufferedAmount < 1 << 20) sock.resume(); else setTimeout(chk, 50); }, 50); }
        });
        const bye = () => { if (conns.delete(id)) ws.send(JSON.stringify({ t: "close", id })); };
        sock.on("close", bye); sock.on("error", bye);
      });
      srv.on("error", (e) => ws.send(JSON.stringify({ t: "error", port: msg.port, error: String(e.message ?? e) })));
      // hosted operators opt in to exposing portmaps beyond the relay
      // host's loopback with EVEK_INBOUND_BIND=0.0.0.0
      srv.listen(msg.port, process.env.EVEK_INBOUND_BIND ?? "127.0.0.1", () => {
        listeners.set(msg.port, srv);
        ws.send(JSON.stringify({ t: "listening", port: msg.port }));
        console.log(`portmap: 127.0.0.1:${msg.port} -> page`);
      });
    } else if (msg.t === "unlisten" && listeners.has(msg.port)) {
      // stop accepting; connections already spliced finish on their own
      listeners.get(msg.port).close();
      listeners.delete(msg.port);
      console.log(`portmap: 127.0.0.1:${msg.port} closed`);
    } else if (msg.t === "close" && conns.has(msg.id)) {
      conns.get(msg.id).destroy();
      conns.delete(msg.id);
    }
  });
  ws.on("close", () => {
    for (const s of conns.values()) s.destroy();
    for (const l of listeners.values()) l.close();
    conns.clear(); listeners.clear();
  });
});

server.on("upgrade", (req, socket, head) => {
  if (!originOk(req)) { socket.destroy(); return; }
  if (!sessionOk(req)) { socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return; }
  const p = new URL(req.url, "http://x").pathname.replace(/\/$/, "");
  if (p === "/wisp") wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  else if (p === "/inbound" && INBOUND) inbound.handleUpgrade(req, socket, head, (ws) => inbound.emit("connection", ws, req));
  else socket.destroy();
});

server.listen(PORT, BIND, () => {
  const s = process.env.EVEK_TLS_CERT ? "https" : "http";
  console.log(`EVE in a browser:  ${s}://${BIND === "0.0.0.0" ? "<host>" : BIND}:${PORT}/  (hosted mode: ${HOSTED ? "ON" : "off"})`);
  console.log(`wisp relay:  ${s === "https" ? "wss" : "ws"}://…:${PORT}/wisp/`);
  console.log(`profiles: ${SITE_PROFILES.join(", ")}; site login: ${PASSWORD_HASH ? "on" : "off"}; inbound portmaps: ${INBOUND ? "on" : "off"}`);
  if (HOSTED && !PASSWORD_HASH) console.log("note: hosted without EVEK_PASSWORD_HASH — the site is public");
});
