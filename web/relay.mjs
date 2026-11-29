// The node's network relay, shared by the page server (server.mjs) and
// the stand-alone relay for a visitor's own computer (local-relay.mjs).
//
// wispServer(): Wisp v1 at /wisp/, the guest's TCP and UDP. Packets:
// [type u8][stream id u32 LE][payload].
//   0x01 CONNECT (type u8: 1 tcp, 2 udp; port u16 LE; hostname utf8)
//   0x02 DATA  0x03 CONTINUE (buffer u32 LE)  0x04 CLOSE (reason u8)
// inboundServer(): EVE PORTMAP, relay side, at /inbound. A page registers
// {t:"listen", port}; the relay accepts TCP on <bind>:port and splices each
// connection over the control WebSocket: JSON {t:"open"|"close", id} +
// binary frames [id u32 LE][data]. The page delivers them into the guest.
import net from "node:net";
import dgram from "node:dgram";
import { WebSocketServer } from "ws";

const CREDIT = 256, REPLENISH = 64, MAX_STREAMS = 512;

function packet(type, id, payload) {
  const b = Buffer.alloc(5 + (payload?.length ?? 0));
  b[0] = type; b.writeUInt32LE(id, 1);
  if (payload) payload.copy ? payload.copy(b, 5) : b.set(payload, 5);
  return b;
}

/** destAllowed(host, port) decides each connection (true = no limits). */
export function wispServer({ destAllowed = () => true } = {}) {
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
  return wss;
}

/** bind: the address port-map listeners accept on (default loopback). */
export function inboundServer({ bind = "127.0.0.1" } = {}) {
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
        srv.listen(msg.port, bind, () => {
          listeners.set(msg.port, srv);
          ws.send(JSON.stringify({ t: "listening", port: msg.port }));
          console.log(`portmap: ${bind}:${msg.port} -> page`);
        });
      } else if (msg.t === "unlisten" && listeners.has(msg.port)) {
        // stop accepting; connections already spliced finish on their own
        listeners.get(msg.port).close();
        listeners.delete(msg.port);
        console.log(`portmap: ${bind}:${msg.port} closed`);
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
  return inbound;
}
