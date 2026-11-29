// The page server in hosted mode (server.mjs): sign-in gate, session
// cookie, cross-origin isolation headers, what /share/ gives out, and the
// relay's sign-in and same-origin checks.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, scryptSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const WEB = fileURLToPath(new URL("..", import.meta.url));
const PW = "test-password-not-a-secret";
const salt = randomBytes(16);
const HASH = `scrypt$${salt.toString("base64")}$${scryptSync(PW, salt, 32).toString("base64")}`;
const PORT = 19000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${PORT}`;
let proc, cookie = "";

before(async () => {
  proc = spawn(process.execPath, ["server.mjs"], {
    cwd: WEB,
    env: { ...process.env, EVEK_HOSTED: "1", EVEK_PORT: String(PORT), EVEK_BIND: "127.0.0.1", EVEK_PASSWORD_HASH: HASH },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((res) => proc.stdout.on("data", (d) => { if (String(d).includes("wisp relay")) res(); }));
});
after(() => proc.kill());

test("without a session, the page is the sign-in form", async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 401);
  assert.match(await r.text(), /Enter the site password/);
  assert.equal(r.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.equal(r.headers.get("cross-origin-embedder-policy"), "require-corp");
});

test("tab icons are public", async () => {
  assert.equal((await fetch(`${base}/favicon.ico`)).status, 200);
});

test("a wrong password is refused", async () => {
  const r = await fetch(`${base}/login`, { method: "POST", body: new URLSearchParams({ password: "nope", next: "/" }), redirect: "manual" });
  assert.equal(r.status, 401);
});

test("the right password sets an HttpOnly session cookie", async () => {
  const r = await fetch(`${base}/login`, { method: "POST", body: new URLSearchParams({ password: PW, next: "/" }), redirect: "manual" });
  assert.equal(r.status, 303);
  const set = r.headers.get("set-cookie");
  assert.match(set, /evek_session=\d+\.[A-Za-z0-9_-]+/);
  assert.match(set, /HttpOnly/);
  cookie = set.split(";")[0];
});

test("with the session, the page and site.js load", async () => {
  const page = await fetch(`${base}/`, { headers: { cookie } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /EVE in a browser/);
  const site = await (await fetch(`${base}/site.js`, { headers: { cookie } })).text();
  assert.match(site, /"hosted":true/);
  assert.match(site, /"profiles":\["zedcloud"\]/);
});

test("/share gives out only what a node needs", async () => {
  const get = (p) => fetch(`${base}/share/${p}`, { method: "HEAD", headers: { cookie } }).then((r) => r.status);
  assert.equal(await get("eve-config-zedcloud/onboard.cert.pem"), 200);
  assert.equal(await get("LAB-SEEDS.md"), 404);
  assert.equal(await get("eve-config/onboard.key.pem"), 404);
  assert.equal(await get("../web/server.mjs"), 404);
});

const upgrade = (headers) => new Promise((res) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/wisp/`, { headers });
  ws.on("open", () => { ws.close(); res("open"); });
  ws.on("unexpected-response", (_q, r) => res(r.statusCode));
  ws.on("error", () => res("refused"));
});

test("the relay needs a session", async () => {
  assert.equal(await upgrade({ origin: base }), 401);
});

test("the relay refuses other sites' pages", async () => {
  assert.equal(await upgrade({ origin: "https://evil.example", cookie }), "refused");
});

test("the relay accepts our own page with a session", async () => {
  assert.equal(await upgrade({ origin: base, cookie }), "open");
});
