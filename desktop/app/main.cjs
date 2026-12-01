"use strict";

const { app, BrowserWindow, dialog, ipcMain, shell, utilityProcess } = require("electron");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { BrowserTabs } = require("./browser-tabs.cjs");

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
let browserTabs;
let browserIpcRegistered = false;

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
    title: "Pi Web",
    backgroundColor: "#1a1a1a",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });
  browserTabs?.attachWindow(mainWindow);

  const appOrigin = new URL(serverUrl).origin;
  registerBrowserIpc(appOrigin);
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
    browserTabs?.destroyAll();
    browserTabs?.attachWindow(null);
    mainWindow = undefined;
  });
  void mainWindow.loadURL(serverUrl);
}

function registerBrowserIpc(appOrigin) {
  if (browserIpcRegistered) return;
  browserIpcRegistered = true;

  const assertTrustedRenderer = (event) => {
    let senderOrigin;
    try {
      senderOrigin = new URL(event.senderFrame?.url ?? "").origin;
    } catch {
      senderOrigin = "";
    }
    if (!mainWindow || event.sender !== mainWindow.webContents || senderOrigin !== appOrigin) {
      throw new Error("Browser controls are only available to the Pi Web window.");
    }
  };

  ipcMain.handle("pi-web-browser:set-bounds", async (event, bounds) => {
    assertTrustedRenderer(event);
    if (bounds == null) {
      browserTabs?.setBounds(null);
      return;
    }
    if (!isBrowserBounds(bounds)) throw new Error("Invalid browser pane bounds.");

    const [contentWidth, contentHeight] = mainWindow.getContentSize();
    const x = Math.max(0, Math.min(contentWidth, Math.floor(bounds.x)));
    const y = Math.max(0, Math.min(contentHeight, Math.floor(bounds.y)));
    const width = Math.max(0, Math.min(contentWidth - x, Math.floor(bounds.width)));
    const height = Math.max(0, Math.min(contentHeight - y, Math.floor(bounds.height)));
    const browserBounds = { x, y, width, height };
    if (width <= 0 || height <= 0) {
      browserTabs?.setBounds(browserBounds);
      return;
    }
    await ensureBrowserTabs().setBounds(browserBounds);
  });

  ipcMain.handle("pi-web-browser:get-state", (event) => {
    assertTrustedRenderer(event);
    return browserTabs?.state() ?? emptyBrowserState();
  });

  ipcMain.handle("pi-web-browser:navigate", async (event, address) => {
    assertTrustedRenderer(event);
    const url = normalizeBrowserAddress(address);
    const tabs = ensureBrowserTabs();
    await tabs.ready;
    const tabId = tabs.activeId() ?? tabs.create("about:blank");
    await tabs.navigate(tabId, url);
  });

  ipcMain.handle("pi-web-browser:new-tab", async (event) => {
    assertTrustedRenderer(event);
    const tabs = ensureBrowserTabs();
    await tabs.ready;
    tabs.create("https://www.google.com/");
    return tabs.state();
  });

  ipcMain.handle("pi-web-browser:select-tab", (event, tabId) => {
    assertTrustedRenderer(event);
    browserTabs?.activate(tabId);
    return browserTabs?.state() ?? emptyBrowserState();
  });

  ipcMain.handle("pi-web-browser:close-tab", (event, tabId) => {
    assertTrustedRenderer(event);
    browserTabs?.close(tabId);
    return browserTabs?.state() ?? emptyBrowserState();
  });

  ipcMain.handle("pi-web-browser:back", (event) => {
    assertTrustedRenderer(event);
    const tabs = ensureBrowserTabs();
    tabs.back(tabs.activeId());
  });

  ipcMain.handle("pi-web-browser:forward", (event) => {
    assertTrustedRenderer(event);
    const tabs = ensureBrowserTabs();
    tabs.forward(tabs.activeId());
  });

  ipcMain.handle("pi-web-browser:reload", (event) => {
    assertTrustedRenderer(event);
    const tabs = ensureBrowserTabs();
    tabs.reload(tabs.activeId());
  });

  ipcMain.handle("pi-web-browser:install-extension", async (event) => {
    assertTrustedRenderer(event);
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Load unpacked extension",
      buttonLabel: "Load extension",
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return ensureBrowserTabs().state();
    const tabs = ensureBrowserTabs();
    await tabs.ready;
    await tabs.installExtension(result.filePaths[0]);
    return tabs.state();
  });

  ipcMain.handle("pi-web-browser:remove-extension", (event, extensionId) => {
    assertTrustedRenderer(event);
    if (typeof extensionId !== "string" || extensionId.length > 128) throw new Error("Invalid extension id.");
    browserTabs?.removeExtension(extensionId);
    return browserTabs?.state() ?? emptyBrowserState();
  });

  ipcMain.handle("pi-web-browser:open-extension", async (event, extensionId, anchor) => {
    assertTrustedRenderer(event);
    if (typeof extensionId !== "string" || extensionId.length > 128 || !isBrowserBounds(anchor)) {
      throw new Error("Invalid extension action.");
    }
    const tabs = ensureBrowserTabs();
    await tabs.ready;
    tabs.openExtension(extensionId, {
      x: Math.floor(anchor.x),
      y: Math.floor(anchor.y),
      width: Math.floor(anchor.width),
      height: Math.floor(anchor.height),
    });
  });
}

function ensureBrowserTabs() {
  if (!browserTabs) {
    browserTabs = new BrowserTabs(mainWindow, (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("pi-web-browser:state", state);
    });
  }
  return browserTabs;
}

function emptyBrowserState() {
  return { tabs: [], extensions: [], activeTabId: "", url: "", title: "", loading: false, canGoBack: false, canGoForward: false };
}

function isBrowserBounds(bounds) {
  return bounds && typeof bounds === "object" &&
    [bounds.x, bounds.y, bounds.width, bounds.height].every((value) => Number.isFinite(value));
}

function isHttpUrl(rawUrl) {
  try {
    return ["http:", "https:"].includes(new URL(rawUrl).protocol);
  } catch {
    return false;
  }
}

function normalizeBrowserAddress(rawAddress) {
  const address = typeof rawAddress === "string" ? rawAddress.trim() : "";
  if (!address) throw new Error("Enter a web address or search phrase.");

  let candidate = address;
  if (/^[a-z][a-z\d+.-]*:/i.test(address) && !/^https?:/i.test(address)) {
    throw new Error("Only web addresses starting with http:// or https:// are supported.");
  }
  if (!/^https?:\/\//i.test(address)) {
    const looksLikeHost = !/\s/.test(address) &&
      /^(localhost|(?:[\w-]+\.)+[a-z\d-]{2,}|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#].*)?$/i.test(address);
    candidate = looksLikeHost
      ? `https://${address}`
      : `https://www.google.com/search?q=${encodeURIComponent(address)}`;
  }

  const url = new URL(candidate);
  if (!isHttpUrl(url.href)) throw new Error("Only web addresses starting with http:// or https:// are supported.");
  return url.href;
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
