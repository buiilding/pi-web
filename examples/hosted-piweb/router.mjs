import { createServer, request as httpRequest } from "node:http";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { startWorker, stopWorker } from "./worker.mjs";
import { createAccounts } from "./accounts.mjs";
import { createDeviceBridge } from "./device-bridge.mjs";
import { createDevicePairing } from "./device-pairing.mjs";
import { createDeviceDownload } from "./device-download.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const gateway = await jiti.import("../../lib/hosted-model-gateway.ts");
const runtimes = await jiti.import("../../lib/hosted-model-runtime.ts");
const { hostedUsageStore } = await jiti.import("../../lib/hosted-usage.ts");
const { hostedAccessPolicy } = await jiti.import("../../lib/hosted-access.ts");
const { createWebSessionToken } = await jiti.import("../../lib/web-auth.ts");
const COOKIE = "pi_web_visitor";
const USAGE_COOKIE = "pi_web_usage";
const ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DEFAULT_IMAGE = "pi-web-full-worker:prototype";
const PRESENCE_TIMEOUT_MS = 15_000;

export function createHostedRouter({ image = DEFAULT_IMAGE, prepareVisitor, startHostedWorker = startWorker, stopHostedWorker = stopWorker, localPersistent = false, accounts = null, template = false, devices = null, publicOrigin = null } = {}) {
  const visitors = new Map();
  const creating = new Map();
  const stopping = new Map();
  const token = () => randomBytes(32).toString("base64url");
  const localId = token();
  const download = devices && createDeviceDownload(image, publicOrigin);

  async function ensureVisitor(id, usageId, storage, access) {
    if (stopping.has(id)) await stopping.get(id);
    const current = visitors.get(id);
    if (current) return current;
    const pending = creating.get(id);
    if (pending) return pending;
    if (visitors.size + creating.size >= 4) throw new Error("Visitor capacity is full");
    const creation = (async () => {
      const startedAt = performance.now();
      await prepareVisitor?.(id, runtimes);
      const key = await gateway.registerHostedGateway(id, usageId, access);
      try {
        const available = await runtimes.getHostedAvailableModels(id, access().hostModels);
        const agentDir = getAgentDir();
        const settings = SettingsManager.create(agentDir, agentDir);
        const preferred = available.find((model) => model.provider === settings.getDefaultProvider() && model.id === settings.getDefaultModel());
        const ordered = preferred ? [preferred, ...available.filter((model) => model !== preferred)] : available;
        const models = ordered.map((model) => ({
          id: gateway.hostedModelId(model.provider, model.id), name: `${model.provider} / ${model.name}`,
          reasoning: model.reasoning, input: model.input, cost: model.cost,
          contextWindow: model.contextWindow, maxTokens: model.maxTokens, thinkingLevelMap: model.thinkingLevelMap,
        }));
        const workerStartedAt = performance.now();
        const worker = await startHostedWorker({ gateway: key, models, image, localPersistent: storage, template });
        const readyAt = performance.now();
        console.log(`${new Date().toISOString()} hosted router startup ${JSON.stringify({ gateway_models_ms: Math.round(workerStartedAt - startedAt), worker_ms: Math.round(readyAt - workerStartedAt), total_ms: Math.round(readyAt - startedAt) })}`);
        const record = { worker, gateway: key, usageId, session: createWebSessionToken(worker.password), lastHeartbeat: Date.now() };
        visitors.set(id, record);
        return record;
      } catch (error) {
        gateway.unregisterHostedGateway(key.token);
        await runtimes.removeHostedModelRuntime(id);
        throw error;
      }
    })();
    creating.set(id, creation);
    try { return await creation; } finally { creating.delete(id); }
  }

  async function removeVisitor(id) {
    const record = visitors.get(id);
    if (!record) return;
    visitors.delete(id);
    const stop = (async () => {
      gateway.unregisterHostedGateway(record.gateway.token);
      await stopHostedWorker(record.worker);
      await runtimes.removeHostedModelRuntime(id);
    })();
    stopping.set(id, stop);
    try { await stop; } finally { stopping.delete(id); }
  }

  const timer = setInterval(() => {
    for (const [id, record] of visitors) {
      if (Date.now() - record.lastHeartbeat >= PRESENCE_TIMEOUT_MS) void removeVisitor(id).catch(console.error);
    }
  }, 1_000);
  timer.unref();

  const server = createServer((req, res) => {
    const requestStartedAt = performance.now();
    void (async () => {
      const parts = (req.headers.cookie ?? "").split(";").map((part) => part.trim());
      const supplied = parts.find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
      const suppliedUsage = parts.find((part) => part.startsWith(`${USAGE_COOKIE}=`))?.slice(USAGE_COOKIE.length + 1);
      const url = new URL(req.url ?? "/", "http://localhost");
      if (download && req.method === "GET" && (url.pathname === "/connect" || url.pathname === "/connect/mac.tar.gz")) {
        return download(res, url.pathname);
      }
      if (accounts && await accounts.handle(req, res, url, parts)) return;
      if (!accounts && url.pathname === "/api/hosted-account" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify({ enabled: false, signedIn: false }));
        return;
      }
      const accountCookie = parts.find((part) => part.startsWith("windie_account="))?.slice("windie_account=".length);
      const accountId = accounts?.account(accountCookie);
      const accountKey = accountId ? `account-${accountId}` : null;
      if (devices && url.pathname.startsWith("/api/hosted-device/")) {
        const json = (status, body) => res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
        if (url.pathname === "/api/hosted-device/begin" && req.method === "POST") {
          let body = "";
          for await (const chunk of req) { body += chunk; if (body.length > 2048) return json(413, { error: "Request too large" }); }
          try { return json(200, devices.begin(JSON.parse(body).name)); } catch { return json(400, { error: "Invalid request" }); }
        }
        if (url.pathname === "/api/hosted-device/claim" && req.method === "POST") {
          let body = "";
          for await (const chunk of req) { body += chunk; if (body.length > 2048) return json(413, { error: "Request too large" }); }
          try { const value = JSON.parse(body); return json(200, devices.claim(value.pairing, value.claim)); } catch { return json(400, { error: "Invalid request" }); }
        }
        if (!accountId) return json(401, { error: "Sign in required" });
        if (req.method === "GET" && url.pathname === "/api/hosted-device/list") return json(200, { devices: devices.list(accountId).map((device) => ({ ...device, online: bridge.online(device.id) })), selected: parts.find((part) => part.startsWith("windie_device="))?.slice("windie_device=".length) || null });
        if (req.method === "POST" && req.headers.origin === publicOrigin) {
          let body = "";
          for await (const chunk of req) { body += chunk; if (body.length > 2048) return json(413, { error: "Request too large" }); }
          let value;
          try { value = JSON.parse(body); } catch { return json(400, { error: "Invalid request" }); }
          if (url.pathname === "/api/hosted-device/approve") return json(devices.approve(value.pairing, accountId) ? 200 : 400, {});
          if (url.pathname === "/api/hosted-device/select") {
            if (value.id !== null && !devices.get(accountId, value.id)) return json(404, { error: "Computer not found" });
            const secure = publicOrigin?.startsWith("https:") ? "; Secure" : "";
            res.setHeader("Set-Cookie", [`windie_device=${value.id || ""}; Path=/; HttpOnly; SameSite=Lax${secure}${value.id ? "" : "; Max-Age=0"}`, `windie_workspace=${value.id || "cloud"}; Path=/; SameSite=Lax${secure}`]);
            return json(200, {});
          }
          if (url.pathname === "/api/hosted-device/revoke") {
            if (!devices.revoke(accountId, value.id)) return json(404, {});
            bridge.disconnect(value.id);
            return json(200, {});
          }
        }
        return json(403, { error: "Forbidden" });
      }
      const selectedDevice = parts.find((part) => part.startsWith("windie_device="))?.slice("windie_device=".length);
      if (devices && selectedDevice && !accountId) { res.writeHead(401, { "Cache-Control": "no-store" }).end("Sign in to access this computer"); return; }
      if (devices && accountId && url.pathname.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers["x-windie-workspace"] !== (selectedDevice || "cloud")) {
        res.writeHead(409, { "Cache-Control": "no-store", "X-Windie-Workspace-Conflict": "1" }).end("Workspace changed in another tab. Reload before continuing.");
        return;
      }
      if (devices && accountId && selectedDevice) {
        const device = devices.get(accountId, selectedDevice);
        if (!device) { res.writeHead(403).end("Computer not found"); return; }
        if (req.headers["sec-fetch-site"] === "cross-site" || (req.headers.origin && req.headers.origin !== publicOrigin)) { res.writeHead(403).end("Forbidden"); return; }
        if (url.pathname === "/api/hosted-presence" && req.method === "GET") { res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify({ enabled: true })); return; }
        if (url.pathname === "/api/hosted-presence" && req.method === "POST") { res.writeHead(204, { "Cache-Control": "no-store" }).end(); return; }
        if (url.pathname === "/api/hosted-usage" && req.method === "GET") {
          const { requestLimit } = hostedAccessPolicy(accounts.access(accountId));
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(hostedUsageStore().read(accountKey, Date.now(), requestLimit)));
          return;
        }
        if (!bridge.forward(device, req, res)) {
          if (req.method === "GET" && url.pathname === "/") {
            res.writeHead(503, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(`<!doctype html><title>Computer offline</title><main><h1>Computer offline</h1><p>Your selected computer is disconnected. Reconnect it to continue.</p><button id="cloud">Switch to cloud workspace</button></main><script>document.getElementById('cloud').onclick=async()=>{const r=await fetch('/api/hosted-device/select',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:null})});if(r.ok){try{sessionStorage.setItem('windie-tab-workspace','cloud')}catch{}location.assign('/')}};</script>`);
          } else res.writeHead(503, { "Cache-Control": "no-store" }).end("Computer is offline");
        }
        return;
      }
      const access = () => hostedAccessPolicy(accountId ? accounts.access(accountId) : "standard");
      if (url.pathname === "/api/hosted-presence" && req.method === "POST") {
        const current = accountKey ? visitors.get(accountKey) : supplied && ID_PATTERN.test(supplied) ? visitors.get(supplied) : undefined;
        if (!current) { res.writeHead(410).end(); return; }
        current.lastHeartbeat = Date.now();
        res.writeHead(204, { "Cache-Control": "no-store" }).end();
        return;
      }
      const known = accountKey ? visitors.has(accountKey) || creating.has(accountKey) : supplied && ID_PATTERN.test(supplied) && (visitors.has(supplied) || creating.has(supplied));
      // Background polls from an expired tab must not silently create a new worker.
      if (!known && (req.method !== "GET" || url.pathname !== "/")) {
        res.writeHead(410, { "Cache-Control": "no-store" }).end();
        return;
      }
      const id = accountKey || (localPersistent ? localId : known ? supplied : token());
      const usageId = accountKey || (suppliedUsage && ID_PATTERN.test(suppliedUsage) ? suppliedUsage : token());
      const storage = accountId ? { name: `piweb-full-account-${accountId.slice(0, 32)}`, home: `piweb-account-${accountId}-home` } : localPersistent;
      const record = await ensureVisitor(id, usageId, storage, access);
      const newCookies = [];
      if (!accountKey && !known) newCookies.push(`${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax`);
      if (!accountKey && suppliedUsage !== record.usageId) newCookies.push(`${USAGE_COOKIE}=${record.usageId}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`);
      if (newCookies.length) res.setHeader("Set-Cookie", newCookies);
      if (url.pathname === "/api/hosted-usage" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        const { requestLimit } = access();
        res.end(JSON.stringify(hostedUsageStore().read(record.usageId, Date.now(), requestLimit)));
        return;
      }
      if (req.method === "GET" && url.pathname === "/" && !url.search) {
        const directoryStartedAt = performance.now();
        const response = await fetch(`http://127.0.0.1:${record.worker.port}/api/default-cwd`, {
          method: "POST", headers: { cookie: `pi_web_session=${record.session}` }, signal: AbortSignal.timeout(10_000),
        });
        const result = await response.json();
        if (!response.ok || typeof result.cwd !== "string") throw new Error("Unable to create the default directory");
        console.log(`${new Date().toISOString()} hosted initial request ${JSON.stringify({ default_directory_ms: Math.round(performance.now() - directoryStartedAt), total_ms: Math.round(performance.now() - requestStartedAt) })}`);
        res.writeHead(302, { Location: `/?cwd=${encodeURIComponent(result.cwd)}`, "Cache-Control": "no-store" }).end();
        return;
      }
      const forwarded = parts.filter((part) => !part.startsWith("pi_web_session=") && !part.startsWith("windie_account=") && !part.startsWith("windie_oauth=") && !part.startsWith(`${COOKIE}=`) && !part.startsWith(`${USAGE_COOKIE}=`));
      forwarded.push(`pi_web_session=${record.session}`);
      const headers = { ...req.headers, cookie: forwarded.join("; ") };
      delete headers.authorization;
      delete headers["x-forwarded-host"];
      delete headers["x-forwarded-proto"];
      delete headers["x-forwarded-for"];
      const upstream = httpRequest({ hostname: "127.0.0.1", port: record.worker.port, path: req.url, method: req.method, headers }, (response) => {
        const responseHeaders = { ...response.headers };
        const cookies = responseHeaders["set-cookie"]?.filter((value) => !["pi_web_session=", "windie_account=", "windie_oauth=", `${COOKIE}=`, `${USAGE_COOKIE}=`].some((prefix) => value.startsWith(prefix)));
        if (cookies?.length) responseHeaders["set-cookie"] = cookies;
        else delete responseHeaders["set-cookie"];
        if (newCookies.length) responseHeaders["set-cookie"] = [...(responseHeaders["set-cookie"] ?? []), ...newCookies];
        res.writeHead(response.statusCode ?? 502, responseHeaders);
        response.pipe(res);
      });
      upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      res.on("close", () => { upstream.destroy(); });
      req.pipe(upstream);
    })().catch((error) => {
      if (!res.headersSent) res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    });
  });

  const bridge = devices ? createDeviceBridge(server, devices, (req) => {
    if (req.headers.origin !== publicOrigin) return null;
    const parts = (req.headers.cookie ?? "").split(";").map((part) => part.trim());
    const accountCookie = parts.find((part) => part.startsWith("windie_account="))?.slice("windie_account=".length);
    const id = parts.find((part) => part.startsWith("windie_device="))?.slice("windie_device=".length);
    const account = accounts?.account(accountCookie);
    return account && id ? devices.get(account, id) : null;
  }) : null;
  return {
    server,
    async close() {
      clearInterval(timer);
      bridge?.close();
      server.closeAllConnections();
      if (server.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await Promise.allSettled([...creating.values()]);
      await Promise.all([...visitors.keys()].map(removeVisitor));
      await Promise.allSettled([...stopping.values()]);
      accounts?.close();
      devices?.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const templateStorage = { name: "piweb-full-template", home: "piweb-template-home" };
  const preparingTemplate = process.argv.includes("--template");
  const localPersistent = preparingTemplate ? templateStorage : process.argv.includes("--local-persistent")
    ? { name: "piweb-full-local-persistent", home: "piweb-local-home" }
    : false;
  const accounts = createAccounts({ clientId: process.env.PI_WEB_GOOGLE_CLIENT_ID, clientSecret: process.env.PI_WEB_GOOGLE_CLIENT_SECRET, publicOrigin: process.env.PI_WEB_PUBLIC_ORIGIN });
  if (accounts && localPersistent) throw new Error("Google accounts cannot be combined with --local-persistent");
  const template = !preparingTemplate && process.env.PI_WEB_USE_TEMPLATE === "1" ? templateStorage : false;
  let devices = null;
  if (process.env.PI_WEB_DEVICE_PREVIEW === "1") {
    if (!accounts) throw new Error("Device preview requires Google account configuration");
    const dir = join(homedir(), ".pi-web");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const deviceDatabase = join(dir, "hosted-devices.sqlite");
    devices = createDevicePairing(deviceDatabase);
    chmodSync(deviceDatabase, 0o600);
  }
  const app = createHostedRouter({ image: process.env.PI_WEB_FULL_WORKER_IMAGE || DEFAULT_IMAGE, localPersistent, accounts, template, devices, publicOrigin: process.env.PI_WEB_PUBLIC_ORIGIN });
  const port = Number(process.env.PI_WEB_HOSTED_PORT || 30142);
  app.server.listen(port, "127.0.0.1", () => console.log(`Hosted Pi Web prototype: http://127.0.0.1:${port}`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void app.close().finally(() => process.exit(0)); });
}
