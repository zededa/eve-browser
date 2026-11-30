// Smoke test for a deployed copy of the site (hosted mode): sign-in,
// headers, what the page and a node download, the disk images' format,
// the relay and the ZEDEDA API proxy. Run it against staging after every
// deploy, before the same build goes to the main site:
//
//   EVEK_SITE_PASSWORD_FILE=../deploy/.secrets/staging/password \
//     npm run -s smoke -- https://staging.example.com [--expect <git rev>]
//
// The password comes from EVEK_SITE_PASSWORD or EVEK_SITE_PASSWORD_FILE
// (never an argument, so it stays out of shell history and process lists).
// Exits non-zero when any check fails.
import { readFileSync } from "node:fs";
import WebSocket from "ws";

const args = process.argv.slice(2);
const site = (args.find((a) => /^https?:\/\//.test(a)) ?? "").replace(/\/$/, "");
const expect = args.includes("--expect") ? args[args.indexOf("--expect") + 1] : "";
if (!site) { console.error("usage: npm run -s smoke -- https://<site> [--expect <git rev>]"); process.exit(2); }
const pw = process.env.EVEK_SITE_PASSWORD ??
  (process.env.EVEK_SITE_PASSWORD_FILE ? readFileSync(process.env.EVEK_SITE_PASSWORD_FILE, "utf8").replace(/\r?\n$/, "") : "");
const wsBase = site.replace(/^http/, "ws");

let failed = 0, cookie = "";
async function check(name, fn) {
  try {
    const note = await fn();
    console.log(`ok    ${name}${note ? ` — ${note}` : ""}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name} — ${e?.message ?? e}`);
  }
}
function must(cond, msg) { if (!cond) throw new Error(msg); }
const get = (p, init = {}) => fetch(site + p, { redirect: "manual", ...init, headers: { cookie, ...(init.headers ?? {}) } });

await check("sign-in page and isolation headers", async () => {
  const r = await fetch(site + "/", { redirect: "manual" });
  must(r.status === 401 || r.status === 200, `status ${r.status}`);
  must(r.headers.get("cross-origin-opener-policy") === "same-origin", "no COOP same-origin");
  must(r.headers.get("cross-origin-embedder-policy") === "require-corp", "no COEP require-corp");
  return r.status === 401 ? "password required" : "site is public (no password)";
});

await check("sign in", async () => {
  must(pw, "set EVEK_SITE_PASSWORD or EVEK_SITE_PASSWORD_FILE");
  const r = await fetch(site + "/login", { method: "POST", redirect: "manual", body: new URLSearchParams({ password: pw, next: "/" }) });
  must(r.status === 303, `status ${r.status}`);
  const set = r.headers.get("set-cookie") ?? "";
  must(/HttpOnly/i.test(set) && /Secure/i.test(set) || site.startsWith("http:"), "session cookie not HttpOnly + Secure");
  cookie = set.split(";")[0];
});

await check("page", async () => {
  const r = await get("/");
  must(r.status === 200, `status ${r.status}`);
  must(/EVE in a browser/.test(await r.text()), "not the EVE in a browser page");
});

await check("site settings", async () => {
  const t = await (await get("/site.js")).text();
  const m = t.match(/=\s*(\{.*\})\s*;?\s*$/s);
  must(m, "site.js has no settings object");
  const s = JSON.parse(m[1]);
  must(s.hosted === true, "not hosted mode");
  must(Array.isArray(s.profiles) && s.profiles.includes("zedcloud"), "zedcloud profile not offered");
  return `profiles ${s.profiles.join(",")}; clusters ${(s.clusters ?? []).map((c) => c.host).join(", ") || "none"}`;
});

await check("version", async () => {
  const r = await get("/version.json");
  must(r.status === 200, `status ${r.status}`);
  const v = (await r.json()).version ?? "";
  if (expect) must(v.startsWith(expect), `serving ${v}, expected ${expect}`);
  return v;
});

for (const p of ["/sdk/web.mjs", "/assets/unkernel.wasm", "/assets/alpine.erofs", "/assets/kwdata.kwsparse.gz",
  "/share/eve-config-zedcloud/onboard.cert.pem", "/share/newlog/newlogd"]) {
  await check(`serves ${p}`, async () => {
    const r = await get(p, { method: "HEAD" });
    must(r.status === 200, `status ${r.status}`);
    const n = Number(r.headers.get("content-length"));
    return Number.isFinite(n) ? `${(n / 2 ** 20).toFixed(1)} MiB` : "";
  });
}

// erofs superblock at 1024: magic, feature_incompat at +80 (bit 0x2 =
// compression configs), available compression algorithms at +84 (bit 0
// lz4, bit 3 zstd). The browser kernel cannot read lz4: pillar must be zstd,
// the debug and services disks uncompressed.
const disks = { "pillar.erofs": "zstd", "debug.erofs": "none", "services.erofs": "none" };
for (const [name, want] of Object.entries(disks)) {
  await check(`disk ${name} (${want === "none" ? "uncompressed" : want}, ranged reads)`, async () => {
    const r = await get(`/share/${name}`, { headers: { Range: "bytes=1024-1111" } });
    must(r.status === 206, `Range request gave ${r.status}`);
    const b = Buffer.from(await r.arrayBuffer());
    must(b.readUInt32LE(0) === 0xe0f5e1e2, "not an erofs image");
    const cfgs = (b.readUInt32LE(80) & 2) !== 0, algs = b.readUInt16LE(84);
    if (want === "zstd") must(cfgs && algs === 8, cfgs ? `compression algorithms ${algs} (want zstd only)` : "not zstd-compressed (lz4 or none)");
    else must(!cfgs, "compressed");
    return r.headers.get("content-range")?.split("/")[1] + " bytes";
  });
}

await check("private files stay private", async () => {
  for (const p of ["/share/LAB-SEEDS.md", "/share/eve-config/onboard.key.pem", "/share/eve-config-zedcloud/../eve-config/onboard.key.pem"]) {
    const s = (await get(p, { method: "HEAD" })).status;
    must(s === 404, `${p} gave ${s}`);
  }
});

// Wisp: [type u8][stream u32 LE][payload]; CONNECT payload [kind u8][port u16 LE][host]
function wisp(headers) {
  const ws = new WebSocket(`${wsBase}/wisp/`, { headers });
  const msgs = [];
  ws.on("message", (m) => msgs.push(Buffer.from(m)));
  const until = (pred, ms) => new Promise((res) => {
    const t0 = Date.now();
    const tick = () => { const m = msgs.find(pred); if (m || Date.now() - t0 > ms) res(m); else setTimeout(tick, 50); };
    tick();
  });
  const connect = (id, host, port) => {
    const h = Buffer.from(host), b = Buffer.alloc(8 + h.length);
    b[0] = 0x01; b.writeUInt32LE(id, 1); b[5] = 0x01; b.writeUInt16LE(port, 6); h.copy(b, 8);
    ws.send(b);
  };
  return { ws, until, connect, opened: new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); ws.on("unexpected-response", (_q, r) => rej(new Error(`HTTP ${r.statusCode}`))); }) };
}

