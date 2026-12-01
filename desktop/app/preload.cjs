"use strict";

const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("piWebDesktop", {
  browser: {
    setBounds(bounds) {
      return ipcRenderer.invoke("pi-web-browser:set-bounds", bounds);
    },
    getState() {
      return ipcRenderer.invoke("pi-web-browser:get-state");
    },
    navigate(address) {
      return ipcRenderer.invoke("pi-web-browser:navigate", address);
    },
    newTab() {
      return ipcRenderer.invoke("pi-web-browser:new-tab");
    },
    selectTab(tabId) {
      return ipcRenderer.invoke("pi-web-browser:select-tab", tabId);
    },
    closeTab(tabId) {
      return ipcRenderer.invoke("pi-web-browser:close-tab", tabId);
    },
    back() {
      return ipcRenderer.invoke("pi-web-browser:back");
    },
    forward() {
      return ipcRenderer.invoke("pi-web-browser:forward");
    },
    reload() {
      return ipcRenderer.invoke("pi-web-browser:reload");
    },
    installExtension() {
      return ipcRenderer.invoke("pi-web-browser:install-extension");
    },
    removeExtension(extensionId) {
      return ipcRenderer.invoke("pi-web-browser:remove-extension", extensionId);
    },
    openExtension(extensionId, anchor) {
      return ipcRenderer.invoke("pi-web-browser:open-extension", extensionId, anchor);
    },
    onState(callback) {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on("pi-web-browser:state", listener);
      return () => ipcRenderer.removeListener("pi-web-browser:state", listener);
    },
  },
});
