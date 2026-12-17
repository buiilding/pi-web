"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useIsMobile } from "@/hooks/useIsMobile";
import { copyText } from "@/lib/clipboard";
import { openStackedDialog } from "@/lib/stacked-dialog";
import { SidebarMenu, type SidebarMenuAnchor, type SidebarMenuItem } from "./SidebarMenu";
import styles from "./WorkspaceSelector.module.css";

type Workspace = "cloud" | "desktop" | "macbook";
type Dialog = "connect" | "manage" | null;
type Device = { id: string; name: string; online: boolean };
type DeviceList = { devices: Device[]; selected: string | null };

const examples: Record<Workspace, { name: string; detail: string }> = {
  cloud: { name: "Cloud workspace", detail: "Hosted by WindieOS" },
  desktop: { name: "Peter’s Desktop", detail: "Online · Windows" },
  macbook: { name: "MacBook Air", detail: "Offline · macOS" },
};

function MacConnectorCommand() {
  const command = `curl -fsS ${window.location.origin}/connect | sh`;
  const [label, setLabel] = useState("Copy");
  return <>
    <p>Run this command in Terminal on the Mac you want to connect. Keep Terminal open while you use it.</p>
    <div className={styles.command}>
      <code>{command}</code>
      <button type="button" aria-live="polite" onClick={() => {
        void copyText(command).then(() => setLabel("Copied"), () => setLabel("Select and copy manually"));
      }}>{label}</button>
    </div>
  </>;
}

