"use client";

import { useEffect, useState } from "react";

type Usage = { used: number; limit: number; resetsAt: number | null };

/** Show the visitor's Windie allowance without affecting local Pi Web. */
export function HostedUsage() {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [account, setAccount] = useState<{ enabled: boolean; signedIn: boolean; signInUrl: string } | null>(null);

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
          .then((response) => response.ok ? response.json() as Promise<{ enabled: boolean; signedIn: boolean; signInUrl: string }> : null)
          .then(setAccount).catch(() => {});
        refresh();
        timer = setInterval(refresh, 5_000);
      }).catch(() => {});
    return () => { controller.abort(); if (timer) clearInterval(timer); };
  }, []);

  if (!usage) return null;
  const progress = Math.min(1, usage.used / usage.limit);
  const color = progress >= 1 ? "var(--danger)" : progress >= 0.8 ? "var(--warning)" : "var(--text-muted)";
  const reset = usage.resetsAt ? ` Resets ${new Date(usage.resetsAt).toLocaleString()}.` : "";
  return <><div role="status" aria-label={`Windie usage: ${usage.used} of ${usage.limit} requests.${reset}`} style={{ display: "flex", alignItems: "center", gap: 10, width: "calc(100% - 24px)", minWidth: 0, margin: "0 12px", padding: "12px 0", flexShrink: 0, fontSize: 12, color: "var(--text-muted)", borderBottom: "1px solid var(--border)" }}>
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" style={{ flexShrink: 0, transform: "rotate(-90deg)" }}>
      <circle cx="10" cy="10" r="8" fill="none" stroke="var(--border)" strokeWidth="2.5" />
      <circle cx="10" cy="10" r="8" fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" pathLength="100" strokeDasharray={`${progress * 100} 100`} />
    </svg>
    <span>Usage</span>
    <span style={{ marginLeft: "auto" }}>{usage.used} / {usage.limit}</span>
  </div>{account?.enabled && <div style={{ margin: "0 12px", padding: "8px 0", fontSize: 12 }}>
    {account.signedIn
      ? <button type="button" onClick={() => { void fetch("/api/hosted-auth/logout", { method: "POST" }).then((response) => { if (response.ok) window.location.assign(window.location.origin); }); }}>Sign out</button>
      : <a href={account.signInUrl}>Sign in with Google</a>}
  </div>}</>;
}
