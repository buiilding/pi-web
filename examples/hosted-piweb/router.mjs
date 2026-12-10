import { createServer, request as httpRequest } from "node:http";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { startWorker, stopWorker } from "./worker.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const gateway = await jiti.import("../../lib/hosted-model-gateway.ts");
const runtimes = await jiti.import("../../lib/hosted-model-runtime.ts");
const { hostedUsageStore } = await jiti.import("../../lib/hosted-usage.ts");
const { createWebSessionToken } = await jiti.import("../../lib/web-auth.ts");
const COOKIE = "pi_web_visitor";
const USAGE_COOKIE = "pi_web_usage";
const ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DEFAULT_IMAGE = "pi-web-full-worker:prototype";
const PRESENCE_TIMEOUT_MS = 15_000;

export function createHostedRouter({ image = DEFAULT_IMAGE, prepareVisitor, startHostedWorker = startWorker, stopHostedWorker = stopWorker } = {}) {
  const visitors = new Map();
  const creating = new Map();
  const token = () => randomBytes(32).toString("base64url");

  async function ensureVisitor(id, usageId) {
    const current = visitors.get(id);
    if (current) return current;
    const pending = creating.get(id);
    if (pending) return pending;
    if (visitors.size + creating.size >= 4) throw new Error("Visitor capacity is full");
    const creation = (async () => {
      await prepareVisitor?.(id, runtimes);
      const key = await gateway.registerHostedGateway(id, usageId);
      try {
        const available = await runtimes.getHostedAvailableModels(id);
        const agentDir = getAgentDir();
        const settings = SettingsManager.create(agentDir, agentDir);
        const preferred = available.find((model) => model.provider === settings.getDefaultProvider() && model.id === settings.getDefaultModel());
        const ordered = preferred ? [preferred, ...available.filter((model) => model !== preferred)] : available;
        const models = ordered.map((model) => ({
          id: gateway.hostedModelId(model.provider, model.id), name: `${model.provider} / ${model.name}`,
          reasoning: model.reasoning, input: model.input, cost: model.cost,
          contextWindow: model.contextWindow, maxTokens: model.maxTokens, thinkingLevelMap: model.thinkingLevelMap,
        }));
        const worker = await startHostedWorker({ gateway: key, models, image });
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
    gateway.unregisterHostedGateway(record.gateway.token);
    await stopHostedWorker(record.worker);
    await runtimes.removeHostedModelRuntime(id);
  }

  const timer = setInterval(() => {
    for (const [id, record] of visitors) {
      if (Date.now() - record.lastHeartbeat >= PRESENCE_TIMEOUT_MS) void removeVisitor(id).catch(console.error);
    }
  }, 1_000);
  timer.unref();

  const server = createServer((req, res) => {
    void (async () => {
      const parts = (req.headers.cookie ?? "").split(";").map((part) => part.trim());
      const supplied = parts.find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
      const suppliedUsage = parts.find((part) => part.startsWith(`${USAGE_COOKIE}=`))?.slice(USAGE_COOKIE.length + 1);
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/api/hosted-presence" && req.method === "POST") {
        const current = supplied && ID_PATTERN.test(supplied) ? visitors.get(supplied) : undefined;
        if (!current) { res.writeHead(410).end(); return; }
        current.lastHeartbeat = Date.now();
        res.writeHead(204, { "Cache-Control": "no-store" }).end();
        return;
      }
      const known = supplied && ID_PATTERN.test(supplied) && (visitors.has(supplied) || creating.has(supplied));
      // Background polls from an expired tab must not silently create a new worker.
      if (!known && (req.method !== "GET" || url.pathname !== "/")) {
        res.writeHead(410, { "Cache-Control": "no-store" }).end();
        return;
      }
      const id = known ? supplied : token();
      const usageId = suppliedUsage && ID_PATTERN.test(suppliedUsage) ? suppliedUsage : token();
      const record = await ensureVisitor(id, usageId);
      const newCookies = [];
      if (!known) newCookies.push(`${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax`);
      if (suppliedUsage !== record.usageId) newCookies.push(`${USAGE_COOKIE}=${record.usageId}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`);
      if (newCookies.length) res.setHeader("Set-Cookie", newCookies);
      if (url.pathname === "/api/hosted-usage" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(hostedUsageStore().read(record.usageId)));
        return;
      }
      if (req.method === "GET" && url.pathname === "/" && !url.search) {
        res.writeHead(302, { Location: "/?cwd=%2Fworkspace", "Cache-Control": "no-store" }).end();
        return;
      }
      const forwarded = parts.filter((part) => !part.startsWith("pi_web_session=") && !part.startsWith(`${COOKIE}=`) && !part.startsWith(`${USAGE_COOKIE}=`));
      forwarded.push(`pi_web_session=${record.session}`);
      const headers = { ...req.headers, cookie: forwarded.join("; ") };
      delete headers.authorization;
      delete headers["x-forwarded-host"];
      delete headers["x-forwarded-proto"];
      delete headers["x-forwarded-for"];
      const upstream = httpRequest({ hostname: "127.0.0.1", port: record.worker.port, path: req.url, method: req.method, headers }, (response) => {
        const responseHeaders = { ...response.headers };
        const cookies = responseHeaders["set-cookie"]?.filter((value) => !value.startsWith("pi_web_session="));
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

  return {
    server,
    async close() {
      clearInterval(timer);
      server.closeAllConnections();
      if (server.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await Promise.allSettled([...creating.values()]);
      await Promise.all([...visitors.keys()].map(removeVisitor));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = createHostedRouter({ image: process.env.PI_WEB_FULL_WORKER_IMAGE || DEFAULT_IMAGE });
  const port = Number(process.env.PI_WEB_HOSTED_PORT || 30142);
  app.server.listen(port, "127.0.0.1", () => console.log(`Hosted Pi Web prototype: http://127.0.0.1:${port}`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void app.close().finally(() => process.exit(0)); });
}
