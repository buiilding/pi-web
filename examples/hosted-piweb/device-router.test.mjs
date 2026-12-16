import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { createHostedRouter } from "./router.mjs";
import { createDevicePairing } from "./device-pairing.mjs";
import { connectDevice } from "./device-connector.mjs";

const alice = "a".repeat(64);
const bob = "b".repeat(64);

test("account-owned computer selection routes to its connector and does not fall back offline", async () => {
  const local = createServer((req, res) => res.end(`Mac: ${req.url}`));
  await new Promise((resolve) => local.listen(0, "127.0.0.1", resolve));
  const devices = createDevicePairing(":memory:");
  const accounts = { account: (cookie) => cookie === "alice" ? alice : cookie === "bob" ? bob : null, handle: async () => false, access: () => "standard", close() {} };
  const publicOrigin = "http://127.0.0.1:30149";
  const app = createHostedRouter({ accounts, devices, publicOrigin });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const post = (path, body, cookie = "alice") => fetch(origin + path, { method: "POST", headers: { "content-type": "application/json", origin: publicOrigin, cookie: `windie_account=${cookie}` }, body: JSON.stringify(body) });
  let connector;
  try {
    const begin = await (await post("/api/hosted-device/begin", { name: "Mac" })).json();
    assert.equal((await post("/api/hosted-device/approve", { pairing: begin.pairing })).status, 200);
    const device = await (await post("/api/hosted-device/claim", begin)).json();
    connector = connectDevice({ origin, ...device, port: local.address().port });
    await once(connector, "open");
    const listed = await (await fetch(`${origin}/api/hosted-device/list`, { headers: { cookie: "windie_account=alice" } })).json();
    assert.equal(listed.devices[0].online, true);
    assert.equal((await post("/api/hosted-device/select", { id: device.id }, "bob")).status, 404);
    const selection = await post("/api/hosted-device/select", { id: device.id });
    assert.equal(selection.status, 200);
    const selected = selection.headers.getSetCookie()[0].split(";", 1)[0];
    const headers = { cookie: `windie_account=alice; ${selected}` };
    assert.equal(await (await fetch(`${origin}/api/home`, { headers })).text(), "Mac: /api/home");
    assert.equal((await (await fetch(`${origin}/api/hosted-presence`, { headers })).json()).enabled, true);
    assert.equal((await fetch(`${origin}/api/hosted-presence`, { method: "POST", headers: { ...headers, "x-windie-workspace": device.id } })).status, 204);
    const stale = await fetch(`${origin}/api/agent/new`, { method: "POST", headers: { ...headers, "x-windie-workspace": "cloud" } });
    assert.equal(stale.status, 409);
    assert.equal(stale.headers.get("x-windie-workspace-conflict"), "1");
    assert.equal((await fetch(`${origin}/api/agent/new`, { method: "POST", headers })).status, 409);
    assert.equal(await (await fetch(`${origin}/api/agent/new`, { method: "POST", headers: { ...headers, "x-windie-workspace": device.id } })).text(), "Mac: /api/agent/new");
    assert.equal((await fetch(`${origin}/api/home`, { headers: { ...headers, origin: "https://evil.example" } })).status, 403);
    assert.equal((await fetch(`${origin}/api/home`, { headers: { cookie: selected } })).status, 401);
    assert.equal((await post("/api/hosted-device/revoke", { id: device.id }, "bob")).status, 404);
    connector.close();
    await once(connector, "close");
    assert.equal((await fetch(`${origin}/api/home`, { headers })).status, 503);
    const offlinePage = await fetch(`${origin}/`, { headers });
    assert.equal(offlinePage.status, 503);
    assert.match(await offlinePage.text(), /Computer offline/);
    assert.equal((await fetch(`${origin}/api/home`, { headers: { cookie: `windie_account=bob; ${selected}` } })).status, 403);
    connector = connectDevice({ origin, ...device, port: local.address().port });
    await once(connector, "open");
    const closed = once(connector, "close");
    assert.equal((await post("/api/hosted-device/revoke", { id: device.id })).status, 200);
    await closed;
    assert.equal((await fetch(`${origin}/api/home`, { headers })).status, 403);
  } finally {
    connector?.terminate();
    await app.close();
    local.closeAllConnections();
    await new Promise((resolve) => local.close(resolve));
  }
});
