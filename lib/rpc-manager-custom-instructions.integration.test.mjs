import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });

async function withAgentDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-custom-instructions-session-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
  });
  await writeFile(join(dir, "pi-web-custom-instructions.md"), "GLOBAL_CUSTOM_INSTRUCTIONS");
  return dir;
}

test("Chat-only sessions include global custom instructions in their exact system prompt", async (t) => {
  const dir = await withAgentDir(t);
  const { startRpcSession } = await jiti.import("./rpc-manager.ts");
  const { session } = await startRpcSession("__new__chat-only-instructions", "", dir, { toolNames: [] });
  t.after(() => session.shutdown());
  const state = await session.send({ type: "get_state" });
  assert.match(state.systemPrompt, /<addendum>\nGLOBAL_CUSTOM_INSTRUCTIONS\n<\/addendum>/);
});

test("normal sessions preserve Pi's addendum section and append global custom instructions", async (t) => {
  const dir = await withAgentDir(t);
  await writeFile(join(dir, "APPEND_SYSTEM.md"), "EXISTING_PI_ADDENDUM");
  const { startRpcSession } = await jiti.import("./rpc-manager.ts");
  const { session } = await startRpcSession("__new__normal-instructions", "", dir, { toolNames: ["read"] });
  t.after(() => session.shutdown());
  assert.match(session.inner.systemPrompt, /<addendum>\nEXISTING_PI_ADDENDUM\n\nGLOBAL_CUSTOM_INSTRUCTIONS\n<\/addendum>/);
});
