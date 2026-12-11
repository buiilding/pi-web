import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { createHostedRouter } from "./router.mjs";

test("a browser keeps its allowance after its worker and router are replaced", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-router-usage-"));
  const home = process.env.HOME;
  const bind = process.env.PI_WEB_GATEWAY_BIND;
  process.env.HOME = dir;
  process.env.PI_WEB_GATEWAY_BIND = "127.0.0.1";
  const workers = [];
  const options = {
    async prepareVisitor(id, runtimes) {
      const runtime = await runtimes.getHostedModelRuntime(id);
      const faux = fauxProvider({ provider: "hosted-faux", models: [{ id: "model" }] });
      faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
      runtime.registerNativeProvider(faux.provider);
      await runtimes.storeHostedCredential(id, "hosted-faux", { type: "api_key", key: "fixture" });
    },
    async startHostedWorker({ gateway }) {
      const server = createServer((req, res) => res.end(req.url === "/api/default-cwd" ? JSON.stringify({ cwd: "/home/node/pi-cwd/20261211" }) : "worker"));
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const worker = { server, port: server.address().port, password: "fixture", gateway };
      workers.push(worker);
      return worker;
    },
    async stopHostedWorker(worker) { await new Promise((resolve) => worker.server.close(resolve)); },
  };
  let app = createHostedRouter(options);
  const listen = async () => {
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${app.server.address().port}`;
  };
  try {
    let base = await listen();
    const first = await fetch(base, { redirect: "manual" });
    const cookie = first.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
    assert.match(cookie, /pi_web_usage=/);
    const { gateway } = workers[0];
    const model = Buffer.from(JSON.stringify(["hosted-faux", "model"])).toString("base64url");
    const inference = await fetch(`http://127.0.0.1:${gateway.port}/v1/messages`, {
      method: "POST", headers: { authorization: `Bearer ${gateway.token}`, "content-type": "application/json" },
      body: JSON.stringify({ model, context: { messages: [] } }),
    });
    assert.equal(inference.status, 200);
    await inference.text();
    assert.equal((await (await fetch(`${base}/api/hosted-usage`, { headers: { cookie } })).json()).used, 1);
    await app.close();
    app = createHostedRouter(options);
    base = await listen();
    const replacement = await fetch(base, { redirect: "manual", headers: { cookie } });
    const visitor = replacement.headers.getSetCookie().find((value) => value.startsWith("pi_web_visitor="))?.split(";", 1)[0];
    const usage = cookie.split("; ").find((value) => value.startsWith("pi_web_usage="));
    assert.ok(visitor);
    const response = await fetch(`${base}/api/hosted-usage`, { headers: { cookie: `${visitor}; ${usage}` } });
    assert.equal((await response.json()).used, 1);
  } finally {
    await app.close();
    if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
    if (bind === undefined) delete process.env.PI_WEB_GATEWAY_BIND; else process.env.PI_WEB_GATEWAY_BIND = bind;
    await rm(dir, { recursive: true, force: true });
  }
});