/** Switch between the hosted workspace and computers paired with this account. */
export function WorkspaceSelector() {
  const [selected, setSelected] = useState<Workspace>("cloud");
  const [anchor, setAnchor] = useState<SidebarMenuAnchor | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [added, setAdded] = useState(true);
  const [realDevices, setRealDevices] = useState<DeviceList | null>(null);
  const [signInRequired, setSignInRequired] = useState(false);
  const [pairingCode, setPairingCode] = useState("");
  const [notice, setNotice] = useState("");
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => { void fetch("/api/hosted-device/list", { cache: "no-store", signal: controller.signal })
      .then((response) => { if (response.status === 401) setSignInRequired(true); return response.ok ? response.json() as Promise<DeviceList> : null; })
      .then((value) => { if (value) setRealDevices(value); }).catch(() => {}); };
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!dialog) return;
    return openStackedDialog(document, dialogRef.current, () => setDialog(null));
  }, [dialog]);

  const selectReal = (id: string | null) => {
    void fetch("/api/hosted-device/select", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) })
      .then((response) => { if (!response.ok) throw new Error("Unable to switch workspace"); try { sessionStorage.setItem("windie-tab-workspace", id || "cloud"); } catch {} window.location.assign(window.location.origin); })
      .catch(() => setNotice("Unable to switch workspace."));
  };

  const items: SidebarMenuItem[] = signInRequired ? [
    { type: "item", id: "cloud", label: "Cloud workspace", checked: true, onSelect: () => {} },
    { type: "separator", id: "separator" },
    { type: "item", id: "connect", label: "Connect a computer", onSelect: () => setDialog("connect") },
  ] : realDevices ? [
    { type: "item", id: "cloud", label: "Cloud workspace", checked: realDevices.selected === null, onSelect: () => selectReal(null) },
    ...realDevices.devices.map((device): SidebarMenuItem => ({ type: "item", id: device.id, label: device.name, note: device.online ? "Online" : "Offline", checked: realDevices.selected === device.id, onSelect: () => selectReal(device.id) })),
    { type: "separator", id: "separator" },
    { type: "item", id: "connect", label: "Connect a computer", onSelect: () => { setNotice(""); setDialog("connect"); } },
    { type: "item", id: "manage", label: "Manage computers", onSelect: () => { setNotice(""); setDialog("manage"); } },
  ] : [
    ...(["cloud", ...(added ? ["desktop", "macbook"] : [])] as Workspace[]).map((id): SidebarMenuItem => ({
      type: "item", id, label: examples[id].name, note: id === "cloud" ? undefined : `${id === "desktop" ? "Online" : "Offline"} · Example`, checked: selected === id, onSelect: () => setSelected(id),
    })),
    { type: "separator", id: "separator" },
    { type: "item", id: "connect", label: "Connect a computer", onSelect: () => setDialog("connect") },
    { type: "item", id: "manage", label: "Manage computers", onSelect: () => setDialog("manage") },
  ];

  const selector = <div className="workspace-selector">
    <button ref={buttonRef} type="button" className="workspace-selector-button" aria-haspopup="menu" aria-expanded={anchor !== null}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        setAnchor(anchor ? null : { kind: "rect", rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }, align: "start" });
      }}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={selected === "cloud" ? "M20 17.5H6a4 4 0 0 1-.4-8A6.5 6.5 0 0 1 18 8a4.8 4.8 0 0 1 2 9.5Z" : "M4 4h16v12H4z M8 20h8 M12 16v4"} /></svg>
      <span className="workspace-selector-label">{realDevices ? realDevices.devices.find((device) => device.id === realDevices.selected)?.name || "Cloud workspace" : examples[selected].name}</span>
      <svg className="workspace-selector-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    </button>
    <SidebarMenu open={anchor !== null} anchor={anchor} sheet={isMobile} ariaLabel="Workspaces" title="Workspaces" items={items} cancelLabel="Cancel" onClose={() => setAnchor(null)} returnFocusTo={buttonRef.current} width={280} />
  </div>;

  return <>
    {selected === "cloud" ? selector : createPortal(<div className="workspace-preview">
      <aside className="workspace-preview-sidebar">
        <div className="workspace-preview-brand">WindieOS</div>
        {selector}
        <div className="workspace-preview-sidebar-body"><p className="workspace-preview-kicker">EXAMPLE WORKSPACE</p><p>No conversations yet</p><p className="workspace-preview-files">FILES</p><p>No files to display</p></div>
        <div className="workspace-preview-sidebar-footer">Models &nbsp;&nbsp; Skills &nbsp;&nbsp; Settings</div>
      </aside>
      <main className="workspace-preview-main">
        <div className="workspace-preview-banner">Design preview · This example is not connected to a computer</div>
        <div className="workspace-preview-center"><h1>{examples[selected].name}</h1>
          <p>{selected === "macbook" ? "This computer is offline. Reconnect it to continue working." : "This is an example of a connected computer workspace."}</p>
          <div className="workspace-preview-composer"><span>Message…</span><button type="button" disabled>Send</button></div>
          <div className="workspace-preview-indicator">▣ &nbsp;{examples[selected].name} · {selected === "macbook" ? "Offline" : "Online"} <span>· Example</span></div>
        </div>
      </main>
    </div>, document.body)}
    {dialog && createPortal(<div className="workspace-dialog-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setDialog(null); }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="workspace-dialog-title" tabIndex={-1} className="workspace-dialog">
        <div className="workspace-dialog-heading"><h2 id="workspace-dialog-title">{dialog === "connect" ? "Connect a computer" : "Manage computers"}</h2><button type="button" onClick={() => setDialog(null)} aria-label="Close">×</button></div>
        {signInRequired ? <p>Sign in to your WindieOS account to connect a computer.</p> : realDevices && dialog === "connect" ? <>
          <MacConnectorCommand />
          <form onSubmit={(event) => {
            event.preventDefault();
            void fetch("/api/hosted-device/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pairing: pairingCode.trim() }) })
              .then((response) => { if (!response.ok) throw new Error(); setNotice("Approved. Choose your Mac from Workspaces when it comes online."); setPairingCode(""); })
              .catch(() => setNotice("Could not approve this code. Check it and try again."));
          }}>
            <label htmlFor="workspace-pair-code">Pairing code</label>
            <input id="workspace-pair-code" value={pairingCode} placeholder="Paste the code from Terminal" onChange={(event) => setPairingCode(event.target.value)} className="workspace-pair-input" autoComplete="off" autoCapitalize="none" spellCheck={false} required />
            <p className={styles.access}>Approving lets this account access files and run commands on your Mac. Only enter a code from your own Mac.</p>
            <button type="submit" className="workspace-dialog-action" disabled={!pairingCode.trim()}>Approve computer</button>
          </form>
          {notice && <p role="status">{notice}</p>}
        </> : realDevices && dialog === "manage" ? <>
          <p>Your connected computers.</p>
          {realDevices.devices.length === 0 && <p>No computers connected yet.</p>}
          {realDevices.devices.map((device) => <div className="workspace-dialog-device" key={device.id}><strong>{device.name}</strong><span>{device.online ? "Online" : "Offline"}</span><button type="button" className="workspace-dialog-action" onClick={() => {
            void fetch("/api/hosted-device/revoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: device.id }) })
              .then((response) => { if (!response.ok) throw new Error(); if (realDevices.selected === device.id) { selectReal(null); return; } setRealDevices({ ...realDevices, devices: realDevices.devices.filter((item) => item.id !== device.id) }); })
              .catch(() => setNotice("Could not disconnect this computer."));
          }}>Disconnect</button></div>)}
          {notice && <p role="status">{notice}</p>}
        </> : dialog === "connect" ? <>
          <p>Access your computer’s files and projects from anywhere.</p>
          <div className="workspace-dialog-illustration"><span>▣</span><span className="workspace-dialog-line">────────</span><span>▯</span><strong>Your computer, accessible from anywhere.</strong></div>
          <ol className="workspace-dialog-steps"><li><strong>Install WindieOS Connector</strong><p>Install it on the computer you want to access.</p><div className="workspace-dialog-downloads"><button disabled>↓ &nbsp;Windows</button><button disabled>↓ &nbsp;macOS</button><button disabled>↓ &nbsp;Linux</button></div></li><li><strong>Sign in and authorize</strong><p>Link the computer to your WindieOS account.</p></li><li><strong>Start working</strong><p>Your computer will appear in the workspace selector.</p></li></ol>
          <div className="workspace-dialog-notice">Design preview: downloads and connections are not available yet.</div>
        </> : <><p>Connected computers appear here. These are examples for the design preview.</p><div className="workspace-dialog-device"><strong>Peter’s Desktop</strong><span>Online · Windows · Example</span></div><div className="workspace-dialog-device"><strong>MacBook Air</strong><span>Offline · macOS · Example</span></div><div className="workspace-dialog-notice">Computer management is not available yet.</div><button className="workspace-dialog-action" type="button" onClick={() => { setAdded(!added); if (selected !== "cloud") setSelected("cloud"); }}>{added ? "Hide example computers" : "Show example computers"}</button></>}
      </div>
    </div>, document.body)}
  </>;
}
