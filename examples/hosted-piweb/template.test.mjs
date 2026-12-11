import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { startWorker, stopWorker } from "./worker.mjs";

const suffix = `${process.pid}-${Date.now()}`;
const storage = (name) => ({ name: `piweb-test-${name}-${suffix}`, home: `piweb-test-${name}-home-${suffix}` });
const template = storage("template");
const account = storage("account");
const legacy = storage("legacy");
const image = process.env.PI_WEB_FULL_WORKER_IMAGE || "pi-web-full-worker:prototype";
const models = [{ id: "model", name: "Model", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 4096, maxTokens: 1024 }];
const gateway = { port: 12345, token: "fresh-token" };
const volumes = [template.home, account.home, `${account.home}-template-state`, legacy.home];
let worker;
const run = (script) => execFileSync("docker", ["exec", worker.name, "node", "-e", script], { encoding: "utf8" });
const start = async (localPersistent, useTemplate = template) => { worker = await startWorker({ image, gateway, models, localPersistent, template: useTemplate }); };
const stop = async () => { await stopWorker(worker); worker = undefined; };

try {
  await start(template, false);
  run('const fs=require("fs");fs.mkdirSync("/home/node/.pi/agent/skills/test",{recursive:true});fs.mkdirSync("/home/node/.pi/agent/sessions",{recursive:true});fs.writeFileSync("/home/node/.pi/agent/skills/test/SKILL.md","---\\nname: test\\ndescription: A test skill\\n---\\n\\nInstructions");fs.writeFileSync("/home/node/.pi/agent/auth.json","secret");fs.writeFileSync("/home/node/.pi/agent/mcp-auth.json","secret");fs.writeFileSync("/home/node/.pi/agent/sessions/private","private");fs.writeFileSync("/home/node/.pi/agent/mcp.json",JSON.stringify({mcpServers:{fixture:{command:"node",args:["server.js"]}}}));fs.writeFileSync("/home/node/.pi/agent/settings.json",JSON.stringify({steeringMode:"all"}));fs.writeFileSync("/home/node/default.txt","first");');
  run('const fs=require("fs");fs.mkdirSync("/home/node/.npm/_cacache",{recursive:true});fs.writeFileSync("/home/node/.npm/_cacache/large","");fs.truncateSync("/home/node/.npm/_cacache/large",300*1024*1024);fs.mkdirSync("/home/node/.npm/_npx",{recursive:true});fs.writeFileSync("/home/node/.npm/_npx/keep","runtime");');
  await stop();
  await start(false);
  assert.equal(run('const fs=require("fs");process.stdout.write(fs.readFileSync("/home/node/default.txt"))'), "first");
  assert.equal(run('const fs=require("fs");process.stdout.write(String(fs.existsSync("/home/node/.pi/agent/auth.json")||fs.existsSync("/home/node/.pi/agent/mcp-auth.json")||fs.existsSync("/home/node/.pi/agent/sessions/private")))'), "false");
  assert.equal(run('const fs=require("fs");process.stdout.write(String(fs.existsSync("/home/node/.npm/_cacache"))+":"+fs.readFileSync("/home/node/.npm/_npx/keep"))'), "false:runtime");
  const auth = { authorization: `Basic ${Buffer.from(`pi:${worker.password}`).toString("base64")}` };
  const defaultDir = await fetch(`http://127.0.0.1:${worker.port}/api/default-cwd`, { method: "POST", headers: auth });
  assert.equal(defaultDir.status, 200);
  const { cwd } = await defaultDir.json();
  assert.match(cwd, /^\/home\/node\/pi-cwd\/\d{8}$/);
  const validate = await fetch(`http://127.0.0.1:${worker.port}/api/cwd/validate`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ cwd }) });
  assert.equal(validate.status, 200, await validate.text());
  const skills = await fetch(`http://127.0.0.1:${worker.port}/api/skills?cwd=${encodeURIComponent(cwd)}`, { headers: auth });
  assert.equal(skills.status, 200);
  assert.match(await skills.text(), /A test skill/);
  const mcp = await fetch(`http://127.0.0.1:${worker.port}/api/mcp`, { headers: auth });
  assert.equal(mcp.status, 200);
  assert.match(await mcp.text(), /fixture/);
  assert.equal(run('const fs=require("fs");const s=JSON.parse(fs.readFileSync("/home/node/.pi/agent/settings.json"));const m=JSON.parse(fs.readFileSync("/home/node/.pi/agent/models.json"));process.stdout.write([s.steeringMode,s.defaultProvider,m.providers["pi-web-hosted"].apiKey].join(","))'), "all,pi-web-hosted,fresh-token");
  await stop();
  await start(account);
  assert.equal(run('process.stdout.write(require("fs").readFileSync("/home/node/default.txt"))'), "first");
  run('require("fs").writeFileSync("/home/node/default.txt","account edit")');
  await stop();
  await start(template, false);
  run('require("fs").writeFileSync("/home/node/default.txt","second")');
  await stop();
  await start(account);
  assert.equal(run('process.stdout.write(require("fs").readFileSync("/home/node/default.txt"))'), "account edit");
  await stop();
  await start(false);
  assert.equal(run('process.stdout.write(require("fs").readFileSync("/home/node/default.txt"))'), "second");
  await stop();
  await start(legacy, false);
  run('require("fs").writeFileSync("/home/node/default.txt","legacy edit")');
  await stop();
  await start(legacy);
  assert.equal(run('process.stdout.write(require("fs").readFileSync("/home/node/default.txt"))'), "legacy edit");
  await stop();
  console.log("HOSTED_TEMPLATE_PASSED");
} finally {
  if (worker) await stopWorker(worker);
  for (const volume of volumes) {
    try { execFileSync("docker", ["volume", "rm", volume], { stdio: "ignore" }); } catch {}
  }
}
