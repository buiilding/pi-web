import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";

const run = promisify(execFile);
const installer = readFileSync(new URL("./connect-mac.sh", import.meta.url), "utf8");

/** Read the prebuilt Mac package once per router, without starting a user workspace. */
export function createDeviceDownload(image, origin) {
  let pending;
  async function load() {
    const { stdout } = await run("docker", ["run", "--rm", "--network", "none", "--entrypoint", "cat", image, "/app/windie-mac.tar.gz"],
      { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
    const digest = createHash("sha256").update(stdout).digest("hex");
    const script = installer.replace("__WINDIE_ORIGIN__", origin).replace("__WINDIE_SHA256__", digest);
    return { script, archive: stdout };
  }
  return async (res, path) => {
    pending ??= load().catch((error) => { pending = undefined; throw error; });
    try {
      const { script, archive } = await pending;
      const shell = path === "/connect";
      res.writeHead(200, { "Content-Type": shell ? "text/plain; charset=utf-8" : "application/gzip", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(shell ? script : archive);
    } catch (error) {
      console.error("Mac connector unavailable", error.message);
      res.writeHead(503, { "Content-Type": "text/plain" }).end("Connector unavailable. Rebuild the worker image.");
    }
  };
}
