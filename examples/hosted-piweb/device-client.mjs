import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connectDevice } from "./device-connector.mjs";

const origin = process.env.WINDIE_ORIGIN || "http://127.0.0.1:30149";
const url = new URL(origin);
if (url.origin !== origin || (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)))) throw new Error("WINDIE_ORIGIN must be an HTTPS origin or local HTTP origin");
const port = Number(process.env.WINDIE_PI_WEB_PORT || 30141);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid WINDIE_PI_WEB_PORT");
const dir = process.env.WINDIE_DEVICE_DATA_DIR || join(homedir(), ".pi-web");
const path = join(dir, "windie-device.json");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const localUrl = `http://127.0.0.1:${port}`;
let piWeb = null;
try { await fetch(localUrl, { signal: AbortSignal.timeout(1000) }); } catch {
  const entry = fileURLToPath(new URL("../../bin/pi-web.js", import.meta.url));
  piWeb = spawn(process.execPath, [entry, "--no-open", "--port", String(port), "--hostname", "127.0.0.1"], { stdio: "inherit" });
  let ready = false;
  for (let attempt = 0; attempt < 30 && piWeb.exitCode === null; attempt++) {
    try { await fetch(localUrl, { signal: AbortSignal.timeout(1000) }); ready = true; break; } catch { await delay(1000); }
  }
  if (!ready) { piWeb.kill(); throw new Error("Pi Web did not start"); }
}
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { piWeb?.kill(); process.exit(0); });
const post = async (endpoint, value) => {
  const response = await fetch(`${origin}/api/hosted-device/${endpoint}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value), signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Device ${endpoint} failed: HTTP ${response.status}`);
  return response.json();
};
let device;
if (existsSync(path)) {
  device = JSON.parse(readFileSync(path, "utf8"));
  if (device.origin !== origin) throw new Error(`Device is paired with ${device.origin}; use that origin`);
} else {
  const pending = await post("begin", { name: hostname() });
  console.log(`In WindieOS, open Connect a computer and enter this pairing code:\n${pending.pairing}`);
  while (Date.now() < pending.expires) {
    device = await post("claim", pending);
    if (device) break;
    await delay(2000);
  }
  if (!device) throw new Error("Pairing expired");
  device.origin = origin;
  writeFileSync(path, JSON.stringify(device), { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600);
  console.log("Computer paired.");
}
console.log(`Connecting Pi Web on 127.0.0.1:${port}. Keep this process running.`);
while (true) {
  const socket = connectDevice({ origin, id: device.id, token: device.token, port });
  await new Promise((resolve) => {
    socket.on("open", () => console.log("Connected."));
    socket.on("error", () => {});
    socket.on("close", resolve);
  });
  console.log("Disconnected; retrying in 5 seconds.");
  await delay(5000);
}
