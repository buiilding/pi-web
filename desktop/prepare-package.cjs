"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const standaloneDir = path.join(root, ".next-desktop/standalone");
const buildIdPath = path.join(standaloneDir, ".next-desktop/BUILD_ID");

if (!fs.existsSync(buildIdPath) || !fs.existsSync(path.join(standaloneDir, "server.js"))) {
  console.error("The standalone Next.js server was not produced. Run npm run build first.");
  process.exit(1);
}

fs.cpSync(path.join(root, "public"), path.join(standaloneDir, "public"), { recursive: true });
fs.cpSync(path.join(root, ".next-desktop/static"), path.join(standaloneDir, ".next-desktop/static"), { recursive: true });
fs.mkdirSync(path.join(standaloneDir, "bin"), { recursive: true });
fs.copyFileSync(
  path.join(root, "bin/rotate-preview-secrets.js"),
  path.join(standaloneDir, "bin/rotate-preview-secrets.js"),
);

const desktopNodeModules = path.join(root, "desktop/app/node_modules");
fs.rmSync(desktopNodeModules, { recursive: true, force: true });
for (const moduleName of ["electron-chrome-extensions", "debug", "ms"]) {
  fs.cpSync(path.join(root, "node_modules", moduleName), path.join(desktopNodeModules, moduleName), { recursive: true });
}

const nodeModulesDir = path.join(standaloneDir, "node_modules");
const serverModulesDir = path.join(standaloneDir, "server-modules");
if (fs.existsSync(nodeModulesDir)) {
  fs.rmSync(serverModulesDir, { recursive: true, force: true });
  fs.renameSync(nodeModulesDir, serverModulesDir);
} else if (!fs.existsSync(serverModulesDir)) {
  console.error("The standalone Next.js dependencies were not produced.");
  process.exit(1);
}
