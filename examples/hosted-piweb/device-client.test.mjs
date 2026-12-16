import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createHostedRouter } from "./router.mjs";
import { createDevicePairing } from "./device-pairing.mjs";

// Run with the local Pi Web development server on 30141.
test("connector pairs with a signed-in account and connects to the router", { timeout: 15000 }, async () => {
  const account = "a".repeat(64);
  const dir = mkdtempSync(join(tmpdir(), "windie-device-test-"));
  const devices = createDevicePairing(":memory:");
  const accounts = { account: (cookie) => cookie === "fixture" ? account : null, handle: async () => false, access: () => "standard", close() {} };
  const publicOrigin = "http://127.0.0.1:30149";
  const app = createHostedRouter({ accounts, devices, publicOrigin });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const child = spawn(process.execPath, ["examples/hosted-piweb/device-client.mjs"], { env: { ...process.env, WINDIE_ORIGIN: origin, WINDIE_DEVICE_DATA_DIR: dir, WINDIE_PI_WEB_PORT: "30141" }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  try {
    const code = await new Promise((resolve, reject) => {
      child.stdout.on("data", (chunk) => { output += chunk; const match = /pairing code:\s*([A-Za-z0-9_-]{43})/.exec(output); if (match) resolve(match[1]); });
      child.on("exit", (exitCode) => reject(new Error(`Connector exited before pairing: ${exitCode}`)));
    });
    const approved = await fetch(`${origin}/api/hosted-device/approve`, { method: "POST", headers: { origin: publicOrigin, cookie: "windie_account=fixture", "content-type": "application/json" }, body: JSON.stringify({ pairing: code }) });
    assert.equal(approved.status, 200);
    await new Promise((resolve, reject) => {
      if (output.includes("Connected.")) return resolve();
      child.stdout.on("data", (chunk) => { output += chunk; if (output.includes("Connected.")) resolve(); });
      child.on("exit", (exitCode) => reject(new Error(`Connector exited before connecting: ${exitCode}`)));
    });
    const saved = JSON.parse(readFileSync(join(dir, "windie-device.json"), "utf8"));
    assert.equal(devices.authenticate(saved.id, saved.token).account, account);
    const listed = await (await fetch(`${origin}/api/hosted-device/list`, { headers: { cookie: "windie_account=fixture" } })).json();
    assert.equal(listed.devices[0].online, true);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
