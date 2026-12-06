"use strict";

const { app, BrowserWindow, dialog, shell, utilityProcess } = require("electron");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const DEV_PORT = 30141;
const PLAYWRIGHT_CDP_PORT = "9222";
const STARTUP_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 250;

if (!app.isPackaged) {
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  app.commandLine.appendSwitch("remote-debugging-port", PLAYWRIGHT_CDP_PORT);
}

let mainWindow;
let serverProcess;
let serverUrl;
let ownsServerProcess = false;
let serverLogs = "";

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      serverUrl = await startOrConnectServer();
      createWindow();
    } catch (error) {
      await dialog.showMessageBox({
        type: "error",
        title: "Pi Web could not start",
        message: "Pi Web could not start its local server.",
        detail: error instanceof Error ? error.message : String(error),
      });
      app.quit();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverUrl) createWindow();
  });

  app.on("before-quit", () => {
    if (ownsServerProcess && serverProcess) serverProcess.kill();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

async function startOrConnectServer() {
  if (!app.isPackaged) {
    const devUrl = `http://127.0.0.1:${DEV_PORT}`;
    if (await isPiWebReady(devUrl)) return devUrl;

    if (await isPortOccupied(DEV_PORT)) {
      throw new Error(
        `Port ${DEV_PORT} is already in use by another process. Stop that process or open its Pi Web server first.`,
      );
    }

    const projectRoot = path.resolve(__dirname, "../..");
    const nextBin = path.join(projectRoot, "node_modules/next/dist/bin/next");
    if (!fs.existsSync(nextBin)) {
      throw new Error("Next.js is not installed. Run npm install in the Pi Web project first.");
    }

    const child = utilityProcess.fork(nextBin, ["dev", "-H", "127.0.0.1", "-p", String(DEV_PORT)], {
      cwd: projectRoot,
      env: { ...process.env, PI_WEB_HOSTNAME: "127.0.0.1", PI_WEB_NO_OPEN: "1" },
      stdio: "pipe",
      serviceName: "Pi Web development server",
    });
    attachServerLogging(child);
    serverProcess = child;
    ownsServerProcess = true;
    await waitForServer(devUrl, child);
    return devUrl;
  }

  const runtimeDir = await preparePackagedRuntime();
  const port = await getAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const child = utilityProcess.fork(path.join(runtimeDir, "server.js"), [], {
    cwd: runtimeDir,
    env: {
      ...process.env,
      HOSTNAME: "127.0.0.1",
      PI_WEB_HOSTNAME: "127.0.0.1",
      PI_WEB_NO_OPEN: "1",
      PORT: String(port),
    },
    stdio: "pipe",
    serviceName: "Pi Web server",
  });
  attachServerLogging(child);
  serverProcess = child;
  ownsServerProcess = true;
  await waitForServer(url, child);
  return url;
}

async function preparePackagedRuntime() {
  const sourceDir = path.join(process.resourcesPath, "pi-web");
  const runtimeDir = path.join(app.getPath("userData"), "server");
  const sourceBuildId = fs.readFileSync(path.join(sourceDir, ".next-desktop/BUILD_ID"), "utf8").trim();
  let runtimeBuildId;
  try {
    runtimeBuildId = fs.readFileSync(path.join(runtimeDir, ".next-desktop/BUILD_ID"), "utf8").trim();
  } catch {
    runtimeBuildId = undefined;
  }
  const runtimeHasModules =
    fs.existsSync(path.join(runtimeDir, "node_modules/next")) ||
    fs.existsSync(path.join(runtimeDir, "server-modules/next"));

  if (runtimeBuildId !== sourceBuildId || !runtimeHasModules) {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(runtimeDir), { recursive: true });
    fs.cpSync(sourceDir, runtimeDir, { recursive: true });

    const rotatePreviewSecrets = require(path.join(runtimeDir, "bin/rotate-preview-secrets.js"));
    const rotation = rotatePreviewSecrets.rotatePreviewSecrets(path.join(runtimeDir, ".next-desktop"));
    if (!rotation.ok) {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
      throw new Error("Pi Web could not initialize its private server data.");
    }
  }

  const runtimeModulesDir = path.join(runtimeDir, "node_modules");
  if (!fs.existsSync(path.join(runtimeModulesDir, "next"))) {
    const packagedModulesDir = path.join(runtimeDir, "server-modules");
    if (!fs.existsSync(packagedModulesDir)) {
      throw new Error("The bundled Pi Web server dependencies are missing.");
    }
    fs.renameSync(packagedModulesDir, runtimeModulesDir);
  }

  return runtimeDir;
}

function attachServerLogging(child) {
  const capture = (chunk, stream) => {
    const text = chunk.toString();
    serverLogs = `${serverLogs}${text}`.slice(-8_000);
    stream.write(`[Pi Web] ${text}`);
  };
  child.stdout?.on("data", (chunk) => capture(chunk, process.stdout));
  child.stderr?.on("data", (chunk) => capture(chunk, process.stderr));
}

function waitForServer(url, child) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      clearTimeout(timeout);
      child.removeListener("exit", handleExit);
      if (error) reject(error);
      else resolve();
    };
    const handleExit = (code, signal) => {
      const cause = `Pi Web's server exited before it was ready (${signal || `code ${code}`}).`;
      const details = serverLogs.trim();
      finish(new Error(details ? `${cause}\n\n${details}` : cause));
    };
    const check = async () => {
      if (settled) return;
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
        await response.arrayBuffer();
        if (response.status < 500) finish();
      } catch {
        if (Date.now() >= deadline) {
          finish(new Error("Pi Web's server did not become ready in time."));
        }
      }
    };
    const timer = setInterval(check, POLL_INTERVAL_MS);
    const timeout = setTimeout(() => finish(new Error("Pi Web's server did not become ready in time.")), STARTUP_TIMEOUT_MS);
    child.once("exit", handleExit);
    void check();
  });
}

