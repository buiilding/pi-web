import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createHostedRouter } from "./router.mjs";

const app = createHostedRouter({
  image: process.env.PI_WEB_FULL_WORKER_IMAGE,
  async prepareVisitor(id, runtimes) {
    const runtime = await runtimes.getHostedModelRuntime(id);
    const faux = fauxProvider({ provider: "hosted-faux", models: [{ id: "model" }] });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("bash", { command: "if grep -q fixture /home/node/.pi/agent/models.json; then printf leaked; else printf visitor-one; fi > prototype.txt" })], { stopReason: "toolUse" }),
      (context) => {
        assert.ok(context.messages.some((message) => message.role === "toolResult"));
        return fauxAssistantMessage([fauxText("streamed through hosted gateway")]);
      },
    ]);
    runtime.registerNativeProvider(faux.provider);
    await runtimes.storeHostedCredential(id, "hosted-faux", { type: "api_key", key: "fixture" });
  },
});

const listen = () => new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
const timeout = AbortSignal.timeout(180_000);
const jsonHeaders = { "content-type": "application/json" };
let heartbeatTimer;
let cwd;

try {
  await listen();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  async function newVisitor() {
    const response = await fetch(`${base}/`, { redirect: "manual", signal: timeout });
    assert.equal(response.status, 302);
    const visitorCwd = new URL(response.headers.get("location"), base).searchParams.get("cwd");
    assert.match(visitorCwd, /^\/home\/node\/pi-cwd\/\d{8}$/);
    if (cwd) assert.equal(visitorCwd, cwd);
    else cwd = visitorCwd;
    const cookies = response.headers.getSetCookie();
    const visitorCookie = cookies.find((item) => item.startsWith("pi_web_visitor="))?.split(";", 1)[0];
    const usageCookie = cookies.find((item) => item.startsWith("pi_web_usage="))?.split(";", 1)[0];
    assert.ok(visitorCookie);
    assert.ok(usageCookie);
    assert.ok(!response.headers.getSetCookie().some((item) => item.startsWith("pi_web_session=")));
    return `${visitorCookie}; ${usageCookie}`;
  }
  const visitorA = await newVisitor();
  const visitorB = await newVisitor();
  heartbeatTimer = setInterval(() => {
    for (const cookie of [visitorA, visitorB]) {
      void fetch(`${base}/api/hosted-presence`, { method: "POST", headers: { cookie } }).catch(() => {});
    }
  }, 5_000);
  assert.notEqual(visitorA, visitorB);
  const a = (path, options = {}) => fetch(`${base}${path}`, { ...options, headers: { ...options.headers, cookie: visitorA }, signal: timeout });
  const b = (path, options = {}) => fetch(`${base}${path}`, { ...options, headers: { ...options.headers, cookie: visitorB }, signal: timeout });
  const page = await a(`/?cwd=${encodeURIComponent(cwd)}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html/i);

  const save = await a("/api/custom-instructions", { method: "PUT", headers: jsonHeaders, body: JSON.stringify({ instructions: "visitor A preference" }) });
  assert.equal(save.status, 200);
  assert.equal((await (await a("/api/custom-instructions")).json()).instructions, "visitor A preference");
  assert.equal((await (await b("/api/custom-instructions")).json()).instructions, "");
  for (const visitor of [a, b]) {
    assert.equal((await visitor("/api/cwd/validate", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ cwd }) })).status, 200);
  }
  assert.equal((await a(`/api/files${cwd}?type=mkdir`, { method: "POST", headers: jsonHeaders, body: JSON.stringify({ name: "visitor-folder" }) })).status, 200);
  assert.notEqual((await b(`/api/files${cwd}/visitor-folder?type=list`)).status, 200);
  const upload = new FormData();
  upload.append("files", new Blob(["original"]), "editable.txt");
  assert.equal((await a(`/api/files${cwd}/visitor-folder?type=upload`, { method: "POST", body: upload })).status, 200);
  const uploaded = await (await a(`/api/files${cwd}/visitor-folder/editable.txt?type=read`)).json();
  assert.equal(uploaded.content, "original");
  assert.equal(uploaded.edit.editable, true);
  assert.equal((await a(`/api/files${cwd}/visitor-folder/editable.txt?type=write`, { method: "POST", headers: jsonHeaders, body: JSON.stringify({ text: "edited", base: uploaded.edit.sha256 }) })).status, 200);
  assert.equal((await (await a(`/api/files${cwd}/visitor-folder/editable.txt?type=read`)).json()).content, "edited");
  assert.notEqual((await b(`/api/files${cwd}/visitor-folder/editable.txt?type=read`)).status, 200);
  assert.equal((await a(`/api/files${cwd}/visitor-folder/editable.txt?type=move`, { method: "POST", headers: jsonHeaders, body: JSON.stringify({ destination: `${cwd}/visitor-folder`, name: "renamed.txt" }) })).status, 200);
  assert.equal((await a(`/api/files${cwd}/visitor-folder/renamed.txt?type=delete`, { method: "POST", headers: jsonHeaders, body: "{}" })).status, 200);
  assert.notEqual((await a(`/api/files${cwd}/visitor-folder/renamed.txt?type=read`)).status, 200);

  const modelId = Buffer.from(JSON.stringify(["hosted-faux", "model"])).toString("base64url");
  const create = await a("/api/agent/new", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ cwd, type: "ensure_session", provider: "pi-web-hosted", modelId }) });
  const created = await create.json();
  assert.equal(create.status, 200, JSON.stringify(created));
  assert.equal(created.model.provider, "pi-web-hosted");
  assert.equal(created.model.modelId, modelId);
  for (const path of [`/api/skills?cwd=${encodeURIComponent(cwd)}`, `/api/plugins?cwd=${encodeURIComponent(cwd)}`, `/api/mcp?cwd=${encodeURIComponent(cwd)}`]) {
    const response = await a(path);
    assert.equal(response.status, 200, `${path}: ${await response.text()}`);
  }
  const terminalResponse = await a("/api/terminal", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ cwd }) });
  const terminal = await terminalResponse.json();
  assert.equal(terminalResponse.status, 200, JSON.stringify(terminal));
  const terminalAbort = new AbortController();
  const terminalEvents = await fetch(`${base}/api/terminal/${terminal.id}/events`, { headers: { cookie: visitorA }, signal: AbortSignal.any([terminalAbort.signal, timeout]) });
  assert.equal(terminalEvents.status, 200);
  const terminalReader = terminalEvents.body.getReader();
  const input = await a(`/api/terminal/${terminal.id}`, { method: "POST", headers: jsonHeaders, body: JSON.stringify({ type: "input", data: "printf 'terminal-%s' 'ready'\n" }) });
  assert.equal(input.status, 200);
  let terminalText = "";
  while (!terminalText.includes("terminal-ready")) {
    const chunk = await terminalReader.read();
    assert.equal(chunk.done, false);
    terminalText += new TextDecoder().decode(chunk.value);
  }
  terminalAbort.abort();
  await a(`/api/terminal/${terminal.id}`, { method: "DELETE" });
  const streamAbort = new AbortController();
  const stream = await fetch(`${base}/api/agent/${created.sessionId}/events`, { headers: { cookie: visitorA }, signal: streamAbort.signal });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let eventText = "";
  while (!eventText.includes('"type":"connected"')) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    eventText += decoder.decode(chunk.value, { stream: true });
  }
  const sent = await a(`/api/agent/${created.sessionId}`, { method: "POST", headers: jsonHeaders, body: JSON.stringify({ type: "prompt", message: "Create the file, then reply." }) });
  assert.equal(sent.status, 200, await sent.text());
  while (!eventText.includes('"type":"agent_end"')) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    eventText += decoder.decode(chunk.value, { stream: true });
  }
  assert.match(eventText, /streamed through hosted gateway/);
  assert.match(eventText, /tool_execution_end/);
  assert.equal((await (await a("/api/hosted-usage")).json()).used, 2);
  assert.equal((await (await b("/api/hosted-usage")).json()).used, 0);
  streamAbort.abort();
  const file = await a(`/api/files${cwd}/prototype.txt?type=read`);
  assert.equal(file.status, 200);
  const fileData = await file.json();
  assert.equal(fileData.content, "visitor-one");
  assert.equal(fileData.edit.editable, true);
  const otherFile = await b(`/api/files${cwd}/prototype.txt?type=read`);
  assert.notEqual(otherFile.status, 200);
  const sessions = await b("/api/sessions");
  assert.equal(sessions.status, 200);
  assert.doesNotMatch(await sessions.text(), new RegExp(created.sessionId));
  console.log("HOSTED_PIWEB_SMOKE_PASSED");
} finally {
  clearInterval(heartbeatTimer);
  await app.close();
}
