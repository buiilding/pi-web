"use strict";

// Tab-view lifecycle is ported from Open Arc's src/main/tabs.ts (MIT). The
// extension-host wiring follows Bow's src/main/extensionHost.ts (MIT), using
// its electron-chrome-extensions dependency in Pi Web's single browser session.
const { WebContentsView, session, app } = require("electron");
const { ElectronChromeExtensions } = require("electron-chrome-extensions");
const fs = require("node:fs");
const path = require("node:path");

let currentBrowserTabs = null;

const TAB_PREFERENCES = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webviewTag: false,
  spellcheck: true,
  scrollBounce: true,
};

/** Owns one WebContentsView per browser tab and activates only the selected view. */
class BrowserTabs {
  constructor(window, onState) {
    this.window = window;
    this.onState = onState;
    this.views = new Map();
    this.activeTabId = null;
    this.nextId = 1;
    this.bounds = null;
    this.browserSession = session.fromPartition("persist:pi-web-browser");
    currentBrowserTabs = this;
    this.browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    this.browserSession.setPermissionCheckHandler(() => false);
    this.extensions = ElectronChromeExtensions.fromSession(this.browserSession) ?? new ElectronChromeExtensions({
        session: this.browserSession,
        createTab: async (details) => {
          const owner = currentBrowserTabs;
          if (!owner?.window || owner.window.isDestroyed()) throw new Error("The browser window is not open.");
          const requestedUrl = typeof details.url === "string" && details.url ? details.url : "about:blank";
          const tabId = owner.create(isHttpUrl(requestedUrl) ? requestedUrl : "about:blank", details.active !== false);
          return [owner.get(tabId).webContents, owner.window];
        },
        selectTab: (contents) => {
          const owner = currentBrowserTabs;
          const tabId = owner?.findTab(contents);
          if (tabId) owner.activate(tabId);
        },
        removeTab: (contents) => {
          const owner = currentBrowserTabs;
          const tabId = owner?.findTab(contents);
          if (tabId) owner.close(tabId);
        },
      });
    this.extensionPathsFile = path.join(app.getPath("userData"), "browser-extension-paths.json");
    this.ready = this.loadSavedExtensions();
  }

  get(tabId) {
    return this.views.get(tabId);
  }

  activeId() {
    return this.activeTabId;
  }

  attachWindow(window) {
    this.window = window;
  }

  webContents(tabId) {
    const contents = this.views.get(tabId)?.webContents;
    return contents && !contents.isDestroyed() ? contents : undefined;
  }

  /** Lazily create a tab view and load its saved address. */
  ensure(tabId, url = "about:blank") {
    const existing = this.views.get(tabId);
    if (existing) return existing;
    const view = new WebContentsView({
      webPreferences: { ...TAB_PREFERENCES, session: this.browserSession },
    });
    this.register(tabId, view);
    view.webContents.loadURL(url).catch(() => undefined);
    return view;
  }

  create(url = "https://www.google.com/", activate = true) {
    const tabId = `browser-${this.nextId++}`;
    const view = this.ensure(tabId, url);
    if (activate || !this.activeTabId) this.activeTabId = tabId;
    if (tabId === this.activeTabId) this.extensions.selectTab(view.webContents);
    this.layout();
    this.emitState();
    return tabId;
  }

  activate(tabId) {
    if (!this.views.has(tabId)) return false;
    this.activeTabId = tabId;
    const contents = this.webContents(tabId);
    if (contents) this.extensions.selectTab(contents);
    this.layout();
    this.emitState();
    return true;
  }

