import assert from "node:assert/strict";
import { createServer } from "node:http";
import { OAuth2Client } from "google-auth-library";
import { createAccounts } from "./accounts.mjs";

// Keep Google's network calls out of the test; the client library itself verifies real tokens.
const originalGetToken = OAuth2Client.prototype.getToken;
const originalVerify = OAuth2Client.prototype.verifyIdToken;
let nonce;
OAuth2Client.prototype.getToken = async () => ({ tokens: { id_token: "fixture" } });
OAuth2Client.prototype.verifyIdToken = async () => ({ getPayload: () => ({ sub: "fixture-google-subject", nonce }) });
const accounts = createAccounts({ clientId: "fixture.apps.googleusercontent.com", clientSecret: "fixture", publicOrigin: "http://127.0.0.1:30149", databasePath: ":memory:" });
const server = createServer((req, res) => {
  const parts = (req.headers.cookie || "").split(";").map((part) => part.trim());
  void accounts.handle(req, res, new URL(req.url, "http://127.0.0.1"), parts);
});
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/hosted-auth/google`, { redirect: "manual" });
  const location = new URL(login.headers.get("location"));
  nonce = location.searchParams.get("nonce");
  const state = location.searchParams.get("state");
  const flowCookie = login.headers.getSetCookie()[0].split(";", 1)[0];
  const callback = `${base}/api/hosted-auth/callback?code=fixture&state=${state}`;
  assert.equal((await fetch(callback, { redirect: "manual" })).status, 400);
  const retry = await fetch(`${base}/api/hosted-auth/google`, { redirect: "manual" });
  const retryUrl = new URL(retry.headers.get("location"));
  nonce = retryUrl.searchParams.get("nonce");
  const retryState = retryUrl.searchParams.get("state");
  const retryCookie = retry.headers.getSetCookie()[0].split(";", 1)[0];
  const retryCallback = `${base}/api/hosted-auth/callback?code=fixture&state=${retryState}`;
  const success = await fetch(retryCallback, { redirect: "manual", headers: { cookie: retryCookie } });
  assert.equal(success.status, 303);
  const accountCookie = success.headers.getSetCookie().find((value) => value.startsWith("windie_account="))?.split(";", 1)[0];
  assert.ok(accountCookie);
  assert.ok(success.headers.getSetCookie().some((value) => value.startsWith("windie_device=") && value.includes("Max-Age=0")));
  assert.equal((await (await fetch(`${base}/api/hosted-account`, { headers: { cookie: accountCookie } })).json()).signedIn, true);
  const logout = await fetch(`${base}/api/hosted-auth/logout`, { method: "POST", headers: { origin: "http://127.0.0.1:30149", cookie: accountCookie } });
  assert.equal(logout.status, 204);
  assert.ok(logout.headers.getSetCookie().some((value) => value.startsWith("windie_device=") && value.includes("Max-Age=0")));
  assert.equal((await fetch(retryCallback, { redirect: "manual", headers: { cookie: retryCookie } })).status, 400);
  assert.equal((await fetch(callback, { redirect: "manual", headers: { cookie: flowCookie } })).status, 400);
  const mismatched = await fetch(`${base}/api/hosted-auth/google`, { redirect: "manual" });
  const mismatchState = new URL(mismatched.headers.get("location")).searchParams.get("state");
  const mismatchCookie = mismatched.headers.getSetCookie()[0].split(";", 1)[0];
  nonce = "incorrect";
  const rejected = await fetch(`${base}/api/hosted-auth/callback?code=fixture&state=${mismatchState}`, { redirect: "manual", headers: { cookie: mismatchCookie } });
  assert.equal(rejected.status, 400);
  assert.ok(!rejected.headers.getSetCookie().some((value) => value.startsWith("windie_account=")));
  console.log("GOOGLE_LOGIN_FLOW_PASSED");
} finally {
  await new Promise((resolve) => server.close(resolve));
  accounts.close();
  OAuth2Client.prototype.getToken = originalGetToken;
  OAuth2Client.prototype.verifyIdToken = originalVerify;
}
