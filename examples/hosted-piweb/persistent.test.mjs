import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { createHostedRouter } from "./router.mjs";

const suffix = `${process.pid}-${Date.now()}`;
const storage = { name: `piweb-test-${suffix}`, home: `piweb-test-home-${suffix}` };
const timeout = AbortSignal.timeout(240_000);
const modelId = Buffer.from(JSON.stringify(["hosted-faux", "model"])).toString("base64url");
const headers = { "content-type": "application/json" };
let app;
let heartbeat;
let cwd;

async function start() {
  app = createHostedRouter({
    localPersistent: storage,
    async prepareVisitor(id, runtimes) {
      const runtime = await runtimes.getHostedModelRuntime(id);
      const faux = fauxProvider({ provider: "hosted-faux", models: [{ id: "model" }] });
      faux.setResponses([fauxAssistantMessage([fauxText("persistent gateway response")])]);
      runtime.registerNativeProvider(faux.provider);
      await runtimes.storeHostedCredential(id, "hosted-faux", { type: "api_key", key: "fixture" });
    },
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const initial = await fetch(`${base}/`, { redirect: "manual", signal: timeout });
  assert.equal(initial.status, 302, await initial.text());
  cwd = new URL(initial.headers.get("location"), base).searchParams.get("cwd");
  assert.match(cwd, /^\/home\/node\/pi-cwd\/\d{8}$/);
  const cookie = initial.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
  heartbeat = setInterval(() => { void fetch(`${base}/api/hosted-presence`, { method: "POST", headers: { cookie } }).catch(() => {}); }, 3_000);
  return (path, options = {}) => fetch(`${base}${path}`, { ...options, headers: { ...options.headers, cookie }, signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout });
}

try {
  let request = await start();
  assert.equal((await request("/api/cwd/validate", { method: "POST", headers, body: JSON.stringify({ cwd }) })).status, 200);
  const upload = new FormData();
  upload.append("files", new Blob(["saved workspace"]), "persist.txt");
  assert.equal((await request(`/api/files${cwd}?type=upload`, { method: "POST", body: upload })).status, 200);
  assert.equal((await request("/api/custom-instructions", { method: "PUT", headers, body: JSON.stringify({ instructions: "saved instructions" }) })).status, 200);
  assert.equal((await request("/api/queue-modes", { method: "PUT", headers, body: JSON.stringify({ steeringMode: "all" }) })).status, 200);
  const createdResponse = await request("/api/agent/new", { method: "POST", headers, body: JSON.stringify({ cwd, type: "ensure_session", provider: "pi-web-hosted", modelId }) });
  const created = await createdResponse.json();
  assert.equal(createdResponse.status, 200, JSON.stringify(created));
  const streamAbort = new AbortController();
  const stream = await request(`/api/agent/${created.sessionId}/events`, { signal: streamAbort.signal });
  const reader = stream.body.getReader();
  let events = "";
  while (!events.includes('"type":"connected"')) events += new TextDecoder().decode((await reader.read()).value);
  assert.equal((await request(`/api/agent/${created.sessionId}`, { method: "POST", headers, body: JSON.stringify({ type: "prompt", message: "A persistent chat" }) })).status, 200);
  while (!events.includes('"type":"agent_end"')) events += new TextDecoder().decode((await reader.read()).value);
  assert.match(events, /persistent gateway response/);
  streamAbort.abort();
  clearInterval(heartbeat);
  await app.close();
  app = undefined;
  request = await start();
  assert.equal((await request("/api/cwd/validate", { method: "POST", headers, body: JSON.stringify({ cwd }) })).status, 200);
  assert.equal((await (await request(`/api/files${cwd}/persist.txt?type=read`)).json()).content, "saved workspace");
  assert.equal((await (await request("/api/custom-instructions")).json()).instructions, "saved instructions");
  assert.equal((await (await request("/api/queue-modes")).json()).steeringMode, "all");
  assert.match(await (await request("/api/sessions")).text(), new RegExp(created.sessionId));
  const second = await request("/api/agent/new", { method: "POST", headers, body: JSON.stringify({ cwd, type: "ensure_session", provider: "pi-web-hosted", modelId }) });
  const secondSession = await second.json();
  assert.equal(second.status, 200, JSON.stringify(secondSession));
  const secondAbort = new AbortController();
  const secondStream = await request(`/api/agent/${secondSession.sessionId}/events`, { signal: secondAbort.signal });
  const secondReader = secondStream.body.getReader();
  let secondEvents = "";
  while (!secondEvents.includes('"type":"connected"')) secondEvents += new TextDecoder().decode((await secondReader.read()).value);
  assert.equal((await request(`/api/agent/${secondSession.sessionId}`, { method: "POST", headers, body: JSON.stringify({ type: "prompt", message: "After restart" }) })).status, 200);
  while (!secondEvents.includes('"type":"agent_end"')) secondEvents += new TextDecoder().decode((await secondReader.read()).value);
  assert.match(secondEvents, /persistent gateway response/);
  secondAbort.abort();
  console.log("PERSISTENT_WORKER_PASSED");
} finally {
  clearInterval(heartbeat);
  if (app) await app.close();
  for (const volume of [storage.home]) {
    try { execFileSync("docker", ["volume", "rm", volume], { stdio: "ignore" }); } catch {}
  }
}
