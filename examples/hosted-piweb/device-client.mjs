import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { rotatePreviewSecrets } from "../../bin/rotate-preview-secrets.js";
import { wireChildProcessLifecycle } from "../../bin/process-lifecycle.js";
import { connectDevice } from "./device-connector.mjs";

const origin = process.env.WINDIE_ORIGIN || "http://127.0.0.1:30149";
const url = new URL(origin);
if (url.origin !== origin || (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)))) throw new Error("WINDIE_ORIGIN must be an HTTPS origin or local HTTP origin");
const standalone = fileURLToPath(new URL("../../server.js", import.meta.url));
const packaged = existsSync(standalone);
let port = Number(process.env.WINDIE_PI_WEB_PORT || 30141);
if (packaged) {
  // A downloaded connector must never forward an unrelated service on 30141.
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  port = listener.address().port;
  listener.close();
  await once(listener, "close");
}
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid WINDIE_PI_WEB_PORT");
const dir = process.env.WINDIE_DEVICE_DATA_DIR || join(homedir(), ".pi-web");
const path = join(dir, "windie-device.json");
mkdirSync(dir, { recursive: true, mode: 0o700 });
async function ready() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/home`, { signal: AbortSignal.timeout(3000) });
    return response.ok && (await response.json()).home === homedir();
  } catch { return false; }
}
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
if (packaged || !(await ready())) {
  console.log("Starting WindieOS on this computer…");
  if (packaged && !rotatePreviewSecrets(fileURLToPath(new URL("../../.next", import.meta.url))).ok) {
    throw new Error("Unable to initialize the WindieOS app.");
  }
  const entry = fileURLToPath(new URL("../../bin/pi-web.js", import.meta.url));
  const piWeb = spawn(process.execPath, packaged ? [standalone] : [entry, "--no-open", "--port", String(port), "--hostname", "127.0.0.1"], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    env: { ...process.env, HOSTNAME: "127.0.0.1", PI_WEB_HOSTNAME: "127.0.0.1", PI_WEB_LAUNCHER_IPC: "1", PORT: String(port) },
  });
  wireChildProcessLifecycle(piWeb);
  const deadline = Date.now() + 60_000;
  while (!(await ready())) {
    if (Date.now() >= deadline) { piWeb.kill(); throw new Error("WindieOS did not start"); }
    await delay(300);
  }
}
console.log(`Connecting to ${origin}. Keep Terminal open. Press Control-C to disconnect.`);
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
