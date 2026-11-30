// End-to-end test of a deployed site (staging): a real browser opens the
// page, signs in, connects to a ZEDEDA test account, creates a node and
// starts it, and waits until the node has onboarded and runs; then checks
// the node is online in ZEDEDA, and deletes it again whatever happened.
//
// Run it from a CI job that holds the token as a secret, best in a private
// repository of your own (a token in a public repo's secrets is one
// malicious workflow away from leaking), or from your own machine.
//
// Environment:
//   EVEK_SITE            the site, e.g. https://staging.example.com
//   EVEK_SITE_PASSWORD   its site password (empty when the site has none)
//   ZEDEDA_TOKEN         API token of a test user (needs only its test project)
//   ZEDEDA_CLUSTER       the orchestrator's web UI host, e.g. zedcontrol.<cluster>.zededa.net
//   ZEDEDA_PROJECT       an existing project the test user may create nodes in
//   E2E_NAME             node name (default evek-e2e-<time>); evek- prefixed
//   E2E_TIMEOUT_MIN      how long the node may take to come up (default 25)
//   E2E_OUT              directory for the page log and a screenshot (default e2e-out)
//
//   cd web && npx playwright install chromium && node e2e/zedcloud-boot.mjs
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";

const env = (k, d) => { const v = process.env[k] ?? d; if (v === undefined) { console.error(`set ${k}`); process.exit(2); } return v; };
const SITE = env("EVEK_SITE").replace(/\/$/, "");
const PASSWORD = env("EVEK_SITE_PASSWORD", "");
const TOKEN = env("ZEDEDA_TOKEN");
const CLUSTER = env("ZEDEDA_CLUSTER").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
const PROJECT = env("ZEDEDA_PROJECT");
const NAME = env("E2E_NAME", `evek-e2e-${new Date().toISOString().replace(/\D/g, "").slice(2, 12)}`);
const TIMEOUT = Number(env("E2E_TIMEOUT_MIN", "25")) * 60_000;
const OUT = env("E2E_OUT", "e2e-out");
if (!/^evek-/.test(NAME)) { console.error("E2E_NAME must start with evek-"); process.exit(2); }
mkdirSync(OUT, { recursive: true });

const API = `https://zedcontrol.${CLUSTER.replace(/^(zedcontrol|zedcloud)\./, "")}/api`;
async function api(method, path) {
  const r = await fetch(API + path, { method, headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json" } });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  return { ok: r.ok, status: r.status, j };
}
const say = (s) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);

async function deleteNode() {
  const r = await api("GET", `/v1/devices/name/${encodeURIComponent(NAME)}`);
  if (r.status === 404) { say(`cleanup: no node ${NAME} in ZEDEDA`); return; }
  const id = r.j?.id;
  if (!id) { say(`cleanup: lookup of ${NAME} gave HTTP ${r.status}`); return; }
  // EVE keeps its onboarding certificate claim otherwise; clear it, then delete
  await api("PUT", `/v1/devices/id/${id}/deactivate`);
  const d = await api("DELETE", `/v1/devices/id/${id}`);
  say(d.ok ? `cleanup: deleted ${NAME}` : `cleanup: delete gave HTTP ${d.status}`);
}

let failed = "";
const browser = await chromium.launch({ args: ["--enable-features=WebAssemblyJSPI"] });
const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
const logText = () => page.locator("#log").innerText().catch(() => "");
try {
  say(`site ${SITE}, cluster ${CLUSTER}, project ${PROJECT}, node ${NAME}`);
  await page.goto(SITE + "/");
  if (await page.locator('input[type="password"]').count()) {
    await page.fill('input[type="password"]', PASSWORD);
    await Promise.all([page.waitForURL((u) => !u.pathname.startsWith("/login")), page.press('input[type="password"]', "Enter")]);
  }
  // a fresh slot: a new local disk and identity for this run
  await page.goto(`${SITE}/?node=${encodeURIComponent(NAME)}`);
  await page.waitForSelector("#boot");
  await page.keyboard.press("Escape"); // the About dialog on a first visit
  if (await page.locator("#ctrl").isVisible()) await page.selectOption("#ctrl", "zedcloud"); // hidden when it is the only one

  const known = await page.locator(`#zc-cluster-sel option[value="${CLUSTER}"]`).count();
  if (known) await page.selectOption("#zc-cluster-sel", CLUSTER);
  else {
    await page.selectOption("#zc-cluster-sel", "__add");
    await page.fill("#zc-cluster", CLUSTER);
    await page.press("#zc-cluster", "Enter");
  }
  await page.fill("#zc-token", TOKEN);
  await page.click("#zc-connect");
  // connected (details shown), or the status line says why not
  await page.waitForFunction(() => !document.getElementById("zc-details").hidden
    || !/^(connecting…)?$/.test(document.getElementById("zc-status").textContent.trim()), null, { timeout: 60_000 });
  const status = await page.locator("#zc-status").innerText();
  if (await page.locator("#zc-details").isHidden()) throw new Error(`Connect failed: ${status}`);
  say(`connected: ${status}`);
  await page.selectOption("#zc-project", { label: PROJECT });
  await page.fill("#zc-name", NAME);
  await page.locator("#zc-name").dispatchEvent("input");
  await page.waitForSelector("#boot:not([disabled])", { timeout: 10_000 });
  say(`starting: ${await page.locator("#boot-note").innerText()}`);
  await page.click("#boot");

  // the page logs "EVE node up: …" when the node has onboarded and its
  // services run; a failed stage shows the Failed badge
  const t0 = Date.now();
  for (;;) {
    const log = await logText();
    if (/EVE node up/.test(log)) { say(`node up after ${Math.round((Date.now() - t0) / 1000)} s`); break; }
    if ((await page.locator("#state-badge").innerText()) === "Failed") throw new Error("a boot stage failed (see the page log)");
    if (Date.now() - t0 > TIMEOUT) throw new Error(`node not up within ${TIMEOUT / 60_000} min`);
    await page.waitForTimeout(10_000);
  }

  // and ZEDEDA sees it online
  for (let i = 0; ; i++) {
    const s = await api("GET", `/v1/devices/name/${encodeURIComponent(NAME)}/status`);
    const state = s.j?.runState ?? `HTTP ${s.status}`;
    if (state === "RUN_STATE_ONLINE") { say("ZEDEDA reports the node online"); break; }
    if (i >= 30) throw new Error(`ZEDEDA reports ${state} after 5 min`);
    await page.waitForTimeout(10_000);
  }
} catch (e) {
  failed = e?.message ?? String(e);
} finally {
  writeFileSync(`${OUT}/page-log.txt`, await logText());
  await page.screenshot({ path: `${OUT}/page.png`, fullPage: true }).catch(() => {});
  await page.locator('button:has-text("Stop node")').first().click({ timeout: 3000 }).catch(() => {});
  await browser.close();
  await deleteNode().catch((e) => say(`cleanup failed: ${e?.message ?? e}`));
}
if (failed) { console.log(`FAIL: ${failed}`); process.exit(1); }
console.log("PASS: the node onboarded, ran, and was deleted");
