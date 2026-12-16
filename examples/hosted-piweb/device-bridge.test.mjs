import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { createDevicePairing } from "./device-pairing.mjs";
import { createDeviceBridge } from "./device-bridge.mjs";
import { connectDevice } from "./device-connector.mjs";

const account = "a".repeat(64);

test("an authenticated connector streams requests and becomes unavailable when disconnected", async () => {
  const pairing = createDevicePairing(":memory:");
  const pending = pairing.begin("Local Mac");
  pairing.approve(pending.pairing, account);
  const device = pairing.claim(pending.pairing, pending.claim);
  const local = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write(`${req.method} ${req.url} ${req.headers.cookie || "no-cookie"} `);
      res.end(Buffer.concat(chunks));
    });
  });
  const localSockets = new WebSocketServer({ noServer: true });
  local.on("upgrade", (req, socket, head) => localSockets.handleUpgrade(req, socket, head, (ws) => {
    ws.on("message", (data) => ws.send(data.toString()));
  }));
  const server = createServer((req, res) => {
    if (!bridge.forward({ id: device.id }, req, res)) res.writeHead(503).end("offline");
  });
  const bridge = createDeviceBridge(server, pairing, () => ({ id: device.id }));
  await new Promise((resolve) => local.listen(0, "127.0.0.1", resolve));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const connector = connectDevice({ origin, ...device, port: local.address().port });
  try {
    await once(connector, "open");
    const response = await fetch(`${origin}/api/example?x=1`, { method: "POST", headers: { cookie: "windie_account=secret" }, body: "hello" });
    assert.equal(await response.text(), "POST /api/example?x=1 no-cookie hello");
    const browserSocket = new WebSocket(`${origin.replace("http:", "ws:")}/_next/hmr?id=test`);
    browserSocket.on("error", () => {});
    await once(browserSocket, "open");
    browserSocket.send("hello");
    const [echo] = await once(browserSocket, "message");
    assert.equal(echo.toString(), "hello");
    browserSocket.close();
    await once(browserSocket, "close");
    connector.close();
    await once(connector, "close");
    const disconnected = await fetch(`${origin}/`);
    assert.equal(disconnected.status, 503);
  } finally {
    connector.terminate();
    bridge.close();
    localSockets.close();
    server.closeAllConnections();
    local.closeAllConnections();
    await Promise.all([new Promise((resolve) => server.close(resolve)), new Promise((resolve) => local.close(resolve))]);
    pairing.close();
  }
});

test("malformed connector messages close the connection without crashing the router", async () => {
  const pairing = createDevicePairing(":memory:");
  const pending = pairing.begin("Mac");
  pairing.approve(pending.pairing, account);
  const device = pairing.claim(pending.pairing, pending.claim);
  const server = createServer((_req, res) => res.end("alive"));
  const bridge = createDeviceBridge(server, pairing);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/api/hosted-device/bridge`, { headers: { authorization: `Bearer ${device.id}:${device.token}` } });
  ws.on("error", () => {});
  try {
    await once(ws, "open");
    const closed = once(ws, "close");
    ws.send("null");
    await closed;
    assert.equal(await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text(), "alive");
  } finally {
    ws.terminate();
    bridge.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    pairing.close();
  }
});
