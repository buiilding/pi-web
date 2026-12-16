"use client";

import { useEffect, useRef, useState } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import { SidebarMenu, type SidebarMenuAnchor, type SidebarMenuItem } from "./SidebarMenu";

type Usage = { used: number; limit: number | null; resetsAt: number | null };
type Account = { enabled: boolean; signedIn: boolean; displayName: string | null; signInUrl: string };

/** Show the hosted account and Windie usage below the sidebar controls. */
export function HostedUsage() {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [anchor, setAnchor] = useState<SidebarMenuAnchor | null>(null);
  const [error, setError] = useState("");
  const buttonRef = useRef<HTMLButtonElement>(null);
  const isMobile = useIsMobile();

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    const refresh = () => {
      void fetch("/api/hosted-usage", { cache: "no-store", signal: controller.signal })
        .then((response) => response.ok ? response.json() as Promise<Usage> : null)
        .then((value) => { if (value) setUsage(value); })
        .catch(() => {});
    };
    void fetch("/api/hosted-presence", { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<{ enabled: boolean }> : null)
      .then((value) => {
        if (!value?.enabled || controller.signal.aborted) return;
        void fetch("/api/hosted-account", { cache: "no-store", signal: controller.signal })
          .then((response) => response.ok ? response.json() as Promise<Account> : null)
          .then(setAccount).catch(() => {});
        refresh();
        timer = setInterval(refresh, 5_000);
      }).catch(() => {});
    return () => { controller.abort(); if (timer) clearInterval(timer); };
  }, []);

  if (!usage) return null;
  const progress = usage.limit === null ? 0 : Math.min(1, usage.used / usage.limit);
  const color = progress >= 1 ? "var(--danger)" : progress >= 0.8 ? "var(--warning)" : "var(--text-muted)";
  const reset = usage.resetsAt ? ` Resets ${new Date(usage.resetsAt).toLocaleString()}.` : "";
  const name = account?.signedIn ? account.displayName || "Google account" : "Guest";
  const initials = account?.signedIn && account.displayName
    ? account.displayName.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]).join("").toUpperCase()
    : account?.signedIn ? "G" : "?";
  const avatar = <span aria-hidden="true" style={{ width: 32, height: 32, borderRadius: "50%", background: "var(--bg-hover)", display: "grid", placeItems: "center", flexShrink: 0, color: "var(--text)", fontSize: 12 }}>{initials}</span>;
  const items: SidebarMenuItem[] = account?.signedIn ? [
    { type: "custom", id: "account", content: <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px" }}>{avatar}<div style={{ minWidth: 0 }}><div style={{ color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis" }}>{name}</div><div style={{ color: "var(--text-muted)" }}>Personal account</div></div></div> },
    { type: "separator", id: "account-separator" },
    { type: "item", id: "switch", label: "Switch account", onSelect: () => {
      const url = new URL(account.signInUrl);
      url.searchParams.set("switch", "1");
      try { sessionStorage.removeItem("windie-tab-workspace"); } catch {}
      window.location.assign(url.href);
    } },
    { type: "separator", id: "logout-separator" },
    { type: "item", id: "logout", label: "Log out", onSelect: () => {
      void fetch("/api/hosted-auth/logout", { method: "POST" }).then((response) => {
        if (!response.ok) throw new Error("Unable to log out");
        try { sessionStorage.removeItem("windie-tab-workspace"); } catch {}
        window.location.assign(window.location.origin);
      }).catch(() => setError("Unable to log out. Try again."));
    } },
  ] : [];

  return <div style={{ borderTop: "1px solid var(--border)", padding: "8px 12px", flexShrink: 0 }}>
    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
      {account?.signedIn ? <button ref={buttonRef} type="button" aria-label={`Account: ${name}`} aria-haspopup="menu" aria-expanded={anchor !== null}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setAnchor(anchor ? null : { kind: "rect", rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }, align: "start" });
        }}
        style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0, textAlign: "left", padding: "4px 0", background: "none", border: 0, color: "var(--text)", cursor: "pointer" }}>
        {avatar}<span style={{ display: "grid", minWidth: 0, gap: 2 }}><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12 }}>{name}</span><span style={{ color: "var(--text-muted)", fontSize: 11 }}>Personal account</span></span>
      </button> : <div style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0 }}>
        {avatar}<span style={{ display: "grid", gap: 2, fontSize: 12, color: "var(--text)" }}>{name}{account?.enabled && <a href={account.signInUrl} style={{ fontSize: 11, color: "var(--text-muted)" }}>Sign in with Google</a>}</span>
      </div>}
      <div role="status" aria-label={usage.limit === null ? "Windie usage: Unlimited" : `Windie usage: ${usage.used} of ${usage.limit} requests.${reset}`} style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 6, color: "var(--text-muted)", fontSize: 11 }}>
        <span>{usage.limit === null ? "Unlimited" : `${usage.used} / ${usage.limit}`}</span>
        {usage.limit !== null && <svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true" style={{ transform: "rotate(-90deg)" }}>
          <circle cx="10" cy="10" r="8" fill="none" stroke="var(--border)" strokeWidth="2.5" />
          <circle cx="10" cy="10" r="8" fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" pathLength="100" strokeDasharray={`${progress * 100} 100`} />
        </svg>}
      </div>
    </div>
    {error && <div role="alert" style={{ color: "var(--danger)", fontSize: 11 }}>{error}</div>}
    <SidebarMenu open={anchor !== null} anchor={anchor} sheet={isMobile} ariaLabel="Account" items={items} cancelLabel="Cancel" onClose={() => setAnchor(null)} returnFocusTo={buttonRef.current} width={240} />
  </div>;
}
