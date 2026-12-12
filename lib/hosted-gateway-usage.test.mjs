import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/pi-messages";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";

test("gateway enforces one shared allowance across workers, even for concurrent requests", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-gateway-usage-"));
  const home = process.env.HOME;
  const bind = process.env.PI_WEB_GATEWAY_BIND;
  process.env.HOME = dir;
  process.env.PI_WEB_GATEWAY_BIND = "127.0.0.1";
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
  const gateway = await jiti.import("./hosted-model-gateway.ts");
  const runtimes = await jiti.import("./hosted-model-runtime.ts");
  const usage = await jiti.import("./hosted-usage.ts");
  const ids = ["worker-a", "worker-b"];
  const tokens = [];
  try {
    for (const id of ids) {
      const runtime = await runtimes.getHostedModelRuntime(id);
      const faux = fauxProvider({ provider: "hosted-faux", models: [{ id: "model" }] });
      faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
      runtime.registerNativeProvider(faux.provider);
      await runtimes.storeHostedCredential(id, "hosted-faux", { type: "api_key", key: "fixture" });
      tokens.push(await gateway.registerHostedGateway(id, "shared-browser"));
    }
    for (let i = 0; i < 99; i++) usage.hostedUsageStore().consume("shared-browser");
    const model = gateway.hostedModelId("hosted-faux", "model");
    const send = ({ port, token }) => fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ model, context: { messages: [] } }),
    });
    const responses = await Promise.all(tokens.map(send));
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 403]);
    const accepted = responses.find((response) => response.status === 200);
    const refused = responses.find((response) => response.status === 403);
    assert.match(await accepted.text(), /"type":"done"/);
    assert.match(await refused.text(), /Windie daily allowance exhausted/);
    assert.equal(usage.hostedUsageStore().read("shared-browser").used, 100);
    const runtime = await runtimes.getHostedModelRuntime(ids[0]);
    const original = (await runtime.getAvailable("hosted-faux"))[0];
    const result = await streamSimple({ ...original, provider: "pi-web-hosted", api: "pi-messages", id: model,
      baseUrl: `http://127.0.0.1:${tokens[0].port}/v1` }, { messages: [] }, { apiKey: tokens[0].token }).result();
    assert.equal(result.stopReason, "error");
    assert.match(result.errorMessage, /Windie daily allowance exhausted/);
    assert.equal(isRetryableAssistantError(result), false);
    let policy = { id: "expanded", requestLimit: null, hostModels: "available" };
    const expanded = await gateway.registerHostedGateway(ids[0], "shared-browser", () => policy);
    tokens.push(expanded);
    for (let i = 0; i < 2; i++) {
      const response = await send(expanded);
      assert.equal(response.status, 200);
      await response.text();
    }
    assert.equal(usage.hostedUsageStore().read("shared-browser").used, 102);
    policy = { id: "standard", requestLimit: 100, hostModels: "enabled" };
    assert.equal((await send(expanded)).status, 403);
  } finally {
    for (const { token } of tokens) gateway.unregisterHostedGateway(token);
    for (const id of ids) await runtimes.removeHostedModelRuntime(id);
    usage.hostedUsageStore().close();
    if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
    if (bind === undefined) delete process.env.PI_WEB_GATEWAY_BIND; else process.env.PI_WEB_GATEWAY_BIND = bind;
    await rm(dir, { recursive: true, force: true });
  }
});
