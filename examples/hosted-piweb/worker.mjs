import { execFile as execFileCallback, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { pipeline } from "node:stream/promises";

const execFile = promisify(execFileCallback);

export async function startWorker({ gateway, models, image, localPersistent = false, template = false }) {
  const startedAt = performance.now();
  let phaseAt = startedAt;
  const timings = {};
  const finishPhase = (phase) => {
    const now = performance.now();
    timings[phase] = Math.round(now - phaseAt);
    phaseAt = now;
  };
  const network = process.env.PI_WEB_WORKER_NETWORK;
  const address = process.env.PI_WEB_GATEWAY_BIND;
  if (!network || !address) throw new Error("Set PI_WEB_WORKER_NETWORK and PI_WEB_GATEWAY_BIND");
  const name = localPersistent ? localPersistent.name : `piweb-full-${randomBytes(12).toString("hex")}`;
  const password = randomBytes(32).toString("base64url");
  const args = ["run", "--detach", "--rm", "--name", name,
    "--network", network, "--publish", "127.0.0.1::30141",
    "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=128m,uid=1000,gid=1000,mode=0700",
    ...(localPersistent
      ? ["--mount", `type=volume,src=${localPersistent.home},dst=/home/node`]
      : ["--tmpfs", "/home/node:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=0700"]),
    "--tmpfs", "/app/.next:rw,nosuid,nodev,size=64m,uid=1000,gid=1000,mode=0700",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "256", "--memory", "1536m",
    "--cpus", "2", "--env", `PI_WEB_PASSWORD=${password}`, "--env", "PI_WEB_ALLOWED_HOSTS=windieos.com,www.windieos.com", "--env", "PI_WEB_HOSTED_PROVIDER=pi-web-hosted", "--env", "PI_WEB_SKIP_VERSION_CHECK=1", image];
  let started = false;
  try {
    let initialize = !localPersistent;
    let seeded = false;
    if (template && localPersistent) {
      const inspect = async (volume) => {
        try { return JSON.parse((await execFile("docker", ["volume", "inspect", volume])).stdout)[0]; }
        catch (error) { if (error.code === 1) return null; throw error; }
      };
      const home = await inspect(localPersistent.home);
      if (!home) {
        await execFile("docker", ["volume", "create", "--label", "windie.template-init=1", localPersistent.home]);
        initialize = true;
      } else if (home?.Labels?.["windie.template-init"] === "1") {
        initialize = true;
      }
    }
    if (localPersistent) {
      await execFile("docker", ["run", "--rm", "--network", "none", "--user", "root", "--mount", `type=volume,src=${localPersistent.home},dst=/data`, "--entrypoint", "chown", image, "1000:1000", "/data"], { timeout: 60_000 });
    }
    finishPhase("storage_ms");
    await execFile("docker", args, { timeout: 60_000 });
    started = true;
    finishPhase("container_ms");
    if (template && initialize) {
      // The marker is outside the user's volumes so account edits cannot reset initialization.
      let initialized = false;
      if (localPersistent) {
        try { await execFile("docker", ["run", "--rm", "--network", "none", "--mount", `type=volume,src=${localPersistent.home}-template-state,dst=/state`, "--entrypoint", "test", image, "-f", "/state/initialized"]); initialized = true; }
        catch (error) { if (error.code !== 1) throw error; }
      }
      if (!initialized) {
        {
          const excludes = ["--exclude=./.npm/_cacache", "--exclude=./.pi/agent/auth.json", "--exclude=./.pi/agent/mcp-auth.json", "--exclude=./.pi/agent/sessions", "--exclude=./.windie-template-initialized"];
          const source = spawn("docker", ["run", "--rm", "--network", "none", "--mount", `type=volume,src=${template.home},dst=/template,readonly`, "--entrypoint", "tar", image, "-C", "/template", ...excludes, "-cf", "-", "."], { stdio: ["ignore", "pipe", "pipe"] });
          const destination = spawn("docker", ["exec", "-i", name, "tar", "-C", "/home/node", "-xf", "-"], { stdio: ["pipe", "ignore", "pipe"] });
          const wait = (child) => new Promise((resolve, reject) => {
            let stderr = "";
            child.stderr.on("data", (chunk) => { stderr += chunk; });
            child.on("error", reject);
            child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`Template copy failed: ${stderr}`)));
          });
          const results = await Promise.allSettled([pipeline(source.stdout, destination.stdin), wait(source), wait(destination)]);
          for (const result of [results[1], results[2]]) {
            if (result.status === "rejected") throw result.reason;
          }
          // tar can exit after its end marker before Docker finishes closing stdin.
          if (results[0].status === "rejected" && results[0].reason.code !== "ERR_STREAM_PREMATURE_CLOSE") throw results[0].reason;
        }
        seeded = true;
      }
    }
    finishPhase("template_ms");
    const modelConfig = { providers: { "pi-web-hosted": {
      name: "Windie", baseUrl: `http://${address}:${gateway.port}/v1`, api: "pi-messages", apiKey: gateway.token, models,
    } } };
    const settings = models[0] ? { defaultProvider: "pi-web-hosted", defaultModel: models[0].id } : {};
    const script = 'const fs=require("node:fs");let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{const v=JSON.parse(s);const dir="/home/node/.pi/agent";fs.mkdirSync(dir,{recursive:true,mode:0o700});const modelsPath=dir+"/models.json";const settingsPath=dir+"/settings.json";const read=p=>{try{return JSON.parse(fs.readFileSync(p,"utf8"))}catch(e){if(e.code==="ENOENT")return {};throw e}};const existing=read(modelsPath);existing.providers={...existing.providers,...v.models.providers};fs.writeFileSync(modelsPath,JSON.stringify(existing),{mode:0o600});if(v.seeded||!fs.existsSync(settingsPath))fs.writeFileSync(settingsPath,JSON.stringify({...v.settings,...read(settingsPath)}),{mode:0o600});for(const name of fs.readdirSync("/app/.next-seed")){if(name==="prerender-manifest.json")fs.copyFileSync("/app/.next-seed/"+name,"/app/.next/"+name);else fs.symlinkSync("/app/.next-seed/"+name,"/app/.next/"+name)}fs.mkdirSync("/app/.next/cache",{recursive:true})});';
    await new Promise((resolve, reject) => {
      const child = spawn("docker", ["exec", "-i", name, "node", "-e", script], { stdio: ["pipe", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.stdin.on("error", () => {});
      child.on("error", reject);
      child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`Worker configuration failed: ${stderr}`)));
      child.stdin.end(JSON.stringify({ models: modelConfig, settings, seeded }));
    });
    if (seeded && localPersistent) await execFile("docker", ["run", "--rm", "--network", "none", "--user", "root", "--mount", `type=volume,src=${localPersistent.home}-template-state,dst=/state`, "--entrypoint", "touch", image, "/state/initialized"]);
    finishPhase("configuration_ms");
    await execFile("docker", ["exec", "-d", "--workdir", "/app", name, "node", "bin/pi-web.js"], { timeout: 30_000 });
    const { stdout } = await execFile("docker", ["port", name, "30141/tcp"], { timeout: 30_000 });
    const match = /^127\.0\.0\.1:(\d+)\s*$/.exec(stdout);
    if (!match) throw new Error("Worker did not publish a loopback port");
    const port = Number(match[1]);
    const deadline = Date.now() + 90_000;
    while (true) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/login`, { signal: AbortSignal.timeout(2_000) });
        if (response.status < 500) break;
      } catch { /* Still starting. */ }
      if (Date.now() >= deadline) throw new Error("Pi Web worker did not become ready");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const verifyRotation = 'const fs=require("node:fs");const read=p=>JSON.parse(fs.readFileSync(p,"utf8")).preview.previewModeId;process.exit(read("/app/.next/prerender-manifest.json")===read("/app/.next-seed/prerender-manifest.json")?1:0)';
    await execFile("docker", ["exec", name, "node", "-e", verifyRotation], { timeout: 10_000 });
    finishPhase("pi_web_ready_ms");
    console.log(`${new Date().toISOString()} hosted worker startup ${JSON.stringify({ kind: localPersistent ? "persistent" : "guest", template: seeded ? "copied" : "not copied", ...timings, total_ms: Math.round(performance.now() - startedAt) })}`);
    return { name, port, password };
  } catch (error) {
    if (started) await execFile("docker", ["rm", "-f", name], { timeout: 30_000 }).catch(() => {});
    const message = (error instanceof Error ? error.message : String(error)).replaceAll(password, "[redacted]").replaceAll(gateway.token, "[redacted]");
    throw new Error(`Unable to start the Pi Web worker: ${message}`, { cause: error });
  }
}

export async function stopWorker(worker) {
  await execFile("docker", ["rm", "-f", worker.name], { timeout: 30_000 }).catch(() => {});
}
