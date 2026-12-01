"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useI18n } from "@/hooks/useI18n";

interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface BrowserState {
  tabs: BrowserTab[];
  extensions: BrowserExtension[];
  activeTabId: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

interface BrowserExtension {
  id: string;
  name: string;
  version: string;
}

interface BrowserTab {
  id: string;
  url: string;
  title: string;
  loading: boolean;
}

interface DesktopBrowserBridge {
  setBounds(bounds: BrowserBounds | null): Promise<void>;
  getState(): Promise<BrowserState>;
  navigate(address: string): Promise<void>;
  newTab(): Promise<BrowserState>;
  selectTab(tabId: string): Promise<BrowserState>;
  closeTab(tabId: string): Promise<BrowserState>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  installExtension(): Promise<BrowserState>;
  removeExtension(extensionId: string): Promise<BrowserState>;
  openExtension(extensionId: string, anchor: BrowserBounds): Promise<void>;
  onState(listener: (state: BrowserState) => void): () => void;
}

declare global {
  interface Window {
    piWebDesktop?: { browser?: DesktopBrowserBridge };
  }
}

const EMPTY_STATE: BrowserState = {
  tabs: [],
  extensions: [],
  activeTabId: "",
  url: "",
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false,
};

export function EmbeddedBrowser({ active, onClose }: { active: boolean; onClose: () => void }) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [browserState, setBrowserState] = useState(EMPTY_STATE);
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [extensionsOpen, setExtensionsOpen] = useState(false);
  const { t } = useI18n();
  const bridge = typeof window === "undefined" ? undefined : window.piWebDesktop?.browser;

  useEffect(() => {
    const browser = window.piWebDesktop?.browser;
    if (!browser) return;
    const unsubscribe = browser.onState((state) => {
      setBrowserState(state);
      if (state.url) setAddress(state.url);
    });
    void browser.getState().then((state) => {
      setBrowserState(state);
      if (state.url) setAddress(state.url);
    }).catch(() => setError(t("browser.connectionFailed")));
    return () => {
      unsubscribe();
      void browser.setBounds(null);
    };
  }, [t]);

  const syncBounds = useCallback(() => {
    const element = contentRef.current;
    const browser = window.piWebDesktop?.browser;
    if (!browser || !active || !element) {
      if (browser) void browser.setBounds(null);
      return;
    }
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      void browser.setBounds(null);
      return;
    }
    void browser.setBounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
  }, [active]);

  useLayoutEffect(() => {
    syncBounds();
    const element = contentRef.current;
    if (!element) return;
    const observer = new ResizeObserver(syncBounds);
    observer.observe(element);
    window.addEventListener("resize", syncBounds);
    window.addEventListener("scroll", syncBounds, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncBounds);
      window.removeEventListener("scroll", syncBounds, true);
      void window.piWebDesktop?.browser?.setBounds(null);
    };
  }, [syncBounds]);

  const navigate = async (rawAddress: string) => {
    const browser = window.piWebDesktop?.browser;
    if (!browser) {
      setError(t("browser.notAvailable"));
      return;
    }
    setError(null);
    try {
      await browser.navigate(rawAddress);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("browser.openFailed"));
    }
  };

  const submitAddress = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void navigate(address);
  };

  const installExtension = async () => {
    try {
      setError(null);
      const state = await bridge?.installExtension();
      if (state) setBrowserState(state);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("browser.openFailed"));
    }
  };

  const openExtension = (extension: BrowserExtension, button: HTMLButtonElement) => {
    const rect = button.getBoundingClientRect();
    void bridge?.openExtension(extension.id, { x: rect.left, y: rect.top, width: rect.width, height: rect.height });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", position: "relative", width: "100%", height: "100%", minHeight: 0 }}>
      {extensionsOpen && (
        <div role="menu" aria-label={t("browser.extensions")} style={{ position: "absolute", zIndex: 10, top: 48, right: 50, width: 270, maxWidth: "calc(100% - 16px)", padding: 8, border: "1px solid var(--border)", borderRadius: 10, background: "var(--bg-panel)", boxShadow: "0 8px 28px rgba(0,0,0,.18)" }}>
          {browserState.extensions.length === 0 ? <div style={{ padding: 8, color: "var(--text-muted)", fontSize: 12 }}>{t("browser.noExtensions")}</div> : null}
          {browserState.extensions.map((extension) => (
            <div key={extension.id} style={{ display: "flex", gap: 6, alignItems: "center", padding: "3px 2px" }}>
              <button type="button" role="menuitem" onClick={(event) => openExtension(extension, event.currentTarget)} title={`${extension.name} ${extension.version}`} style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", padding: "7px 8px", border: 0, borderRadius: 6, background: "transparent", color: "var(--text)", textAlign: "left", font: "inherit", fontSize: 12, cursor: "pointer" }}>{extension.name}</button>
              <button type="button" onClick={async () => { const state = await bridge?.removeExtension(extension.id); if (state) setBrowserState(state); }} title={t("browser.removeExtension")} aria-label={`${t("browser.removeExtension")}: ${extension.name}`} style={{ width: 28, height: 28, border: 0, borderRadius: 5, background: "transparent", color: "var(--text-muted)", fontSize: 16, cursor: "pointer" }}>×</button>
            </div>
          ))}
          <button type="button" onClick={() => void installExtension()} style={{ width: "100%", marginTop: 5, padding: "8px", border: "1px solid var(--border)", borderRadius: 7, background: "var(--bg)", color: "var(--text)", font: "inherit", fontSize: 12, textAlign: "left", cursor: "pointer" }}>{t("browser.addExtension")}</button>
        </div>
      )}
      <form
        onSubmit={submitAddress}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexShrink: 0,
          padding: "8px 10px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg)",
        }}
      >
        <button type="button" disabled={!browserState.canGoBack} onClick={() => void bridge?.back()} title={t("browser.back")} aria-label={t("browser.back")} style={iconButtonStyle(!browserState.canGoBack)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        </button>
        <button type="button" disabled={!browserState.canGoForward} onClick={() => void bridge?.forward()} title={t("browser.forward")} aria-label={t("browser.forward")} style={iconButtonStyle(!browserState.canGoForward)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
        </button>
        <button type="button" onClick={() => void bridge?.reload()} title={t("browser.reload")} aria-label={t("browser.reload")} style={iconButtonStyle(false)}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.5 9a7 7 0 0 1 12-2L20 12M4 12l2.5 5a7 7 0 0 0 12-2" /></svg>
        </button>
        <input
          type="text"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          placeholder={t("browser.address")}
          aria-label={t("browser.address")}
          spellCheck={false}
          style={{
            flex: 1,
            minWidth: 0,
            height: 34,
            padding: "0 12px",
            border: "1px solid var(--border)",
            borderRadius: 8,
            background: "var(--bg-panel)",
            color: "var(--text)",
            font: "inherit",
            fontSize: 13,
            outlineColor: "var(--accent)",
          }}
        />
        <button type="button" onClick={() => setExtensionsOpen((open) => !open)} title={t("browser.extensions")} aria-label={t("browser.extensions")} aria-expanded={extensionsOpen} style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 34, height: 34, flexShrink: 0, padding: 0, border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: "pointer" }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4a2 2 0 1 1 4 0v3h4a2 2 0 0 1 2 2v3h1a2 2 0 1 1 0 4h-1v2a2 2 0 0 1-2 2h-3v-1a2 2 0 1 0-4 0v1H7a2 2 0 0 1-2-2v-4H4a2 2 0 1 1 0-4h1V9a2 2 0 0 1 2-2h2z" /></svg>
        </button>
        <button type="button" onClick={onClose} title={t("browser.close")} aria-label={t("browser.close")} style={iconButtonStyle(false)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m18 6-12 12M6 6l12 12" /></svg>
        </button>
      </form>
      {error && (
        <div role="status" style={{ flexShrink: 0, padding: "7px 12px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)", color: "var(--text-muted)", fontSize: 12 }}>
          {error}
        </div>
      )}
      <div ref={contentRef} style={{ position: "relative", flex: 1, minHeight: 0, overflow: "hidden", background: "white" }}>
        {!browserState.url && (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#687080", fontSize: 14, pointerEvents: "none" }}>
            {browserState.loading ? t("browser.loading") : t("browser.empty")}
          </div>
        )}
      </div>
    </div>
  );
}

