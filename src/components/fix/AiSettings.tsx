"use client";

import { useEffect, useId } from "react";
import { Dialog } from "./Dialog";
import { useFix, type AiMode, type KeyProvider } from "./FixContext";
import ui from "./ui.module.css";
import styles from "./settings.module.css";

/** The "AI explanations (optional)" sheet. One instance, owned by the report. */
export function AiSettings() {
  const { settingsOpen, closeSettings, settings, setSettings, status, loadStatus } = useFix();
  const base = useId();

  useEffect(() => {
    if (settingsOpen && (status.state === "idle" || status.state === "error")) loadStatus();
  }, [settingsOpen, status.state, loadStatus]);

  const ready = status.state === "ready" ? status.status : null;
  const localEnabled = !!ready?.ollama.enabled;
  const keyEnabled = ready ? ready.byoKey : true;
  const models = ready?.ollama.models ?? [];

  const localNote =
    status.state === "loading" || status.state === "idle"
      ? "Checking whether this server has a local model…"
      : status.state === "error"
        ? "Couldn't check for a local model."
        : !localEnabled
          ? "Not set up on this server. Run Shipcheck yourself with Ollama to use one."
          : ready?.ollama.models === undefined
            ? "Ollama is enabled but didn't answer. Is it running?"
            : models.length === 0
              ? "Ollama is running but has no models yet."
              : null;

  const option = (mode: AiMode, title: string, copy: string, disabled = false, extra?: React.ReactNode) => {
    const id = `${base}-mode-${mode}`;
    return (
      <div className={styles.option} data-checked={settings.mode === mode || undefined} data-disabled={disabled || undefined}>
        <input
          type="radio"
          id={id}
          name={`${base}-mode`}
          className={styles.radio}
          checked={settings.mode === mode}
          disabled={disabled}
          onChange={() => setSettings({ mode })}
          aria-describedby={`${id}-d`}
        />
        <div className={styles.optionBody}>
          <label htmlFor={id} className={styles.optionTitle}>
            {title}
          </label>
          <p id={`${id}-d`} className={styles.optionCopy}>
            {copy}
          </p>
          {extra}
        </div>
      </div>
    );
  };

  return (
    <Dialog
      open={settingsOpen}
      onClose={closeSettings}
      variant="sheet"
      title="AI explanations (optional)"
      description="Shipcheck finds issues and verifies patches without AI. An AI can add a plain-English explanation and draft a fix, which Shipcheck re-verifies before showing it."
      footer={
        <button type="button" className={ui.btnPrimary} onClick={closeSettings}>
          Done
        </button>
      }
    >
      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>Provider</legend>

        {option("off", "Off", "Nothing leaves this page.")}

        {option(
          "local",
          "Local model",
          "Runs on your machine, through the Ollama server this Shipcheck is configured to use.",
          !localEnabled || models.length === 0,
          <>
            {localNote && <p className={styles.note}>{localNote}</p>}
            {localEnabled && models.length > 0 && settings.mode === "local" && (
              <div className={styles.field}>
                <label htmlFor={`${base}-lm`}>Model</label>
                <select id={`${base}-lm`} value={settings.localModel} onChange={(e) => setSettings({ localModel: e.target.value })}>
                  {models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </>,
        )}

        {option(
          "key",
          "Your own key",
          "The affected function is sent to that provider. The key is used for this request only and is never stored.",
          !keyEnabled,
          <>
            {!keyEnabled && <p className={styles.note}>This server doesn&apos;t accept your own keys.</p>}
            {keyEnabled && settings.mode === "key" && (
              <div className={styles.fields}>
                <div className={styles.field}>
                  <label htmlFor={`${base}-kp`}>Service</label>
                  <select
                    id={`${base}-kp`}
                    value={settings.keyProvider}
                    onChange={(e) => setSettings({ keyProvider: e.target.value as KeyProvider })}
                  >
                    <option value="anthropic">Anthropic</option>
                    <option value="openai-compatible">OpenAI-compatible</option>
                  </select>
                </div>
                <div className={styles.field}>
                  <label htmlFor={`${base}-key`}>API key</label>
                  <input
                    id={`${base}-key`}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={settings.apiKey}
                    onChange={(e) => setSettings({ apiKey: e.target.value })}
                    aria-describedby={`${base}-key-d`}
                  />
                  <p id={`${base}-key-d`} className={styles.help}>
                    Kept in this page&apos;s memory only. Reloading or closing the tab forgets it.
                  </p>
                </div>
                <div className={styles.field}>
                  <label htmlFor={`${base}-km`}>
                    Model <span className={styles.opt}>(optional)</span>
                  </label>
                  <input
                    id={`${base}-km`}
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={settings.keyModel}
                    onChange={(e) => setSettings({ keyModel: e.target.value })}
                    aria-describedby={`${base}-km-d`}
                  />
                  <p id={`${base}-km-d`} className={styles.help}>
                    Leave empty to use the server&apos;s default for this service.
                  </p>
                </div>
                {settings.keyProvider === "openai-compatible" && (
                  <div className={styles.field}>
                    <label htmlFor={`${base}-url`}>Base URL</label>
                    <input
                      id={`${base}-url`}
                      type="url"
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="https://api.example.com/v1"
                      value={settings.baseUrl}
                      onChange={(e) => setSettings({ baseUrl: e.target.value })}
                      aria-describedby={`${base}-url-d`}
                    />
                    <p id={`${base}-url-d`} className={styles.help}>
                      HTTPS only. The server may only allow some addresses.
                    </p>
                  </div>
                )}
              </div>
            )}
          </>,
        )}
      </fieldset>

      <p className={styles.fine}>
        AI output is a draft. Explanations are labelled and shown as plain text; an AI patch is shown only after Shipcheck
        re-runs its checks on it and the result is clean.
      </p>
    </Dialog>
  );
}
