import { createServer, request as httpRequest } from "node:http";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { startWorker, stopWorker } from "./worker.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const gateway = await jiti.import("../../lib/hosted-model-gateway.ts");
const runtimes = await jiti.import("../../lib/hosted-model-runtime.ts");
const { createWebSessionToken } = await jiti.import("../../lib/web-auth.ts");
const COOKIE = "pi_web_visitor";
const ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DEFAULT_IMAGE = "pi-web-full-worker:prototype";
const IDLE_MS = 10 * 60_000;

export function createHostedRouter({ image = DEFAULT_IMAGE, prepareVisitor } = {}) {
  const visitors = new Map();
  const creating = new Map();
  const token = () => randomBytes(32).toString("base64url");

  async function ensureVisitor(id) {
    const current = visitors.get(id);
    if (current) { current.lastActive = Date.now(); return current; }
    const pending = creating.get(id);
    if (pending) return pending;
    if (visitors.size + creating.size >= 4) throw new Error("Visitor capacity is full");
    const creation = (async () => {
      await prepareVisitor?.(id, runtimes);
      const key = await gateway.registerHostedGateway(id);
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
        const worker = await startWorker({ gateway: key, models, image });
        const record = { worker, gateway: key, session: createWebSessionToken(worker.password), lastActive: Date.now(), activeRequests: 0 };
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
    await stopWorker(record.worker);
    await runtimes.removeHostedModelRuntime(id);
  }

  const timer = setInterval(() => {
    for (const [id, record] of visitors) {
      if (record.activeRequests === 0 && Date.now() - record.lastActive >= IDLE_MS) void removeVisitor(id);
    }
  }, 30_000);
  timer.unref();

  const server = createServer((req, res) => {
    void (async () => {
      const parts = (req.headers.cookie ?? "").split(";").map((part) => part.trim());
      const supplied = parts.find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
      const known = supplied && ID_PATTERN.test(supplied) && (visitors.has(supplied) || creating.has(supplied));
      const id = known ? supplied : token();
      const record = await ensureVisitor(id);
      if (!known) res.setHeader("Set-Cookie", `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax`);
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && url.pathname === "/" && !url.search) {
        res.writeHead(302, { Location: "/?cwd=%2Fworkspace", "Cache-Control": "no-store" }).end();
        return;
      }
      const forwarded = parts.filter((part) => !part.startsWith("pi_web_session=") && !part.startsWith(`${COOKIE}=`));
      forwarded.push(`pi_web_session=${record.session}`);
      const headers = { ...req.headers, cookie: forwarded.join("; ") };
      delete headers.authorization;
      delete headers["x-forwarded-host"];
      delete headers["x-forwarded-proto"];
      delete headers["x-forwarded-for"];
      record.activeRequests++;
      let released = false;
      const release = () => { if (!released) { released = true; record.activeRequests--; record.lastActive = Date.now(); } };
      const upstream = httpRequest({ hostname: "127.0.0.1", port: record.worker.port, path: req.url, method: req.method, headers }, (response) => {
        const responseHeaders = { ...response.headers };
        const cookies = responseHeaders["set-cookie"]?.filter((value) => !value.startsWith("pi_web_session="));
        if (cookies?.length) responseHeaders["set-cookie"] = cookies;
        else delete responseHeaders["set-cookie"];
        if (!known) responseHeaders["set-cookie"] = [...(responseHeaders["set-cookie"] ?? []), `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax`];
        res.writeHead(response.statusCode ?? 502, responseHeaders);
        response.pipe(res);
      });
      upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); release(); });
      res.on("close", () => { upstream.destroy(); release(); });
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
