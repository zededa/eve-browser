// The node's network relay (relay.mjs): Wisp TCP and UDP streams, flow
// credit, the destination check, and the local relay's origin check.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import dgram from "node:dgram";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { wispServer } from "../relay.mjs";

const WEB = fileURLToPath(new URL("..", import.meta.url));
const listen = (srv, port = 0) => new Promise((res) => srv.listen(port, "127.0.0.1", () => res(srv.address().port)));

// [type u8][stream id u32 LE][payload]
function pkt(type, id, payload = Buffer.alloc(0)) {
  const b = Buffer.alloc(5 + payload.length);
  b[0] = type; b.writeUInt32LE(id, 1); payload.copy(b, 5);
  return b;
}
function connectPkt(id, kind, host, port) {
  const h = Buffer.from(host), p = Buffer.alloc(3 + h.length);
  p[0] = kind; p.writeUInt16LE(port, 1); h.copy(p, 3);
  return pkt(0x01, id, p);
}
/** A Wisp client: resolves the next packet that matches. */
function client(url, opts) {
  const ws = new WebSocket(url, opts);
  const queue = [], waiters = [];
  ws.on("message", (m) => {
    const b = Buffer.from(m);
    const i = waiters.findIndex((w) => w.match(b));
    if (i >= 0) waiters.splice(i, 1)[0].res(b); else queue.push(b);
  });
  const next = (match = () => true, ms = 3000) => {
    const i = queue.findIndex(match);
    if (i >= 0) return Promise.resolve(queue.splice(i, 1)[0]);
    return new Promise((res, rej) => {
      const w = { match, res };
      waiters.push(w);
      setTimeout(() => { const k = waiters.indexOf(w); if (k >= 0) { waiters.splice(k, 1); rej(new Error("no packet")); } }, ms);
    });
  };
  return { ws, next, opened: new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); }) };
}

let relayPort, echoPort, udpPort, httpSrv, echoSrv, udpSrv;
before(async () => {
  // a TCP echo server and a UDP echo server as the "Internet"
  echoSrv = net.createServer((s) => s.pipe(s));
  echoPort = await listen(echoSrv);
  udpSrv = dgram.createSocket("udp4");
  udpSrv.on("message", (m, r) => udpSrv.send(m, r.port, r.address));
  await new Promise((res) => udpSrv.bind(0, "127.0.0.1", res));
  udpPort = udpSrv.address().port;
  // the relay, refusing one destination port to exercise destAllowed
  const wss = wispServer({ destAllowed: (host, port) => port !== 9 });
  httpSrv = http.createServer();
  httpSrv.on("upgrade", (req, sock, head) => wss.handleUpgrade(req, sock, head, (ws) => wss.emit("connection", ws, req)));
  relayPort = await listen(httpSrv);
});
after(() => { httpSrv.close(); echoSrv.close(); udpSrv.close(); });

test("the relay opens with flow credit on stream 0", async () => {
  const c = client(`ws://127.0.0.1:${relayPort}/wisp/`);
  const p = await c.next();
  assert.equal(p[0], 0x03);
  assert.equal(p.readUInt32LE(1), 0);
  assert.ok(p.readUInt32LE(5) > 0);
  c.ws.close();
});

test("a TCP stream carries data both ways", async () => {
  const c = client(`ws://127.0.0.1:${relayPort}/wisp/`);
  await c.next((b) => b[0] === 0x03);
  c.ws.send(connectPkt(1, 0x01, "127.0.0.1", echoPort));
  c.ws.send(pkt(0x02, 1, Buffer.from("hello node")));
  const d = await c.next((b) => b[0] === 0x02 && b.readUInt32LE(1) === 1);
  assert.equal(d.subarray(5).toString(), "hello node");
  c.ws.close();
});

test("the relay replenishes credit as the guest sends", async () => {
  const c = client(`ws://127.0.0.1:${relayPort}/wisp/`);
  await c.next((b) => b[0] === 0x03);
  c.ws.send(connectPkt(2, 0x01, "127.0.0.1", echoPort));
  for (let i = 0; i < 64; i++) c.ws.send(pkt(0x02, 2, Buffer.from("x")));
  const credit = await c.next((b) => b[0] === 0x03 && b.readUInt32LE(1) === 2);
  assert.ok(credit.readUInt32LE(5) > 0);
  c.ws.close();
});

test("a UDP stream carries datagrams both ways", async () => {
  const c = client(`ws://127.0.0.1:${relayPort}/wisp/`);
  await c.next((b) => b[0] === 0x03);
  c.ws.send(connectPkt(3, 0x02, "127.0.0.1", udpPort));
  c.ws.send(pkt(0x02, 3, Buffer.from("ntp?")));
  const d = await c.next((b) => b[0] === 0x02 && b.readUInt32LE(1) === 3);
  assert.equal(d.subarray(5).toString(), "ntp?");
  c.ws.close();
});

test("a refused destination closes the stream as blocked", async () => {
  const c = client(`ws://127.0.0.1:${relayPort}/wisp/`);
  await c.next((b) => b[0] === 0x03);
  c.ws.send(connectPkt(4, 0x01, "127.0.0.1", 9));
  const close = await c.next((b) => b[0] === 0x04 && b.readUInt32LE(1) === 4);
  assert.equal(close[5], 0x48);
  c.ws.close();
});

test("a closed upstream closes the stream", async () => {
  const c = client(`ws://127.0.0.1:${relayPort}/wisp/`);
  await c.next((b) => b[0] === 0x03);
  const dead = net.createServer(); const port = await listen(dead); dead.close();
  c.ws.send(connectPkt(5, 0x01, "127.0.0.1", port));
  const close = await c.next((b) => b[0] === 0x04 && b.readUInt32LE(1) === 5);
  assert.equal(close[5], 0x44); // connection refused
  c.ws.close();
});

test("the local relay accepts only the allowed page origins", async (t) => {
  const port = 18000 + Math.floor(Math.random() * 1000);
  const proc = spawn(process.execPath, ["local-relay.mjs"], {
    cwd: WEB, env: { ...process.env, EVEK_RELAY_PORT: String(port), EVEK_RELAY_ORIGINS: "https://www.eve-os.io" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => proc.kill());
  await new Promise((res) => proc.stdout.on("data", (d) => { if (String(d).includes("relay:")) res(); }));
  const evil = client(`ws://127.0.0.1:${port}/wisp/`, { origin: "https://evil.example" });
  await assert.rejects(evil.opened, /403/);
  const ok = client(`ws://127.0.0.1:${port}/wisp/`, { origin: "https://www.eve-os.io" });
  await ok.opened;
  assert.equal((await ok.next())[0], 0x03);
  ok.ws.close();
});
