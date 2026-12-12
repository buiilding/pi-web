import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createAgentSessionServices, getAgentDir, ModelRuntime, resolveModelScopeWithDiagnostics, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createModelRuntimeWithExtensions } from "./model-runtime";
import type { Credential, Model, Api } from "@earendil-works/pi-ai";
import { llamaCppExtension } from "./pi-sdk-internals";
import type { HostedAccessPolicy } from "./hosted-access";

interface HostedRuntime {
  credentials: InMemoryCredentialStore;
  runtime: Promise<ModelRuntime>;
}

const HOSTED_RUNTIMES = Symbol.for("pi-web.hostedModelRuntimes");

function runtimes(): Map<string, HostedRuntime> {
  const root = globalThis as typeof globalThis & { [HOSTED_RUNTIMES]?: Map<string, HostedRuntime> };
  return root[HOSTED_RUNTIMES] ??= new Map();
}

/** Return a visitor's isolated, temporary Pi model runtime. */
export function getHostedModelRuntime(visitorId: string): Promise<ModelRuntime> {
  const entries = runtimes();
  let entry = entries.get(visitorId);
  if (!entry) {
    const credentials = new InMemoryCredentialStore();
    const runtime = ModelRuntime.create({ credentials }).then(async (modelRuntime) => {
      const agentDir = getAgentDir();
      const services = await createAgentSessionServices({
        cwd: agentDir, agentDir, modelRuntime,
        resourceLoaderOptions: { extensionFactories: [llamaCppExtension] },
      });
      return services.modelRuntime;
    });
    entry = { credentials, runtime };
    entries.set(visitorId, entry);
    void runtime.catch(() => {
      if (entries.get(visitorId)?.runtime === runtime) entries.delete(visitorId);
    });
  }
  return entry.runtime;
}

/** Select visitor credentials if present; otherwise use the host's Pi runtime. */
export async function getHostedProviderRuntime(visitorId: string, providerId: string): Promise<ModelRuntime> {
  const visitor = await getHostedModelRuntime(visitorId);
  const credential = await runtimes().get(visitorId)?.credentials.read(providerId);
  return credential ? visitor : createModelRuntimeWithExtensions();
}

/** Save a visitor's credential using Pi's credential store. */
export async function storeHostedCredential(visitorId: string, providerId: string, credential: Credential): Promise<void> {
  const runtime = await getHostedModelRuntime(visitorId);
  await runtimes().get(visitorId)!.credentials.modify(providerId, async () => credential);
  await runtime.refresh({ allowNetwork: false });
}

/** Return models available to this visitor using their credentials first. */
export async function getHostedAvailableModels(visitorId: string, hostModelsScope: HostedAccessPolicy["hostModels"] = "enabled"): Promise<readonly Model<Api>[]> {
  const visitor = await getHostedModelRuntime(visitorId);
  const host = await createModelRuntimeWithExtensions();
  const ownProviders = new Set((await visitor.listCredentials()).map((credential) => credential.providerId));
  const agentDir = getAgentDir();
  const patterns = hostModelsScope === "enabled" ? SettingsManager.create(agentDir, agentDir).getGlobalSettings().enabledModels : undefined;
  const hostModels = (await scopedHostedModels(host, patterns)).filter((model) => !ownProviders.has(model.provider));
  const visitorModels = (await visitor.getAvailable()).filter((model) => ownProviders.has(model.provider));
  return [...hostModels, ...visitorModels];
}

/** Apply the host's enabled-model scope without falling back to disabled models. */
export async function scopedHostedModels(runtime: ModelRuntime, patterns: string[] | undefined): Promise<readonly Model<Api>[]> {
  if (!patterns || patterns.length === 0) return runtime.getAvailable();
  const { scopedModels } = await resolveModelScopeWithDiagnostics(patterns, runtime);
  return scopedModels.map((entry) => entry.model);
}

/** Return the known model catalog so an existing worker can select a newly authenticated provider. */
export async function getHostedCatalogModels(visitorId: string): Promise<readonly Model<Api>[]> {
  const visitor = await getHostedModelRuntime(visitorId);
  const host = await createModelRuntimeWithExtensions();
  const models = new Map<string, Model<Api>>();
  for (const model of [...host.getModels(), ...visitor.getModels()]) {
    models.set(`${model.provider}\0${model.id}`, model);
  }
  return [...models.values()];
}

/** Remove temporary visitor credentials after the hosted visitor is removed. */
export async function removeHostedModelRuntime(visitorId: string): Promise<void> {
  const entry = runtimes().get(visitorId);
  if (!entry) return;
  runtimes().delete(visitorId);
  await (await entry.runtime).settleCredentialWrites();
}
