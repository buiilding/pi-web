import assert from "node:assert/strict";
import { createHostedRouter } from "./router.mjs";

let selected;
let heartbeatTimer;
const app = createHostedRouter({
  async prepareVisitor(id, runtimes) {
    const models = await runtimes.getHostedAvailableModels(id);
    const provider = process.env.PI_WEB_LIVE_PROVIDER;
    const modelId = process.env.PI_WEB_LIVE_MODEL;
    if (Boolean(provider) !== Boolean(modelId)) throw new Error("Set both PI_WEB_LIVE_PROVIDER and PI_WEB_LIVE_MODEL, or neither");
    selected = provider ? models.find((model) => model.provider === provider && model.id === modelId) : models[0];
    if (!selected) throw new Error("No matching model is available in the host Pi credentials");
  },
});

try {
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const timeout = AbortSignal.timeout(120_000);
  const first = await fetch(`${base}/`, { redirect: "manual", signal: timeout });
  if (first.status !== 302) throw new Error(await first.text());
  const cwd = new URL(first.headers.get("location"), base).searchParams.get("cwd");
  const cookie = first.headers.getSetCookie().find((item) => item.startsWith("pi_web_visitor="))?.split(";", 1)[0];
  assert.ok(cookie);
  heartbeatTimer = setInterval(() => {
    void fetch(`${base}/api/hosted-presence`, { method: "POST", headers: { cookie } }).catch(() => {});
  }, 5_000);
  const headers = { cookie, "content-type": "application/json" };
  const modelId = Buffer.from(JSON.stringify([selected.provider, selected.id])).toString("base64url");
  const create = await fetch(`${base}/api/agent/new`, { method: "POST", headers, signal: timeout,
    body: JSON.stringify({ cwd, type: "ensure_session", provider: "pi-web-hosted", modelId }) });
  const state = await create.json();
  assert.equal(create.status, 200, JSON.stringify(state));
  const controller = new AbortController();
  const stream = await fetch(`${base}/api/agent/${state.sessionId}/events`, { headers: { cookie }, signal: AbortSignal.any([controller.signal, timeout]) });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let output = "";
  let failure;
  let connected = false;
  let ended = false;
  async function readEvents() {
    const chunk = await reader.read();
    if (chunk.done) throw new Error("Agent event stream closed unexpectedly");
    buffer += decoder.decode(chunk.value, { stream: true });
    let split;
    while ((split = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      for (const line of frame.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const event = JSON.parse(line.slice(6));
        if (event.type === "connected") connected = true;
        if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") output += event.assistantMessageEvent.delta;
        if (event.type === "message_end" && event.message.role === "assistant" && event.message.stopReason === "error") failure = event.message.errorMessage;
        if (event.type === "agent_end") ended = true;
      }
    }
  }
  while (!connected) await readEvents();
  const send = await fetch(`${base}/api/agent/${state.sessionId}`, { method: "POST", headers, signal: timeout,
    body: JSON.stringify({ type: "prompt", message: "Reply with the single word hello." }) });
  if (!send.ok) throw new Error(await send.text());
  while (!ended) await readEvents();
  controller.abort();
  if (!output.trim()) throw new Error(failure || "No streamed text returned");
  console.log(`HOSTED_PIWEB_LIVE_PASSED provider=${selected.provider} model=${selected.id} streamedCharacters=${output.length}`);
} finally {
  clearInterval(heartbeatTimer);
  await app.close();
}
