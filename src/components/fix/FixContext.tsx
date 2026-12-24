"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Finding, Patch } from "@/engine/types";
import { FixApiError, fetchAiStatus, requestAiFix, type AiFixResponse, type AiStatus, type ProviderConfig } from "./api";
import { isVerified } from "./lib";

export type AiMode = "off" | "local" | "key";
export type KeyProvider = "anthropic" | "openai-compatible";

/** AI settings live in React state only. Provider and model may persist for the tab; the key never does. */
export interface AiSettings {
  mode: AiMode;
  localModel: string;
  keyProvider: KeyProvider;
  apiKey: string;
  keyModel: string;
  baseUrl: string;
}

export type AiEntry =
  | { state: "loading" }
  | { state: "done"; result: AiFixResponse }
  | { state: "error"; message: string; needsSettings?: boolean };

export type StatusState = { state: "idle" | "loading" } | { state: "ready"; status: AiStatus } | { state: "error" };

interface FixContextValue {
  settings: AiSettings;
  setSettings: (update: Partial<AiSettings>) => void;
  status: StatusState;
  loadStatus: () => void;
  settingsOpen: boolean;
  openSettings: () => void;
  closeSettings: () => void;
  entries: Readonly<Record<string, AiEntry>>;
  ask: (finding: Finding) => void;
  cancel: (id: string) => void;
  /** Verified AI patches by finding id. */
  aiPatches: ReadonlyMap<string, Patch>;
  announce: (message: string) => void;
  providerLabel: string;
  /** False when this server offers neither a local model nor your own key: the AI controls are hidden. */
  aiAvailable: boolean;
}

const Ctx = createContext<FixContextValue | null>(null);

const STORAGE_KEY = "drydock.ai";

const DEFAULTS: AiSettings = { mode: "off", localModel: "", keyProvider: "anthropic", apiKey: "", keyModel: "", baseUrl: "" };

function loadStored(): AiSettings {
  if (typeof window === "undefined") return DEFAULTS;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const v = JSON.parse(raw) as Partial<AiSettings>;
    return {
      ...DEFAULTS,
      mode: v.mode === "local" || v.mode === "key" ? v.mode : "off",
      localModel: typeof v.localModel === "string" ? v.localModel.slice(0, 200) : "",
      keyProvider: v.keyProvider === "openai-compatible" ? "openai-compatible" : "anthropic",
      keyModel: typeof v.keyModel === "string" ? v.keyModel.slice(0, 200) : "",
      baseUrl: typeof v.baseUrl === "string" ? v.baseUrl.slice(0, 500) : "",
    };
  } catch {
    return DEFAULTS;
  }
}

function store(s: AiSettings) {
  try {
    // Never the key: only which provider and model the user picked, for this tab.
    const { mode, localModel, keyProvider, keyModel, baseUrl } = s;
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ mode, localModel, keyProvider, keyModel, baseUrl }));
  } catch {
    /* storage unavailable: settings still work for this page */
  }
}

export function providerConfig(s: AiSettings): ProviderConfig {
  if (s.mode === "local") return { provider: "ollama", model: s.localModel || undefined };
  if (s.mode === "key") {
    return {
      provider: s.keyProvider,
      apiKey: s.apiKey,
      model: s.keyModel.trim() || undefined,
      baseUrl: s.keyProvider === "openai-compatible" ? s.baseUrl.trim() || undefined : undefined,
    };
  }
  return { provider: "none" };
}

export function describeProvider(s: AiSettings): string {
  if (s.mode === "local") return "Local model";
  if (s.mode === "key") return s.keyProvider === "anthropic" ? "Anthropic (your key)" : "OpenAI-compatible (your key)";
  return "Off";
}

