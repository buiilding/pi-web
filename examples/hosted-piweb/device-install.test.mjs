import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createDevicePairing } from "./device-pairing.mjs";
import { createHostedRouter } from "./router.mjs";

// Opt in with a freshly built worker image. Downloads Node into a temporary Mac home.
const image = process.env.WINDIE_TEST_MAC_IMAGE;
test("a Mac with only system tools can install, pair, open a terminal and reconnect", {
  skip: process.platform !== "darwin" || !image, timeout: 180_000,
}, async () => {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  listener.close();
  await once(listener, "close");
  const publicOrigin = `http://127.0.0.1:${port}`;
  const devices = createDevicePairing(":memory:");
  const accounts = { account: (cookie) => cookie === "fixture" ? "a".repeat(64) : null, handle: async () => false, close() {} };
  const app = createHostedRouter({ accounts, devices, image, publicOrigin });
  app.server.listen(port, "127.0.0.1");
  await once(app.server, "listening");
  const home = mkdtempSync(join(tmpdir(), "windie clean home "));
  const headers = { cookie: "windie_account=fixture", origin: publicOrigin, "content-type": "application/json" };
  const request = async (path, body) => {
    const response = await fetch(publicOrigin + path, { headers, method: body ? "POST" : "GET", body: JSON.stringify(body) });
    assert.equal(response.status, 200, response.ok ? "" : await response.text());
    return response.json();
  };
  try {
    for (const first of [true, false]) {
      const env = { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: "/bin/sh", PI_OFFLINE: "1" };
      const curl = spawn("curl", ["-fsS", publicOrigin + "/connect"], { cwd: home, env });
      const child = spawn("sh", [], { cwd: home, env });
      curl.stdout.pipe(child.stdin);
      let output = "";
      child.stdout.on("data", (data) => { output += data; });
      child.stderr.on("data", (data) => { output += data; });
      const waitFor = async (pattern) => {
        const deadline = Date.now() + 90_000;
        while (!pattern.test(output)) {
          if (child.exitCode !== null || Date.now() >= deadline) assert.fail(output || "Connector failed to start");
          await delay(100);
        }
      };
      try {
        if (first) {
          const code = /pairing code:\s*([\w-]{43})/;
          await waitFor(code);
          await request("/api/hosted-device/approve", { pairing: code.exec(output)[1] });
        }
        await waitFor(/Connected\./);
        if (!first) assert.doesNotMatch(output, /Downloading|pairing code/);
        const { devices: listed } = await request("/api/hosted-device/list");
        assert.equal(listed.length, 1);
        assert.equal(listed[0].online, true);
        const id = listed[0].id;
        await request("/api/hosted-device/select", { id });
        headers.cookie = `windie_account=fixture; windie_device=${id}`;
        headers["x-windie-workspace"] = id;
        assert.equal((await request("/api/home")).home, home);
        await request("/api/agent/running");
        const { cwd } = await request("/api/default-cwd", {});
        await request("/api/cwd/validate", { cwd });
        const models = await request(`/api/models?cwd=${encodeURIComponent(cwd)}`);
        assert.equal(models.modelError, undefined);
        const terminal = await request("/api/terminal", { cwd });
        assert.ok(terminal.id);
        await fetch(`${publicOrigin}/api/terminal/${terminal.id}`, { method: "DELETE", headers });
      } finally {
        curl.kill();
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGTERM");
          await once(child, "exit");
        }
      }
    }
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  }
});
