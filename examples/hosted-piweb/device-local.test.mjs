import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createHostedRouter } from "./router.mjs";
import { createDevicePairing } from "./device-pairing.mjs";
import { connectDevice } from "./device-connector.mjs";

// Run with a local Pi Web server already listening on 30141; no model calls.
test("a selected computer serves the real local Pi Web API", async () => {
  const account = "a".repeat(64);
  const devices = createDevicePairing(":memory:");
  const pending = devices.begin("Mac");
  devices.approve(pending.pairing, account);
  const device = devices.claim(pending.pairing, pending.claim);
  const accounts = { account: (value) => value === "fixture" ? account : null, handle: async () => false, access: () => "standard", close() {} };
  const app = createHostedRouter({ accounts, devices, publicOrigin: "http://127.0.0.1:30149" });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const connector = connectDevice({ origin, ...device, port: 30141 });
  try {
    await once(connector, "open");
    const headers = { cookie: `windie_account=fixture; windie_device=${device.id}` };
    const response = await fetch(`${origin}/api/home`, { headers });
    assert.equal(response.status, 200);
    const home = await response.json();
    assert.equal(typeof home.home, "string");
    assert.match(home.home, /^\/Users\//);
  } finally {
    connector.terminate();
    await app.close();
  }
});
