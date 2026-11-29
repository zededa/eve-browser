// The node's network relay on your own computer. A node running in a tab
// of the hosted page (or of a local page server) can send its traffic here
// instead of through the site: it then leaves from your own network (your
// LAN and internal orchestrators are reachable, no site allowlist), and
// apps' port maps listen on this computer.
//
//   cd web && npm install && node local-relay.mjs
//   then on the page: More → Network → "This computer"
//
// Only pages from the allowed origins may use it. Without that check, any
// website open in your browser could use this relay to reach your network.
//
// Environment:
//   EVEK_RELAY_PORT     listen port (default 8091)
//   EVEK_RELAY_BIND     listen address (default 127.0.0.1; a container
//                       needs 0.0.0.0, published only on the host's loopback)
//   EVEK_RELAY_ORIGINS  comma-separated page origins allowed to connect
//                       (default: https://www.eve-os.io and the local page
//                       server on localhost/127.0.0.1:8090)
import http from "node:http";
import { wispServer, inboundServer } from "./relay.mjs";

const PORT = Number(process.env.EVEK_RELAY_PORT ?? process.argv[2] ?? 8091);
const BIND = process.env.EVEK_RELAY_BIND ?? "127.0.0.1";
const ORIGINS = new Set((process.env.EVEK_RELAY_ORIGINS ??
  "https://www.eve-os.io,http://localhost:8090,http://127.0.0.1:8090").split(",").map((s) => s.trim()).filter(Boolean));

const wisp = wispServer();
const inbound = inboundServer({ bind: "127.0.0.1" });

const server = http.createServer((req, res) => {
  // a plain GET tells the page (and you) that the relay is running
  const origin = req.headers.origin;
  if (origin && ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ relay: "eve-browser", wisp: "/wisp/", inbound: "/inbound" }));
});

server.on("upgrade", (req, socket, head) => {
  const origin = req.headers.origin;
  // browsers always send Origin; refuse every page not on the list
  if (origin && !ORIGINS.has(origin)) {
    console.log(`refused a connection from ${origin} (not in EVEK_RELAY_ORIGINS)`);
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return;
  }
  const p = new URL(req.url, "http://x").pathname.replace(/\/$/, "");
  if (p === "/wisp") wisp.handleUpgrade(req, socket, head, (ws) => {
    console.log(`node connected from ${origin ?? "a local tool"}`);
    ws.on("close", () => console.log(`node disconnected (${origin ?? "a local tool"})`));
    wisp.emit("connection", ws, req);
  });
  else if (p === "/inbound") inbound.handleUpgrade(req, socket, head, (ws) => inbound.emit("connection", ws, req));
  else socket.destroy();
});

server.listen(PORT, BIND, () => {
  console.log(`EVE in a browser relay: ws://${BIND}:${PORT}/wisp/ (port maps: /inbound)`);
  console.log(`allowed pages: ${[...ORIGINS].join(", ")}`);
});
