import { request as httpRequest } from "node:http";
import { WebSocket } from "ws";

/** Forward a WindieOS bridge to a Pi Web instance bound to this computer's loopback. */
export function connectDevice({ origin, id, token, port = 30141 }) {
  const url = new URL("/api/hosted-device/bridge", origin);
  if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)) url.protocol = "ws:";
  else throw new Error("The server must use HTTPS or local HTTP");
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${id}:${token}` }, maxPayload: 1024 * 1024 });
  const requests = new Map();
  const webSockets = new Map();
  const send = (message) => {
    if (ws.bufferedAmount > 4 * 1024 * 1024) { ws.terminate(); return; }
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };
  ws.on("message", (data) => {
    let message;
    try { message = JSON.parse(data.toString()); } catch { ws.close(); return; }
    if (!message || typeof message !== "object" || typeof message.id !== "string" || typeof message.type !== "string") { ws.terminate(); return; }
    if (message.type === "ws-open") {
      if (typeof message.path !== "string" || !message.path.startsWith("/_next/hmr?")) { ws.close(); return; }
      const local = new WebSocket(`ws://127.0.0.1:${port}${message.path}`);
      webSockets.set(message.id, local);
      local.on("message", (chunk, binary) => send({ type: "ws-data", id: message.id, data: chunk.toString("base64"), binary }));
      local.on("close", () => { webSockets.delete(message.id); send({ type: "ws-close", id: message.id }); });
      local.on("error", () => {});
      return;
    }
    if (message.type === "ws-data" || message.type === "ws-close") {
      const local = webSockets.get(message.id);
      if (!local) return;
      if (message.type === "ws-close") local.close();
      else if (typeof message.data === "string") {
        const data = Buffer.from(message.data, "base64");
        if (local.readyState === WebSocket.OPEN) local.send(data, { binary: message.binary === true });
        else if (local.readyState === WebSocket.CONNECTING) local.once("open", () => local.send(data, { binary: message.binary === true }));
      }
      return;
    }
    if (message.type === "request") {
      if (requests.size >= 64 || requests.has(message.id) || typeof message.path !== "string" || !message.path.startsWith("/") || message.path.startsWith("//") || typeof message.method !== "string" || !message.headers || typeof message.headers !== "object") { ws.terminate(); return; }
      const headers = { ...message.headers, host: `127.0.0.1:${port}` };
      if (headers.origin) headers.origin = `http://127.0.0.1:${port}`;
      let local;
      try { local = httpRequest({ hostname: "127.0.0.1", port, method: message.method, path: message.path, headers }, (response) => {
        send({ type: "headers", id: message.id, status: response.statusCode, headers: response.headers });
        response.on("data", (chunk) => send({ type: "data", id: message.id, data: chunk.toString("base64") }));
        response.on("end", () => { send({ type: "end", id: message.id }); requests.delete(message.id); });
      }); } catch { send({ type: "error", id: message.id }); return; }
      local.on("error", () => { send({ type: "error", id: message.id }); requests.delete(message.id); });
      requests.set(message.id, local);
    } else {
      const local = requests.get(message.id);
      if (!local) return;
      if (message.type === "data" && typeof message.data === "string") {
        local.write(Buffer.from(message.data, "base64"));
        if (local.writableLength > 4 * 1024 * 1024) ws.terminate();
      }
      else if (message.type === "end") local.end();
      else if (message.type === "cancel") { local.destroy(); requests.delete(message.id); }
    }
  });
  ws.on("close", () => { for (const req of requests.values()) req.destroy(); requests.clear(); for (const local of webSockets.values()) local.terminate(); webSockets.clear(); });
  return ws;
}
