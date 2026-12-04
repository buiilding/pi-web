import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const { customInstructionsPath, readCustomInstructions, saveCustomInstructions } = await createJiti(import.meta.url)
  .import("./custom-instructions.ts");

test("global custom instructions are privately persisted and an empty value clears them", async (t) => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-web-custom-instructions-"));
  t.after(() => rm(agentDir, { recursive: true, force: true }));

  assert.equal(readCustomInstructions(agentDir), "");
  saveCustomInstructions("Be specific.\n", agentDir);
  assert.equal(readCustomInstructions(agentDir), "Be specific.\n");
  assert.equal((await stat(customInstructionsPath(agentDir))).mode & 0o777, 0o600);
  assert.equal(await readFile(customInstructionsPath(agentDir), "utf8"), "Be specific.\n");

  saveCustomInstructions("", agentDir);
  assert.equal(readCustomInstructions(agentDir), "");
});
