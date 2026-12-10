import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { scopedHostedModels } = await createJiti(import.meta.url, { alias: { "@": process.cwd() } }).import("./hosted-model-runtime.ts");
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
