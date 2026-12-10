import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import test from "node:test";
import { createJiti } from "jiti";
import { createHostedRouter } from "./router.mjs";

const execFile = promisify(execFileCallback);

test("a worker survives another tab's heartbeat and expires despite ordinary requests", { timeout: 90_000 }, async () => {
  const network = `piweb-presence-test-${randomBytes(6).toString("hex")}`;
  const oldNetwork = process.env.PI_WEB_WORKER_NETWORK;
  const oldBind = process.env.PI_WEB_GATEWAY_BIND;
  await execFile("docker", ["network", "create", network]);
  process.env.PI_WEB_WORKER_NETWORK = network;
  process.env.PI_WEB_GATEWAY_BIND = "127.0.0.1";
  const app = createHostedRouter({ image: process.env.PI_WEB_FULL_WORKER_IMAGE });
  try {
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const first = await fetch(`${base}/`, { redirect: "manual", signal: AbortSignal.timeout(90_000) });
    assert.equal(first.status, 302);
    const cookie = first.headers.getSetCookie().find((value) => value.startsWith("pi_web_visitor="))?.split(";", 1)[0];
    const usageCookie = first.headers.getSetCookie().find((value) => value.startsWith("pi_web_usage="))?.split(";", 1)[0];
    assert.ok(cookie);
    assert.ok(usageCookie);
    const { hostedUsageStore } = await createJiti(import.meta.url).import("../../lib/hosted-usage.ts");
    hostedUsageStore().consume(usageCookie.split("=")[1]);
    const heartbeat = () => fetch(`${base}/api/hosted-presence`, { method: "POST", headers: { cookie } });
    assert.equal((await heartbeat()).status, 204);
    await delay(8_000);
    assert.equal((await heartbeat()).status, 204);
    await delay(8_000);
    assert.equal((await heartbeat()).status, 204);
    await delay(8_000);
    assert.equal((await fetch(`${base}/api/home`, { headers: { cookie } })).status, 200);
    await delay(9_000);
    assert.equal((await heartbeat()).status, 410);
    assert.equal((await fetch(`${base}/api/home`, { headers: { cookie } })).status, 410);
    const replacement = await fetch(`${base}/`, { redirect: "manual", headers: { cookie: `${cookie}; ${usageCookie}` }, signal: AbortSignal.timeout(90_000) });
    const replacementCookie = replacement.headers.getSetCookie().find((value) => value.startsWith("pi_web_visitor="))?.split(";", 1)[0];
    assert.ok(replacementCookie);
    assert.notEqual(replacementCookie, cookie);
    const restored = await fetch(`${base}/api/hosted-usage`, { headers: { cookie: `${replacementCookie}; ${usageCookie}` } });
    assert.equal((await restored.json()).used, 1);
  } finally {
    await app.close();
    if (oldNetwork === undefined) delete process.env.PI_WEB_WORKER_NETWORK;
    else process.env.PI_WEB_WORKER_NETWORK = oldNetwork;
    if (oldBind === undefined) delete process.env.PI_WEB_GATEWAY_BIND;
    else process.env.PI_WEB_GATEWAY_BIND = oldBind;
    await execFile("docker", ["network", "rm", network]);
  }
});
