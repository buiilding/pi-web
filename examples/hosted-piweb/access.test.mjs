import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAccounts } from "./accounts.mjs";

const dir = mkdtempSync(join(tmpdir(), "windie-access-"));
mkdirSync(join(dir, ".pi-web"));
const path = join(dir, ".pi-web", "hosted-accounts.sqlite");
const options = { clientId: "fixture", clientSecret: "fixture", publicOrigin: "http://127.0.0.1:30149", databasePath: path };
const accounts = createAccounts(options);
const db = new DatabaseSync(path);
const id = "a".repeat(64);
const other = "b".repeat(64);
const env = { ...process.env, HOME: dir };
const cli = (...args) => execFileSync(process.execPath, ["examples/hosted-piweb/access.mjs", ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

try {
  db.prepare("INSERT INTO account_profiles VALUES (?, ?)").run(id, "Example User");
  db.prepare("INSERT INTO account_profiles VALUES (?, ?)").run(other, "Example User");
  assert.equal(accounts.access(id), "standard");
  assert.match(cli("list"), new RegExp(`${id}  standard  "Example User"`));
  cli("set", id, "expanded");
  assert.equal(accounts.access(id), "expanded");
  assert.equal(accounts.access(other), "standard");
  accounts.close();
  const reopened = createAccounts(options);
  assert.equal(reopened.access(id), "expanded");
  cli("set", id, "standard");
  assert.equal(reopened.access(id), "standard");
  reopened.close();
  assert.notEqual(spawnSync(process.execPath, ["examples/hosted-piweb/access.mjs", "set", "c".repeat(64), "expanded"], { env }).status, 0);
  assert.notEqual(spawnSync(process.execPath, ["examples/hosted-piweb/access.mjs", "set", id, "invalid"], { env }).status, 0);
  console.log("HOSTED_ACCESS_ADMIN_PASSED");
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
