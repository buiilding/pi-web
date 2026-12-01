"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const nextBin = path.join(root, "node_modules/next/dist/bin/next");
const tsconfigPath = path.join(root, "tsconfig.json");
const originalTsconfig = fs.readFileSync(tsconfigPath, "utf8");
let result;
try {
  result = spawnSync(process.execPath, [nextBin, "build", "--webpack"], {
    cwd: root,
    env: { ...process.env, PI_WEB_DESKTOP_BUILD: "1" },
    stdio: "inherit",
  });
} finally {
  fs.writeFileSync(tsconfigPath, originalTsconfig);
}

if (result.error) {
  console.error(`Could not start the desktop build: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