export function BrowserTabStrip() {
  const [browserState, setBrowserState] = useState(EMPTY_STATE);
  const { t } = useI18n();

  useEffect(() => {
    const browser = window.piWebDesktop?.browser;
    if (!browser) return;
    const unsubscribe = browser.onState(setBrowserState);
    void browser.getState().then(setBrowserState).catch(() => undefined);
    return unsubscribe;
  }, []);

  const bridge = typeof window === "undefined" ? undefined : window.piWebDesktop?.browser;

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, width: "100%", height: "100%", minWidth: 0, padding: "0 6px", overflowX: "auto", scrollbarWidth: "none" }}>
      {browserState.tabs.map((tab) => {
        const selected = tab.id === browserState.activeTabId;
        const label = tab.title || tab.url || t("browser.newTab");
        return (
          <div key={tab.id} style={{ display: "flex", alignItems: "center", minWidth: 72, maxWidth: 210, flex: "0 1 190px", height: 30, border: "1px solid var(--border)", borderRadius: 7, background: selected ? "var(--bg)" : "transparent" }}>
            <button type="button" onClick={() => void bridge?.selectTab(tab.id)} title={label} aria-label={label} aria-current={selected ? "page" : undefined} style={{ flex: 1, minWidth: 0, height: "100%", padding: "0 7px", border: 0, background: "transparent", color: selected ? "var(--text)" : "var(--text-muted)", textAlign: "left", textOverflow: "ellipsis", whiteSpace: "nowrap", overflow: "hidden", font: "inherit", fontSize: 12, cursor: "pointer" }}>
              {tab.loading ? "◌ " : ""}{label}
            </button>
            <button type="button" onClick={() => void bridge?.closeTab(tab.id)} title={t("browser.closeTab")} aria-label={`${t("browser.closeTab")}: ${label}`} style={{ width: 23, height: 23, marginRight: 2, border: 0, borderRadius: 5, background: "transparent", color: "var(--text-muted)", fontSize: 14, cursor: "pointer", flexShrink: 0 }}>×</button>
          </div>
        );
      })}
      <button type="button" onClick={() => void bridge?.newTab()} title={t("browser.newTab")} aria-label={t("browser.newTab")} style={{ width: 30, height: 30, flexShrink: 0, border: 0, borderRadius: 6, background: "transparent", color: "var(--text-muted)", fontSize: 20, cursor: "pointer" }}>+</button>
    </div>
  );
}

function iconButtonStyle(disabled: boolean): React.CSSProperties {
  return {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 32,
    height: 32,
    padding: 0,
    border: "1px solid transparent",
    borderRadius: 7,
    background: "transparent",
    color: disabled ? "var(--text-dim)" : "var(--text-muted)",
    cursor: disabled ? "default" : "pointer",
    flexShrink: 0,
  };
}