await check("relay: other sites' pages are refused", async () => {
  const c = wisp({ origin: "https://evil.example", cookie });
  const err = await c.opened.then(() => null, (e) => e);
  c.ws.terminate();
  must(err, "a foreign origin was accepted");
});

await check("relay: reaches ZEDEDA, blocks other destinations", async () => {
  const c = wisp({ origin: site, cookie });
  await c.opened;
  must(await c.until((b) => b[0] === 0x03 && b.readUInt32LE(1) === 0, 5000), "no initial flow credit");
  c.connect(1, "zedcontrol.zededa.net", 443);
  c.connect(2, "example.com", 80);
  const blocked = await c.until((b) => b[0] === 0x04 && b.readUInt32LE(1) === 2, 5000);
  const closed1 = await c.until((b) => b[0] === 0x04 && b.readUInt32LE(1) === 1, 1500);
  c.ws.close();
  must(!closed1, `the ZEDEDA stream was closed (reason 0x${closed1?.[5]?.toString(16)})`);
  must(blocked && blocked[5] === 0x48, blocked ? `example.com closed with 0x${blocked[5].toString(16)}, not blocked (0x48)` : "example.com was not refused");
});

await check("ZEDEDA API proxy", async () => {
  const bad = await get("/zapi/v1/users/self", { headers: { origin: site, "x-evek-zedcloud-api": "evil.example" } });
  must(bad.status === 400, `a non-ZEDEDA host gave ${bad.status}`);
  const r = await get("/zapi/v1/users/self", { headers: { origin: site, "x-evek-zedcloud-api": "zedcontrol.zededa.net" } });
  must(r.status === 401 || r.status === 403, `ZEDEDA without a token gave ${r.status}`);
  return `ZEDEDA answered ${r.status} without a token`;
});

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
