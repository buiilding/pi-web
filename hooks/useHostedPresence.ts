"use client";

import { useEffect } from "react";

/** Keep a hosted visitor's worker alive while this tab can send heartbeats. */
export function useHostedPresence() {
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const heartbeat = () => {
      void fetch("/api/hosted-presence", { method: "POST", cache: "no-store", signal: controller.signal })
        .then((response) => { if (!stopped && response.status === 410) window.location.reload(); })
        .catch(() => {});
    };
    const onVisible = () => { if (document.visibilityState === "visible") heartbeat(); };
    const discover = () => {
      void fetch("/api/hosted-presence", { cache: "no-store", signal: controller.signal })
        .then((response) => {
          if (!stopped && response.status === 410) { window.location.reload(); return null; }
          if (!response.ok) throw new Error("Unable to check hosted presence");
          return response.json();
        })
        .then((data: { enabled?: boolean } | null) => {
          if (stopped || !data?.enabled) return;
          heartbeat();
          timer = setInterval(heartbeat, 5_000);
          document.addEventListener("visibilitychange", onVisible);
        })
        .catch(() => { if (!stopped) retry = setTimeout(discover, 5_000); });
    };
    discover();
    return () => {
      stopped = true;
      controller.abort();
      if (timer) clearInterval(timer);
      if (retry) clearTimeout(retry);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
}