async function isPiWebReady(url) {
  try {
    const response = await fetch(`${url}/api/agent/running`, { signal: AbortSignal.timeout(1_000) });
    if (!response.ok) return false;
    const body = await response.json();
    return Boolean(body && typeof body === "object" && Array.isArray(body.runningSessionIds));
  } catch {
    return false;
  }
}

function isPortOccupied(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

function getAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not select a local port for Pi Web.")));
        return;
      }
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 800,
    minHeight: 600,
    title: "WindieOS",
    backgroundColor: "#1a1a1a",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const appOrigin = new URL(serverUrl).origin;
  configureNotificationPermissions(appOrigin);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url, appOrigin);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== appOrigin) {
      event.preventDefault();
      openExternal(url, appOrigin);
    }
  });
  mainWindow.on("closed", () => {
    mainWindow = undefined;
  });
  void mainWindow.loadURL(serverUrl);
}

function configureNotificationPermissions(appOrigin) {
  const appSession = mainWindow.webContents.session;
  const isTrustedAppOrigin = (rawUrl) => {
    try {
      return new URL(rawUrl).origin === appOrigin;
    } catch {
      return false;
    }
  };

  appSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    return permission === "notifications"
      && webContents === mainWindow?.webContents
      && details.isMainFrame
      && isTrustedAppOrigin(requestingOrigin);
  });

  appSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(
      permission === "notifications"
      && webContents === mainWindow?.webContents
      && details.isMainFrame
      && isTrustedAppOrigin(details.requestingUrl),
    );
  });
}

function openExternal(rawUrl, appOrigin) {
  try {
    const url = new URL(rawUrl);
    if (url.origin !== appOrigin && ["https:", "http:", "mailto:"].includes(url.protocol)) {
      void shell.openExternal(url.href);
    }
  } catch {
    // Ignore malformed and non-web URLs from page content.
  }
}