export function FixProvider({ children, announce: announceProp }: { children: ReactNode; announce: (m: string) => void }) {
  const announceRef = useRef(announceProp);
  useEffect(() => {
    announceRef.current = announceProp;
  });
  const announce = useCallback((m: string) => announceRef.current(m), []);
  const [settings, setAll] = useState<AiSettings>(loadStored);
  const [status, setStatus] = useState<StatusState>({ state: "idle" });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [entries, setEntries] = useState<Record<string, AiEntry>>({});
  const controllers = useRef(new Map<string, AbortController>());
  const statusAbort = useRef<AbortController | null>(null);
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  });

  const setSettings = useCallback((update: Partial<AiSettings>) => {
    setAll((cur) => {
      const next = { ...cur, ...update };
      store(next);
      return next;
    });
  }, []);

  const loadStatus = useCallback(() => {
    if (statusAbort.current) return;
    const ac = new AbortController();
    statusAbort.current = ac;
    setStatus({ state: "loading" });
    fetchAiStatus(ac.signal)
      .then((s) => {
        setStatus({ state: "ready", status: s });
        // Pick the first local model if none is chosen yet.
        if (s.ollama.enabled && s.ollama.models?.length) {
          setAll((cur) => (cur.localModel && s.ollama.models!.includes(cur.localModel) ? cur : { ...cur, localModel: s.ollama.models![0] }));
        }
      })
      .catch(() => {
        if (!ac.signal.aborted) setStatus({ state: "error" });
      })
      .finally(() => {
        if (statusAbort.current === ac) statusAbort.current = null;
      });
  }, []);

  // Abort everything in flight when the report unmounts.
  useEffect(() => {
    const map = controllers.current;
    return () => {
      for (const c of map.values()) c.abort();
      map.clear();
      statusAbort.current?.abort();
      statusAbort.current = null;
    };
  }, []);

  // Ask once what the server allows, so controls that could do nothing are never offered.
  useEffect(() => {
    loadStatus();
  }, [loadStatus]);
  // Hidden until the server answers. If it can't be asked, show them: the dialog explains and retries.
  const aiAvailable = status.state === "ready" ? status.status.ollama.enabled || status.status.byoKey : status.state === "error";

  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  const ask = useCallback(
    (finding: Finding) => {
      const s = settingsRef.current;
      if (s.mode === "off") {
        setSettingsOpen(true);
        return;
      }
      if (s.mode === "key" && !s.apiKey.trim()) {
        setEntries((e) => ({ ...e, [finding.id]: { state: "error", message: "Add your API key in AI settings first.", needsSettings: true } }));
        return;
      }
      if (s.mode === "key" && s.keyProvider === "openai-compatible" && !s.baseUrl.trim()) {
        setEntries((e) => ({ ...e, [finding.id]: { state: "error", message: "Add the provider's base URL in AI settings first.", needsSettings: true } }));
        return;
      }
      controllers.current.get(finding.id)?.abort();
      const ac = new AbortController();
      controllers.current.set(finding.id, ac);
      setEntries((e) => ({ ...e, [finding.id]: { state: "loading" } }));
      announce("Asking the AI. This can take up to a minute.");
      requestAiFix(finding, providerConfig(s), ac.signal)
        .then((result) => {
          if (ac.signal.aborted) return;
          setEntries((e) => ({ ...e, [finding.id]: { state: "done", result } }));
          announce(
            result.explanation || result.patch
              ? `AI answer ready${isVerified(result.patch) ? ", with a re-scanned patch" : ""}.`
              : "The AI didn't return an explanation.",
          );
        })
        .catch((err: unknown) => {
          if (ac.signal.aborted) return;
          const message = err instanceof FixApiError ? err.message : "Something went wrong while asking the AI. Please try again.";
          setEntries((e) => ({ ...e, [finding.id]: { state: "error", message } }));
          announce(message);
        })
        .finally(() => {
          if (controllers.current.get(finding.id) === ac) controllers.current.delete(finding.id);
        });
    },
    [announce],
  );

  const cancel = useCallback(
    (id: string) => {
      controllers.current.get(id)?.abort();
      controllers.current.delete(id);
      setEntries((e) => {
        const n = { ...e };
        delete n[id];
        return n;
      });
      announce("AI request cancelled.");
    },
    [announce],
  );

  const aiPatches = useMemo(() => {
    const m = new Map<string, Patch>();
    for (const [id, e] of Object.entries(entries)) if (e.state === "done" && isVerified(e.result.patch)) m.set(id, e.result.patch);
    return m;
  }, [entries]);

  const value = useMemo<FixContextValue>(
    () => ({
      settings,
      setSettings,
      status,
      loadStatus,
      settingsOpen,
      openSettings,
      closeSettings,
      entries,
      ask,
      cancel,
      aiPatches,
      announce,
      providerLabel: describeProvider(settings),
      aiAvailable,
    }),
    [aiAvailable, settings, setSettings, status, loadStatus, settingsOpen, openSettings, closeSettings, entries, ask, cancel, aiPatches, announce],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useFix(): FixContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useFix must be used inside <FixProvider>");
  return v;
}
