import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { OAuth2Client } from "google-auth-library";

const SESSION_AGE = 30 * 24 * 60 * 60;
const FLOW_AGE = 10 * 60 * 1000;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const random = () => randomBytes(32).toString("base64url");

/** Google login and server-owned browser sessions for the hosted router. */
export function createAccounts({ clientId, clientSecret, publicOrigin, databasePath } = {}) {
  if (!clientId && !clientSecret && !publicOrigin) return null;
  if (!clientId || !clientSecret || !publicOrigin) throw new Error("Set PI_WEB_GOOGLE_CLIENT_ID, PI_WEB_GOOGLE_CLIENT_SECRET and PI_WEB_PUBLIC_ORIGIN together");
  const origin = new URL(publicOrigin);
  if (origin.origin !== publicOrigin || (origin.protocol !== "https:" && !(origin.protocol === "http:" && ["localhost", "127.0.0.1"].includes(origin.hostname)))) throw new Error("PI_WEB_PUBLIC_ORIGIN must be an HTTPS origin or local HTTP origin");
  const secure = origin.protocol === "https:" ? "; Secure" : "";
  const redirectUri = `${publicOrigin}/api/hosted-auth/callback`;
  const oauth = new OAuth2Client(clientId, clientSecret, redirectUri);
  const dir = join(homedir(), ".pi-web");
  if (!databasePath) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dbPath = databasePath || join(dir, "hosted-accounts.sqlite");
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ":memory:") chmodSync(dbPath, 0o600);
  db.exec("CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL)");
  db.exec("CREATE TABLE IF NOT EXISTS account_profiles (account TEXT PRIMARY KEY, display_name TEXT)");
  db.exec("CREATE TABLE IF NOT EXISTS account_access (account TEXT PRIMARY KEY, policy TEXT NOT NULL)");
  const pending = new Map();
  const cookie = (name, value, age) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;

  function account(session) {
    if (!session || !/^[A-Za-z0-9_-]{43}$/.test(session)) return null;
    const row = db.prepare("SELECT account FROM sessions WHERE token_hash = ? AND expires > ?").get(hash(session), Date.now());
    return row?.account ?? null;
  }

  function access(accountId) {
    const row = db.prepare("SELECT policy FROM account_access WHERE account = ?").get(accountId);
    return row?.policy ?? "standard";
  }

  async function handle(req, res, url, parts) {
    const get = (name) => parts.find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
    if (url.pathname === "/api/hosted-account" && req.method === "GET") {
      const id = account(get("windie_account"));
      const profile = id ? db.prepare("SELECT display_name FROM account_profiles WHERE account = ?").get(id) : null;
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify({ enabled: true, signedIn: Boolean(id), displayName: profile?.display_name || null, signInUrl: `${publicOrigin}/api/hosted-auth/google` }));
      return true;
    }
    if (url.pathname === "/api/hosted-auth/google" && req.method === "GET") {
      for (const [key, flow] of pending) if (flow.expires < Date.now()) pending.delete(key);
      const state = random();
      const nonce = random();
      const verifier = random();
      pending.set(state, { nonce, verifier, expires: Date.now() + FLOW_AGE });
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const location = oauth.generateAuthUrl({ scope: ["openid", "profile"], state, nonce, code_challenge_method: "S256", code_challenge: challenge, ...(url.searchParams.get("switch") === "1" ? { prompt: "select_account" } : {}) });
      res.writeHead(302, { Location: location, "Set-Cookie": cookie("windie_oauth", state, 600), "Cache-Control": "no-store" }).end();
      return true;
    }
    if (url.pathname === "/api/hosted-auth/callback" && req.method === "GET") {
      const state = url.searchParams.get("state") || "";
      const stateCookie = get("windie_oauth") || "";
      const flow = pending.get(state);
      pending.delete(state);
      if (!flow || flow.expires < Date.now() || !stateCookie || !timingSafeEqual(Buffer.from(hash(state)), Buffer.from(hash(stateCookie)))) {
        res.writeHead(400, { "Cache-Control": "no-store" }).end("Sign-in expired. Please try again."); return true;
      }
      const code = url.searchParams.get("code");
      if (!code) { res.writeHead(400).end("Sign-in was cancelled."); return true; }
      try {
        const { tokens } = await oauth.getToken({ code, codeVerifier: flow.verifier, redirect_uri: redirectUri });
        if (!tokens.id_token) throw new Error("Missing ID token");
        const ticket = await oauth.verifyIdToken({ idToken: tokens.id_token, audience: clientId });
        const identity = ticket.getPayload();
        if (!identity?.sub || identity.nonce !== flow.nonce) throw new Error("Invalid identity");
        const session = random();
        db.prepare("DELETE FROM sessions WHERE expires <= ?").run(Date.now());
        const accountId = hash(`google:${identity.sub}`);
        const displayName = typeof identity.name === "string" ? identity.name.trim().slice(0, 120) : null;
        db.prepare("INSERT INTO account_profiles (account, display_name) VALUES (?, ?) ON CONFLICT(account) DO UPDATE SET display_name = excluded.display_name").run(accountId, displayName || null);
        db.prepare("INSERT INTO sessions (token_hash, account, expires) VALUES (?, ?, ?)").run(hash(session), accountId, Date.now() + SESSION_AGE * 1000);
        const previousSession = get("windie_account");
        if (previousSession) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash(previousSession));
        res.writeHead(303, { Location: "/", "Set-Cookie": [cookie("windie_account", session, SESSION_AGE), cookie("windie_oauth", "", 0), cookie("pi_web_visitor", "", 0), cookie("windie_device", "", 0), `windie_workspace=cloud; Path=/; SameSite=Lax${secure}`], "Cache-Control": "no-store" }).end();
      } catch (error) {
        console.error("Google sign-in failed:", error instanceof Error ? error.message : error);
        res.writeHead(400, { "Cache-Control": "no-store" }).end("Sign-in failed. Please try again.");
      }
      return true;
    }
    if (url.pathname === "/api/hosted-auth/logout" && req.method === "POST") {
      if (req.headers.origin !== publicOrigin) { res.writeHead(403).end(); return true; }
      const session = get("windie_account");
      if (session) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash(session));
      res.writeHead(204, { "Set-Cookie": [cookie("windie_account", "", 0), cookie("pi_web_visitor", "", 0), cookie("windie_device", "", 0), `windie_workspace=cloud; Path=/; SameSite=Lax${secure}`], "Cache-Control": "no-store" }).end();
      return true;
    }
    return false;
  }
  return { account, access, handle, close: () => db.close() };
}
