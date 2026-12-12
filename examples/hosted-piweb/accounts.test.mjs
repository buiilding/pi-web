import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAccounts } from "./accounts.mjs";
import { createHostedRouter } from "./router.mjs";

const dir = mkdtempSync(join(tmpdir(), "piweb-accounts-"));
const dbPath = join(dir, "accounts.sqlite");
const secretA = randomBytes(32).toString("base64url");
const secretB = randomBytes(32).toString("base64url");
const hash = (text) => createHash("sha256").update(text).digest("hex");
const accountA = hash(randomBytes(32));
const accountB = hash(randomBytes(32));
const options = { clientId: "fixture.apps.googleusercontent.com", clientSecret: "fixture", publicOrigin: "http://127.0.0.1:30149", databasePath: dbPath };
let app;

async function start() {
  const accounts = createAccounts(options);
  app = createHostedRouter({ accounts });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${app.server.address().port}`;
}

try {
  let base = await start();
  const db = new DatabaseSync(dbPath);
  for (const [secret, account] of [[secretA, accountA], [secretB, accountB]]) {
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(hash(secret), account, Date.now() + 60_000);
  }
  db.close();
  const login = await fetch(`${base}/api/hosted-auth/google`, { redirect: "manual", headers: { host: "127.0.0.1:30149" } });
  assert.equal(login.status, 302);
  const location = new URL(login.headers.get("location"));
  assert.equal(location.hostname, "accounts.google.com");
  assert.ok(location.searchParams.get("state"));
  assert.ok(location.searchParams.get("nonce"));
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  assert.equal((await fetch(`${base}/api/hosted-auth/callback?state=bad&code=bad`, { redirect: "manual" })).status, 400);
  const cookieA = `windie_account=${secretA}`;
  const cookieB = `windie_account=${secretB}`;
  const a = (path, options = {}) => fetch(`${base}${path}`, { ...options, headers: { ...options.headers, cookie: cookieA }, signal: AbortSignal.timeout(90_000) });
  const b = (path, options = {}) => fetch(`${base}${path}`, { ...options, headers: { ...options.headers, cookie: cookieB }, signal: AbortSignal.timeout(90_000) });
  const first = await a("/", { redirect: "manual" });
  assert.equal(first.status, 302);
  const cwd = new URL(first.headers.get("location"), base).searchParams.get("cwd");
  assert.match(cwd, /^\/home\/node\/pi-cwd\/\d{8}$/);
  assert.equal((await b("/", { redirect: "manual" })).status, 302);
  assert.equal((await (await a("/api/hosted-usage")).json()).limit, 100);
  const accessDb = new DatabaseSync(dbPath);
  accessDb.prepare("INSERT INTO account_access VALUES (?, ?)").run(accountA, "expanded");
  assert.equal((await (await a("/api/hosted-usage")).json()).limit, null);
  assert.equal((await (await b("/api/hosted-usage")).json()).limit, 100);
  accessDb.prepare("UPDATE account_access SET policy = ? WHERE account = ?").run("standard", accountA);
  assert.equal((await (await a("/api/hosted-usage")).json()).limit, 100);
  accessDb.close();
  for (const request of [a, b]) assert.equal((await request("/api/cwd/validate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd }) })).status, 200);
  const upload = new FormData();
  upload.append("files", new Blob(["account A data"]), "private.txt");
  assert.equal((await a(`/api/files${cwd}?type=upload`, { method: "POST", body: upload })).status, 200);
  assert.notEqual((await b(`/api/files${cwd}/private.txt?type=read`)).status, 200);
  assert.equal((await b("/api/hosted-auth/logout", { method: "POST", headers: { origin: "https://attacker.example" } })).status, 403);
  await app.close();
  app = undefined;
  base = await start();
  assert.equal((await a("/", { redirect: "manual" })).status, 302);
  assert.equal((await a("/api/cwd/validate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd }) })).status, 200);
  assert.equal((await (await a(`/api/files${cwd}/private.txt?type=read`)).json()).content, "account A data");
  assert.equal((await a("/api/hosted-auth/logout", { method: "POST", headers: { origin: options.publicOrigin } })).status, 204);
  assert.equal((await (await a("/api/hosted-account")).json()).signedIn, false);
  assert.equal((await a(`/api/files${cwd}/private.txt?type=read`)).status, 410);
  console.log("HOSTED_ACCOUNTS_PASSED");
} finally {
  if (app) await app.close();
  for (const account of [accountA, accountB]) for (const kind of ["home"]) {
    try { execFileSync("docker", ["volume", "rm", `piweb-account-${account}-${kind}`], { stdio: "ignore" }); } catch {}
  }
  rmSync(dir, { recursive: true, force: true });
}
