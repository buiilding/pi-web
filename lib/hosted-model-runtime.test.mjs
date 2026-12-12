import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { createJiti } from "jiti";

const { scopedHostedModels, getHostedAvailableModels, removeHostedModelRuntime } = await createJiti(import.meta.url, { alias: { "@": process.cwd() } }).import("./hosted-model-runtime.ts");
const models = [
  { provider: "openai", id: "first", name: "First" },
  { provider: "openai", id: "second", name: "Second" },
  { provider: "other", id: "third", name: "Third" },
];
const runtime = { getAvailable: async () => models };

test("hosted models follow the host's enabled model patterns", async () => {
  assert.deepEqual(await scopedHostedModels(runtime, undefined), models);
  assert.deepEqual(await scopedHostedModels(runtime, ["openai/first"]), [models[0]]);
  assert.deepEqual(await scopedHostedModels(runtime, ["other/*"]), [models[2]]);
  assert.deepEqual(await scopedHostedModels(runtime, ["missing/model"]), []);
});

test("expanded access includes available host models hidden from standard access", async () => {
  const dir = await mkdtemp(join(tmpdir(), "windie-model-scope-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  const previousHome = process.env.HOME;
  const previousBind = process.env.PI_WEB_GATEWAY_BIND;
  process.env.PI_CODING_AGENT_DIR = dir;
  process.env.HOME = dir;
  process.env.PI_WEB_GATEWAY_BIND = "127.0.0.1";
  let requests = 0;
  const upstream = createServer((req, res) => {
    requests++;
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end('data: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"second","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
  const gateway = await jiti.import("./hosted-model-gateway.ts");
  const usage = await jiti.import("./hosted-usage.ts");
  const tokens = [];
  try {
    await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { fixture: {
      baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, api: "openai-completions", apiKey: "fixture-key",
      models: [{ id: "first" }, { id: "second" }],
    } } }));
    await writeFile(join(dir, "settings.json"), JSON.stringify({ enabledModels: ["fixture/first"] }));
    const ids = async (scope) => (await getHostedAvailableModels("fixture-visitor", scope)).filter((model) => model.provider === "fixture").map((model) => model.id);
    assert.deepEqual(await ids("enabled"), ["first"]);
    assert.deepEqual((await ids("available")).sort(), ["first", "second"]);
    assert.deepEqual(await ids("enabled"), ["first"]);
    const standard = await gateway.registerHostedGateway("fixture-visitor", "standard");
    let policy = { id: "expanded", requestLimit: null, hostModels: "available" };
    const expanded = await gateway.registerHostedGateway("fixture-visitor", "expanded", () => policy);
    tokens.push(standard, expanded);
    const send = ({ port, token }) => fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ model: gateway.hostedModelId("fixture", "second"), context: { messages: [] } }),
    });
    assert.equal((await send(standard)).status, 400);
    assert.equal(requests, 0);
    const accepted = await send(expanded);
    assert.equal(accepted.status, 200);
    await accepted.text();
    assert.equal(requests, 1);
    policy = { id: "standard", requestLimit: 100, hostModels: "enabled" };
    assert.equal((await send(expanded)).status, 400);
    assert.equal(requests, 1);
  } finally {
    for (const token of tokens) gateway.unregisterHostedGateway(token.token);
    await removeHostedModelRuntime("fixture-visitor");
    usage.hostedUsageStore().close();
    await new Promise((resolve) => upstream.close(resolve));
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if (previousBind === undefined) delete process.env.PI_WEB_GATEWAY_BIND; else process.env.PI_WEB_GATEWAY_BIND = previousBind;
    await rm(dir, { recursive: true, force: true });
  }
});
