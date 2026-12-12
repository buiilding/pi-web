import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { hostedAccessPolicy } = await createJiti(import.meta.url).import("./hosted-access.ts");

test("access policies default to standard and define expanded access", () => {
  assert.deepEqual(hostedAccessPolicy(undefined), { id: "standard", requestLimit: 100, hostModels: "enabled" });
  assert.deepEqual(hostedAccessPolicy("unknown"), hostedAccessPolicy("standard"));
  assert.deepEqual(hostedAccessPolicy("expanded"), { id: "expanded", requestLimit: null, hostModels: "available" });
});
