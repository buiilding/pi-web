import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const { HostedUsageStore } = await createJiti(import.meta.url).import("./hosted-usage.ts");

test("allowance is shared, durable, capped and resets 24 hours after first use", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-usage-"));
  const path = join(dir, "usage.sqlite");
  let store = new HostedUsageStore(path);
  try {
    assert.deepEqual(store.read("visitor", 1000), { used: 0, limit: 100, resetsAt: null });
    for (let n = 1; n <= 100; n++) assert.equal(store.consume("visitor", 1000).used, n);
    assert.equal(store.consume("visitor", 1000), null);
    assert.equal(store.consume("other", 1000).used, 1);
    store.close();
    store = new HostedUsageStore(path);
    const reset = 1000 + 24 * 60 * 60 * 1000;
    assert.deepEqual(store.read("visitor", reset - 1), { used: 100, limit: 100, resetsAt: reset });
    assert.equal(store.consume("visitor", reset - 1), null);
    assert.deepEqual(store.consume("visitor", reset), { used: 1, limit: 100, resetsAt: reset + 24 * 60 * 60 * 1000 });
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
