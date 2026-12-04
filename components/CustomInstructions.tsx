"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { sendAgentCommand } from "@/lib/agent-client";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { errorMessage } from "@/lib/errors";
import { focusModalPanel, listenForStackedDialogEscape } from "@/lib/stacked-dialog";
import { ConfigButton, ConfigPanelShell } from "./SettingsUi";

interface Props {
  sessionId: string | null;
  onSessionReloaded: () => void;
}

export function CustomInstructions({ sessionId, onSessionReloaded }: Props) {
  const { t } = useI18n();
  const [instructions, setInstructions] = useState("");
  const [draft, setDraft] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/custom-instructions")
      .then((response) => readJsonOrThrow<{ instructions: string }>(response))
      .then((data) => {
        if (!cancelled) {
          setInstructions(data.instructions);
          setLoaded(true);
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          const message = errorMessage(cause);
          setError(message);
          setLoadError(message);
          setLoaded(true);
        }
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!open) return;
    const cleanupFocus = focusModalPanel(document, dialogRef.current, { restoreTextEntry: true });
    const cleanupEscape = listenForStackedDialogEscape(document, () => setOpen(false));
    textareaRef.current?.focus();
    return () => {
      cleanupFocus();
      cleanupEscape();
    };
  }, [open]);

  const edit = () => {
    setDraft(instructions);
    setError(null);
    setOpen(true);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/custom-instructions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instructions: draft }),
      });
      const data = await readJsonOrThrow<{ instructions: string }>(response);
      setInstructions(data.instructions);
      if (sessionId) {
        await sendAgentCommand(sessionId, { type: "reload" });
        onSessionReloaded();
      }
      setOpen(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="settings-general">
        <section className="settings-general-section">
          <h3 className="settings-general-heading">{t("settings.customInstructions")}</h3>
          <div className="settings-shell-option">
            <span>{t("settings.addendum")}</span>
            <ConfigButton variant="secondary" disabled={!loaded || loadError !== null} onClick={edit}>
              {t("settings.editCustomInstructions")}
            </ConfigButton>
          </div>
          {error && !open && <p role="alert" className="settings-general-error">{error}</p>}
        </section>
      </div>

      {open && (
        <ConfigPanelShell
          embedded={false}
          title={t("settings.customInstructions")}
          closeLabel={t("i18n.close")}
          onClose={() => setOpen(false)}
          width={820}
          height="min(78vh, 760px)"
        >
          <div ref={dialogRef} tabIndex={-1} className="custom-instructions-editor">
            <p className="settings-general-description">{t("settings.customInstructionsDescription")}</p>
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              aria-label={t("settings.addendum")}
              maxLength={100_000}
              spellCheck={false}
              className="custom-instructions-textarea"
            />
            {error && <p role="alert" className="settings-general-error">{error}</p>}
            <div className="custom-instructions-actions">
              <ConfigButton variant="secondary" disabled={saving} onClick={() => setOpen(false)}>
                {t("i18n.cancel")}
              </ConfigButton>
              <ConfigButton variant="primary" disabled={saving} onClick={() => void save()}>
                {saving ? t("settings.savingCustomInstructions") : t("i18n.save")}
              </ConfigButton>
            </div>
          </div>
        </ConfigPanelShell>
      )}
    </>
  );
}
