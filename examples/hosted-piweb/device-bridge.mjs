import { randomBytes } from "node:crypto";
import { validateHeaderName, validateHeaderValue } from "node:http";
import { WebSocketServer, WebSocket } from "ws";

/** Attach authenticated computer connections to a local hosted router. */
export function createDeviceBridge(server, pairing, authorizeBrowser = () => null) {
  const sockets = new Map();
  const pending = new Map();
  const browserSockets = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const MAX_BUFFERED = 4 * 1024 * 1024;
  const heartbeat = setInterval(() => {
    for (const ws of sockets.values()) {
      if (ws.alive === false) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 30_000);
  heartbeat.unref();

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === "/_next/hmr") {
      const device = authorizeBrowser(req);
      const connector = device && sockets.get(device.id);
      if (!connector || connector.readyState !== WebSocket.OPEN) { socket.destroy(); return; }
      wss.handleUpgrade(req, socket, head, (client) => {
        const id = randomBytes(16).toString("hex");
        browserSockets.set(id, { connector, client });
        connector.send(JSON.stringify({ type: "ws-open", id, path: req.url }));
        client.on("message", (data, binary) => { if (connector.readyState === WebSocket.OPEN) connector.send(JSON.stringify({ type: "ws-data", id, data: data.toString("base64"), binary })); });
        client.on("close", () => { if (browserSockets.delete(id) && connector.readyState === WebSocket.OPEN) connector.send(JSON.stringify({ type: "ws-close", id })); });
        client.on("error", () => {});
      });
      return;
    }
    if (url.pathname !== "/api/hosted-device/bridge") { socket.destroy(); return; }
    const credentials = /^Bearer ([A-Za-z0-9_-]{43}):([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || "");
    const device = credentials && pairing.authenticate(credentials[1], credentials[2]);
    if (!device) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const previous = sockets.get(device.id);
      if (previous) previous.close();
      sockets.set(device.id, ws);
      ws.alive = true;
      ws.on("pong", () => { ws.alive = true; });
      ws.on("message", (data) => {
        let message;
        try { message = JSON.parse(data.toString()); } catch { ws.close(); return; }
        if (!message || typeof message !== "object" || typeof message.id !== "string" || typeof message.type !== "string") { ws.terminate(); return; }
        const browser = browserSockets.get(message.id);
        if (browser && browser.connector === ws) {
          if (message.type === "ws-data" && typeof message.data === "string") browser.client.send(Buffer.from(message.data, "base64"), { binary: message.binary === true });
          else if (message.type === "ws-close") { browserSockets.delete(message.id); browser.client.close(); }
          return;
        }
        const entry = pending.get(message.id);
        if (!entry || entry.ws !== ws) return;
        if (message.type === "headers") {
          if (entry.res.headersSent || !Number.isInteger(message.status) || message.status < 100 || message.status > 599 || !message.headers || typeof message.headers !== "object") { ws.close(); return; }
          const headers = {};
          try {
            const entries = Object.entries(message.headers);
            if (entries.length > 100) throw new Error("Too many headers");
            for (const [name, value] of entries) {
              const lower = name.toLowerCase();
              if (["set-cookie", "connection", "transfer-encoding", "content-length", "upgrade", "keep-alive", "proxy-authenticate", "proxy-authorization", "trailer"].includes(lower)) continue;
              validateHeaderName(name);
              validateHeaderValue(name, value);
              headers[lower] = value;
            }
            entry.res.writeHead(message.status, headers);
          } catch { ws.terminate(); }
        } else if (message.type === "data" && typeof message.data === "string") {
          if (!entry.res.headersSent) { ws.close(); return; }
          entry.res.write(Buffer.from(message.data, "base64"));
          if (entry.res.writableLength > MAX_BUFFERED) ws.terminate();
        } else if (message.type === "end") {
          if (!entry.res.headersSent) entry.res.writeHead(502);
          entry.res.end();
          pending.delete(message.id);
        } else if (message.type === "error") {
          if (!entry.res.headersSent) entry.res.writeHead(502);
          entry.res.end();
          pending.delete(message.id);
        }
      });
      ws.on("close", () => {
        if (sockets.get(device.id) === ws) sockets.delete(device.id);
        for (const [id, entry] of browserSockets) if (entry.connector === ws) { browserSockets.delete(id); entry.client.terminate(); }
        for (const [id, entry] of pending) if (entry.ws === ws) {
          if (!entry.res.headersSent) entry.res.writeHead(503);
          entry.res.end();
          pending.delete(id);
        }
      });
      ws.on("error", () => {});
    });
  });

  function forward(device, req, res) {
    const ws = sockets.get(device.id);
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    if (ws.bufferedAmount > MAX_BUFFERED || [...pending.values()].filter((entry) => entry.ws === ws).length >= 64) return false;
    const id = randomBytes(16).toString("hex");
    const headers = { ...req.headers };
    for (const name of ["authorization", "cookie", "host", "connection", "transfer-encoding", "content-length", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"]) delete headers[name];
    if (headers.origin) headers.origin = "http://127.0.0.1:30141";
    pending.set(id, { ws, res });
    ws.send(JSON.stringify({ type: "request", id, method: req.method, path: req.url, headers }));
    req.on("data", (chunk) => {
      if (ws.bufferedAmount > MAX_BUFFERED) { ws.terminate(); return; }
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "data", id, data: chunk.toString("base64") }));
    });
    req.on("end", () => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "end", id })); });
    res.on("close", () => { if (pending.delete(id) && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "cancel", id })); });
    return true;
  }

  return { forward, online: (id) => sockets.get(id)?.readyState === WebSocket.OPEN, disconnect(id) { sockets.get(id)?.terminate(); }, close() { clearInterval(heartbeat); for (const ws of sockets.values()) ws.terminate(); for (const entry of browserSockets.values()) entry.client.terminate(); wss.close(); } };
}
