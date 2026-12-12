import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Context, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import { getHostedAvailableModels, getHostedProviderRuntime } from "./hosted-model-runtime";
import { toHostedModelEvent } from "./hosted-model-events";
import { hostedUsageStore } from "./hosted-usage";
import { hostedAccessPolicy, type HostedAccessPolicy } from "./hosted-access";

interface GatewayState {
  server?: Promise<{ server: Server; port: number }>;
  tokens: Map<string, { visitorId: string; usageId: string; access: () => HostedAccessPolicy }>;
}

const GATEWAY = Symbol.for("pi-web.hostedModelGateway");

function gateway(): GatewayState {
  const root = globalThis as typeof globalThis & { [GATEWAY]?: GatewayState };
  return root[GATEWAY] ??= { tokens: new Map() };
}

/** Encode the provider and model in a single gateway model ID. */
export function hostedModelId(provider: string, modelId: string): string {
  return Buffer.from(JSON.stringify([provider, modelId])).toString("base64url");
}

/** Decode a worker model ID to the provider and model it represents. */
export function parseHostedModelId(id: string): { provider: string; id: string } | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "string") {
      return { provider: value[0], id: value[1] };
    }
  } catch { /* Invalid wire identifier. */ }
  return undefined;
}

/** Allocate a gateway token for a visitor's worker and start the gateway. */
export async function registerHostedGateway(visitorId: string, usageId: string, access: () => HostedAccessPolicy = () => hostedAccessPolicy("standard")): Promise<{ token: string; port: number }> {
  const state = gateway();
  const bindAddress = process.env.PI_WEB_GATEWAY_BIND;
  if (!bindAddress || bindAddress === "0.0.0.0" || bindAddress === "::") {
    throw new Error("Set PI_WEB_GATEWAY_BIND to the Docker network gateway address");
  }
  state.server ??= new Promise((resolve, reject) => {
    const server = createServer((req, res) => { void handleRequest(req, res); });
    server.once("error", reject);
    server.listen(0, bindAddress, () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("Gateway has no TCP port"));
      server.unref();
      resolve({ server, port: address.port });
    });
  });
  const { port } = await state.server;
  const token = randomBytes(32).toString("base64url");
  state.tokens.set(token, { visitorId, usageId, access });
  return { token, port };
}

/** Revoke a worker's gateway access. */
export function unregisterHostedGateway(token: string): void {
  gateway().tokens.delete(token);
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1];
  const identity = token && gateway().tokens.get(token);
  if (!identity || req.method !== "POST" || req.url?.split("?")[0] !== "/v1/messages") {
    res.writeHead(404).end();
    return;
  }
  const { visitorId, usageId } = identity;
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > 16 * 1024 * 1024) throw new Error("Request too large");
      chunks.push(buffer);
    }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || !("model" in body) || typeof body.model !== "string" ||
        !("context" in body) || !body.context || typeof body.context !== "object") throw new Error("Invalid request");
    const decoded = parseHostedModelId(body.model);
    if (!decoded) throw new Error("Invalid model");
    const { provider, id: modelId } = decoded;
    const policy = identity.access();
    if (!(await getHostedAvailableModels(visitorId, policy.hostModels)).some((entry) => entry.provider === provider && entry.id === modelId)) {
      throw new Error("Model unavailable");
    }
    const runtime = await getHostedProviderRuntime(visitorId, provider);
    const model = (await runtime.getAvailable(provider)).find((entry) => entry.id === modelId);
    if (!model) throw new Error("Model unavailable");
    const context = body.context as Context;
    if (!Array.isArray(context.messages)) throw new Error("Invalid messages");
    const messages = await Promise.all(context.messages.map(async (message) => {
      if (message.role !== "assistant" || message.provider !== "pi-web-hosted") return message;
      const original = parseHostedModelId(message.model);
      if (!original) throw new Error("Invalid previous model");
      const previousRuntime = original.provider === provider ? runtime : await getHostedProviderRuntime(visitorId, original.provider);
      const previousModel = previousRuntime.getModel(original.provider, original.id);
      return { ...message, provider: original.provider, model: original.id, api: previousModel?.api ?? message.api };
    }));
    const options = ("options" in body && body.options && typeof body.options === "object" ? body.options : {}) as ModelsSimpleStreamOptions;
    if (!hostedUsageStore().consume(usageId, Date.now(), policy.requestLimit)) {
      const { resetsAt } = hostedUsageStore().read(usageId, Date.now(), policy.requestLimit);
      const resetMessage = resetsAt === null ? "Please try again." : `Resets at ${new Date(resetsAt).toISOString()}.`;
      res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: `Windie daily allowance exhausted. ${resetMessage}` } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    const stream = runtime.streamSimple(model, { ...context, messages }, {
      temperature: options.temperature, maxTokens: options.maxTokens, reasoning: options.reasoning,
      cacheRetention: options.cacheRetention,
      sessionId: typeof options.sessionId === "string" ? `${visitorId}:${options.sessionId}` : undefined,
      toolChoice: options.toolChoice,
      signal: abort.signal,
    });
    for await (const event of stream) {
      if (!res.write(`data: ${JSON.stringify(toHostedModelEvent(event))}\n\n`)) {
        await once(res, "drain", { signal: abort.signal });
      }
    }
    res.end();
  } catch {
    if (!res.headersSent) res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "Model request failed" } }));
    else res.destroy();
  }
}
