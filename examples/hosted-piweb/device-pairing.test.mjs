import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDevicePairing } from "./device-pairing.mjs";

const alice = "a".repeat(64);
const bob = "b".repeat(64);

test("pairing is approved once, claimed once, and bound to an account", () => {
  const devices = createDevicePairing(":memory:");
  try {
    const { pairing, claim, expires } = devices.begin("MacBook", 100);
    assert.equal(devices.claim(pairing, claim, 101), null);
    assert.equal(devices.approve(pairing, alice, 101), true);
    assert.equal(devices.approve(pairing, bob, 101), false);
    assert.equal(devices.claim(pairing, "x".repeat(43), 102), null);
    const device = devices.claim(pairing, claim, 102);
    assert.ok(device);
    assert.equal(devices.claim(pairing, claim, 103), null);
    assert.deepEqual(devices.list(bob), []);
    assert.equal(devices.list(alice)[0].name, "MacBook");
    assert.equal(devices.authenticate(device.id, device.token).account, alice);
    assert.equal(devices.revoke(bob, device.id), false);
    assert.equal(devices.revoke(alice, device.id), true);
    assert.equal(devices.authenticate(device.id, device.token), null);
    const expired = devices.begin("Old Mac", 200);
    assert.equal(devices.approve(expired.pairing, alice, expired.expires), false);
    assert.equal(devices.claim(expired.pairing, expired.claim, expired.expires), null);
    assert.ok(expires > 100);
  } finally { devices.close(); }
});

test("device identity and revocation persist across router restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "windie-pairing-"));
  const path = join(dir, "devices.sqlite");
  try {
    let devices = createDevicePairing(path);
    const pending = devices.begin("Mac");
    devices.approve(pending.pairing, alice);
    const device = devices.claim(pending.pairing, pending.claim);
    devices.close();
    devices = createDevicePairing(path);
    assert.equal(devices.authenticate(device.id, device.token).account, alice);
    assert.equal(devices.revoke(alice, device.id), true);
    devices.close();
    devices = createDevicePairing(path);
    assert.equal(devices.authenticate(device.id, device.token), null);
    devices.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