  destroy(tabId, detach = true) {
    const view = this.views.get(tabId);
    if (!view) return;
    this.views.delete(tabId);
    this.extensions.removeTab(view.webContents);
    if (detach && !this.window.isDestroyed() && !view.webContents.isDestroyed()) {
      this.window.contentView.removeChildView(view);
    }
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  close(tabId) {
    const ids = [...this.views.keys()];
    const index = ids.indexOf(tabId);
    if (index < 0) return;
    this.destroy(tabId);
    if (this.activeTabId === tabId) this.activeTabId = ids[index + 1] ?? ids[index - 1] ?? null;
    if (this.views.size === 0) this.create();
    else {
      this.layout();
      this.emitState();
    }
  }

  destroyAll() {
    for (const tabId of [...this.views.keys()]) this.destroy(tabId, false);
    this.activeTabId = null;
  }

  async setBounds(bounds) {
    if (bounds && bounds.width > 0 && bounds.height > 0) await this.ready;
    this.bounds = bounds;
    if (bounds && bounds.width > 0 && bounds.height > 0 && !this.activeTabId) {
      this.create();
      return;
    }
    this.layout();
  }

  navigate(tabId, url) {
    return this.ensure(tabId).webContents.loadURL(url);
  }

  back(tabId) {
    const contents = this.webContents(tabId);
    if (contents?.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
  }

  forward(tabId) {
    const contents = this.webContents(tabId);
    if (contents?.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
  }

  reload(tabId) {
    this.webContents(tabId)?.reload();
  }

  state() {
    const tabs = [...this.views].map(([id, view]) => {
      const contents = view.webContents;
      return {
        id,
        url: contents.isDestroyed() ? "" : contents.getURL(),
        title: contents.isDestroyed() ? "" : contents.getTitle(),
        loading: !contents.isDestroyed() && contents.isLoading(),
      };
    });
    const activeTab = tabs.find((tab) => tab.id === this.activeTabId);
    const contents = this.webContents(this.activeTabId);
    return {
      tabs,
      extensions: this.listExtensions(),
      activeTabId: this.activeTabId ?? "",
      url: activeTab?.url ?? "",
      title: activeTab?.title ?? "",
      loading: activeTab?.loading ?? false,
      canGoBack: Boolean(contents?.navigationHistory.canGoBack()),
      canGoForward: Boolean(contents?.navigationHistory.canGoForward()),
    };
  }

  layout() {
    for (const [tabId, view] of this.views) {
      const visible = tabId === this.activeTabId && this.bounds?.width > 0 && this.bounds?.height > 0;
      if (visible) {
        view.setBounds(this.bounds);
        view.setVisible(true);
      } else {
        view.setVisible(false);
      }
    }
  }

  register(tabId, view) {
    if (!this.window || this.window.isDestroyed()) throw new Error("The browser window is not open.");
    view.setBackgroundColor("#ffffff");
    this.views.set(tabId, view);
    this.window.contentView.addChildView(view);
    view.setVisible(false);
    this.extensions.addTab(view.webContents, this.window);
    this.wire(tabId, view.webContents);
  }

  findTab(contents) {
    for (const [tabId, view] of this.views) {
      if (view.webContents === contents) return tabId;
    }
    return null;
  }

  async loadSavedExtensions() {
    let paths = [];
    try {
      const stored = JSON.parse(fs.readFileSync(this.extensionPathsFile, "utf8"));
      if (Array.isArray(stored)) paths = stored.filter((folder) => typeof folder === "string");
    } catch {
      // A missing or damaged preference file does not prevent the browser from opening.
    }
    for (const folder of paths) {
      try {
        await this.browserSession.extensions.loadExtension(folder);
      } catch (error) {
        console.error(`Could not restore browser extension from ${folder}:`, error);
      }
    }
    this.emitState();
  }

  listExtensions() {
    return this.browserSession.extensions.getAllExtensions().map((extension) => ({
      id: extension.id,
      name: extension.name,
      version: extension.version,
    }));
  }

  async installExtension(folder) {
    const loaded = await this.browserSession.extensions.loadExtension(folder);
    let paths = [];
    try {
      const stored = JSON.parse(fs.readFileSync(this.extensionPathsFile, "utf8"));
      if (Array.isArray(stored)) paths = stored.filter((entry) => typeof entry === "string");
    } catch {
      // Start a new preference list.
    }
    if (!paths.includes(folder)) paths.push(folder);
    fs.mkdirSync(path.dirname(this.extensionPathsFile), { recursive: true });
    fs.writeFileSync(this.extensionPathsFile, `${JSON.stringify(paths, null, 2)}\n`, { mode: 0o600 });
    this.emitState();
    return { id: loaded.id, name: loaded.name, version: loaded.version };
  }

  removeExtension(extensionId) {
    const extension = this.browserSession.extensions.getExtension(extensionId);
    if (!extension) return;
    this.browserSession.extensions.removeExtension(extensionId);
    let paths = [];
    try {
      const stored = JSON.parse(fs.readFileSync(this.extensionPathsFile, "utf8"));
      if (Array.isArray(stored)) paths = stored.filter((entry) => typeof entry === "string");
    } catch {
      // Keep the extension removed even if saved preferences cannot be read.
    }
    const remaining = paths.filter((folder) => path.resolve(folder) !== path.resolve(extension.path));
    fs.mkdirSync(path.dirname(this.extensionPathsFile), { recursive: true });
    fs.writeFileSync(this.extensionPathsFile, `${JSON.stringify(remaining, null, 2)}\n`, { mode: 0o600 });
    this.emitState();
  }

  openExtension(extensionId, anchor) {
    if (!this.browserSession.extensions.getExtension(extensionId)) return;
    const contents = this.webContents(this.activeTabId);
    const api = this.extensions.api?.browserAction;
    if (!api || typeof api.activateClick !== "function") {
      throw new Error("The extension toolbar is unavailable.");
    }
    api.activateClick({
      eventType: "click",
      extensionId,
      tabId: contents?.id ?? -1,
      anchorRect: anchor,
    });
  }

  wire(tabId, contents) {
    const current = () => this.views.get(tabId)?.webContents === contents;
    const sendState = () => {
      if (current() && !contents.isDestroyed()) this.emitState();
    };

    contents.on("did-navigate", sendState);
    contents.on("did-navigate-in-page", sendState);
    contents.on("did-start-loading", sendState);
    contents.on("did-stop-loading", sendState);
    contents.on("page-title-updated", sendState);
    contents.on("page-favicon-updated", sendState);
    contents.on("did-fail-load", sendState);
    contents.on("will-navigate", (event, url) => {
      if (!isHttpUrl(url) && url !== "about:blank") event.preventDefault();
    });
    contents.on("will-redirect", (event, url) => {
      if (!isHttpUrl(url) && url !== "about:blank") event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (isHttpUrl(url)) void contents.loadURL(url);
      return { action: "deny" };
    });
  }

  emitState() {
    this.onState(this.state());
  }
}

function isHttpUrl(rawUrl) {
  try {
    return ["http:", "https:"].includes(new URL(rawUrl).protocol);
  } catch {
    return false;
  }
}

module.exports = { BrowserTabs };
