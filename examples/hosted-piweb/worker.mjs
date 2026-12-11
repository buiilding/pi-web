import { execFile as execFileCallback, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);

export async function startWorker({ gateway, models, image, localPersistent = false }) {
  const network = process.env.PI_WEB_WORKER_NETWORK;
  const address = process.env.PI_WEB_GATEWAY_BIND;
  if (!network || !address) throw new Error("Set PI_WEB_WORKER_NETWORK and PI_WEB_GATEWAY_BIND");
  const name = localPersistent ? localPersistent.name : `piweb-full-${randomBytes(12).toString("hex")}`;
  const password = randomBytes(32).toString("base64url");
  const args = ["run", "--detach", "--rm", "--name", name,
    "--network", network, "--publish", "127.0.0.1::30141",
    "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=128m,uid=1000,gid=1000,mode=0700",
    ...(localPersistent
      ? ["--mount", `type=volume,src=${localPersistent.workspace},dst=/workspace`, "--mount", `type=volume,src=${localPersistent.home},dst=/home/node`]
      : ["--tmpfs", "/workspace:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=0700", "--tmpfs", "/home/node:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=0700"]),
    "--tmpfs", "/app/.next:rw,nosuid,nodev,size=64m,uid=1000,gid=1000,mode=0700",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "256", "--memory", "1536m",
    "--cpus", "2", "--env", `PI_WEB_PASSWORD=${password}`, "--env", "PI_WEB_ALLOWED_HOSTS=windieos.com,www.windieos.com", "--env", "PI_WEB_HOSTED_PROVIDER=pi-web-hosted", "--env", "PI_WEB_SKIP_VERSION_CHECK=1", image];
  let started = false;
  try {
    if (localPersistent) {
      for (const volume of [localPersistent.workspace, localPersistent.home]) {
        await execFile("docker", ["run", "--rm", "--network", "none", "--user", "root", "--mount", `type=volume,src=${volume},dst=/data`, "--entrypoint", "chown", image, "1000:1000", "/data"], { timeout: 60_000 });
      }
    }
    await execFile("docker", args, { timeout: 60_000 });
    started = true;
    const modelConfig = { providers: { "pi-web-hosted": {
      name: "Windie", baseUrl: `http://${address}:${gateway.port}/v1`, api: "pi-messages", apiKey: gateway.token, models,
    } } };
    const settings = models[0] ? { defaultProvider: "pi-web-hosted", defaultModel: models[0].id } : {};
    const script = 'const fs=require("node:fs");let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{const v=JSON.parse(s);const dir="/home/node/.pi/agent";fs.mkdirSync(dir,{recursive:true,mode:0o700});const modelsPath=dir+"/models.json";const settingsPath=dir+"/settings.json";const read=p=>{try{return JSON.parse(fs.readFileSync(p,"utf8"))}catch(e){if(e.code==="ENOENT")return {};throw e}};const existing=read(modelsPath);existing.providers={...existing.providers,...v.models.providers};fs.writeFileSync(modelsPath,JSON.stringify(existing),{mode:0o600});if(!fs.existsSync(settingsPath))fs.writeFileSync(settingsPath,JSON.stringify(v.settings),{mode:0o600});for(const name of fs.readdirSync("/app/.next-seed")){if(name==="prerender-manifest.json")fs.copyFileSync("/app/.next-seed/"+name,"/app/.next/"+name);else fs.symlinkSync("/app/.next-seed/"+name,"/app/.next/"+name)}fs.mkdirSync("/app/.next/cache",{recursive:true})});';
    await new Promise((resolve, reject) => {
      const child = spawn("docker", ["exec", "-i", name, "node", "-e", script], { stdio: ["pipe", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.stdin.on("error", () => {});
      child.on("error", reject);
      child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`Worker configuration failed: ${stderr}`)));
      child.stdin.end(JSON.stringify({ models: modelConfig, settings }));
    });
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
