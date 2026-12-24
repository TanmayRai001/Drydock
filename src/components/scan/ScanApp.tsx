"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ScanResult, ScanStage } from "@/engine/types";
import type { ScanErrorCode } from "@/server/scan/protocol";
import { displayName, normalizeGitHubUrl } from "@/server/scan/target";
import { ArrowIcon, Button } from "@/components/site";
import { Report } from "./Report";
import { ScanFailure, runScan } from "./client";
import { EXAMPLES, type ExampleId } from "./examples";
import { compareScans, summarize, swapLastScan, type ScanSummary } from "./history";
import { plural } from "./lib";
import styles from "./scan.module.css";

type View =
  | { kind: "idle" }
  | { kind: "loadingExample" }
  | { kind: "scanning"; target: string; stage: ScanStage; detail?: string }
  | { kind: "error"; target: string; code: ScanErrorCode | "network"; message: string; retryAfter?: number }
  | { kind: "results"; result: ScanResult; exampleLabel?: string; previous?: ScanSummary | null; focus: boolean };

const STAGES: { id: Exclude<ScanStage, "done">; label: string; hint: string }[] = [
  { id: "validate", label: "Validating URL", hint: "Checking the address and that the repository is public" },
  { id: "clone", label: "Cloning", hint: "Shallow clone into a temporary folder" },
  { id: "files", label: "Reading files", hint: "JavaScript and TypeScript only; dependencies and build output skipped" },
  { id: "secrets", label: "Secrets", hint: "Keys, tokens and passwords in the code" },
  { id: "history", label: "Git history", hint: "Secrets in recent commits that were deleted later" },
  { id: "code", label: "Code rules", hint: "Injection, unsafe rendering, auth and config" },
  { id: "score", label: "Scoring", hint: "Ranking findings and explaining the score" },
];

const STAGE_ANNOUNCE: Record<ScanStage, string> = {
  validate: "Validating the URL.",
  clone: "Cloning the repository.",
  files: "Reading files.",
  secrets: "Looking for secrets.",
  history: "Searching git history.",
  code: "Running code rules.",
  score: "Scoring.",
  done: "Finishing up.",
};

const ERROR_TITLES: Record<ScanErrorCode | "network", string> = {
  bad_request: "The request couldn't be read",
  invalid_url: "That URL won't work",
  not_found: "Repository not found",
  too_large: "Repository too large",
  timeout: "The scan timed out",
  rate_limited: "Too many scans for now",
  busy: "The scanner is busy",
  internal: "Something went wrong",
  network: "Connection problem",
};

/** Set right before navigating to a fresh /scan, so the remounted form takes focus. */
let focusInputOnMount = false;

interface Props {
  initialRepo: string | null;
  initialExample: string | null;
}

export function ScanApp({ initialRepo, initialExample }: Props) {
  const router = useRouter();
  const exampleId = initialExample && Object.hasOwn(EXAMPLES, initialExample) ? (initialExample as ExampleId) : null;
  const autoTarget = !exampleId && initialRepo ? normalizeGitHubUrl(initialRepo) : null;

  const [view, setView] = useState<View>(() =>
    exampleId ? { kind: "loadingExample" } : autoTarget ? { kind: "scanning", target: autoTarget, stage: "validate" } : { kind: "idle" },
  );
  const [input, setInput] = useState(initialRepo ?? "");
  const [inputError, setInputError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [elapsed, setElapsed] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const startedAt = useRef(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const errorRef = useRef<HTMLHeadingElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const announce = (m: string) => {
    // Re-announce identical messages by clearing first.
    setAnnouncement("");
    requestAnimationFrame(() => setAnnouncement(m));
  };

  const start = async (target: string) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    startedAt.current = Date.now();
    setElapsed(0);
    setView({ kind: "scanning", target, stage: "validate" });
    announce(`Scanning ${displayName(target)}. ${STAGE_ANNOUNCE.validate}`);

    let lastStage: ScanStage = "validate";
    try {
      const result = await runScan(
        target,
        (stage, detail) => {
          if (ac.signal.aborted) return;
          if (stage !== lastStage) {
            lastStage = stage;
            announce(STAGE_ANNOUNCE[stage]);
          }
          setView((v) => (v.kind === "scanning" ? { ...v, stage, detail } : v));
        },
        ac.signal,
      );
      if (ac.signal.aborted) return;
      const previous = swapLastScan(() => window.localStorage, result);
      setView({ kind: "results", result, previous, focus: true });
      const n = result.findings.filter((f) => !f.inTestCode).length;
      announce(
        `Scan complete. Score ${result.score} out of 100, grade ${result.grade}. ${plural(n, "finding")}.` +
          (previous ? ` Since your last scan: ${compareScans(previous, summarize(result))}` : ""),
      );
    } catch (err) {
      if (ac.signal.aborted) return;
      const f = err instanceof ScanFailure ? err : new ScanFailure("internal", "Something went wrong while scanning. Please try again.");
      setView({ kind: "error", target, code: f.code, message: f.message, retryAfter: f.retryAfter });
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
    }
  };

  // Auto-start for /scan?repo=…  Deferred by a tick so React's dev double-mount doesn't send two requests.
  const autoStart = useEffectEvent((target: string) => {
    void start(target);
  });
  useEffect(() => {
    if (!autoTarget) return;
    const t = setTimeout(() => autoStart(autoTarget), 0);
    return () => {
      clearTimeout(t);
      abortRef.current?.abort();
    };
  }, [autoTarget]);

  // Stored example reports: loaded on demand, no network call to the scanner.
  useEffect(() => {
    if (!exampleId) return;
    let live = true;
    EXAMPLES[exampleId]
      .load()
      .then((result) => {
        if (live) setView({ kind: "results", result, exampleLabel: EXAMPLES[exampleId].label, focus: false });
      })
      .catch(() => {
        if (live) setView({ kind: "error", target: "", code: "internal", message: "The example report couldn't be loaded. Please reload the page." });
      });
    return () => {
      live = false;
    };
  }, [exampleId]);

  // Elapsed-seconds counter while scanning.
  const scanning = view.kind === "scanning";
  useEffect(() => {
    if (!scanning) return;
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt.current) / 1000)), 1000);
    return () => clearInterval(id);
  }, [scanning]);

  // Focus management: results heading when a live scan finishes, the error when one fails.
  const focusResults = view.kind === "results" && view.focus;
  const isError = view.kind === "error";
  useEffect(() => {
    if (!focusResults) return;
    headingRef.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [focusResults]);
  useEffect(() => {
    if (!isError) return;
    errorRef.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [isError]);
  useEffect(() => {
    if (focusInputOnMount) {
      focusInputOnMount = false;
      inputRef.current?.focus();
    }
  }, []);

  // Abort any running scan when leaving the page.
  useEffect(() => () => abortRef.current?.abort(), []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = input.trim();
    const url = normalizeGitHubUrl(raw);
    // Absolute folder paths are for local mode (DRYDOCK_ALLOW_LOCAL=1); the server decides whether
    // they are allowed. They are scanned in place, never put in the address bar, so a link can't start one.
    if (!url && raw.startsWith("/")) {
      setInputError(null);
      void start(raw);
      return;
    }
    if (!url) {
      setInputError(
        raw ? "Enter a public GitHub repository URL, like https://github.com/owner/repo." : "Paste a GitHub repository URL to scan.",
      );
      inputRef.current?.focus();
      return;
    }
    setInputError(null);
    setInput(url);
    if (initialRepo && normalizeGitHubUrl(initialRepo) === url) void start(url);
    else router.push(`/scan?repo=${encodeURIComponent(url)}`, { scroll: true });
  };

  const cancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (view.kind === "scanning") setInput(view.target);
    setView({ kind: "idle" });
    announce("Scan cancelled.");
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  /** Back to the form with the failed URL in place, for invalid or missing repositories. */
  const editUrl = (target: string) => {
    setInput(target);
    setView({ kind: "idle" });
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  };

  const scanAnother = () => {
    abortRef.current?.abort();
    if (initialRepo || initialExample) {
      focusInputOnMount = true;
      router.push("/scan");
    } else {
      setInput("");
      setView({ kind: "idle" });
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  return (
    <>
      <div className={styles.srOnly} aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {view.kind === "idle" && (
        <EmptyState input={input} setInput={setInput} inputError={inputError} onSubmit={submit} inputRef={inputRef} />
      )}

      {view.kind === "loadingExample" && (
        <div className={styles.loading} aria-busy="true">
          <h1 className={styles.loadingTitle}>Loading example report…</h1>
        </div>
      )}

      {view.kind === "scanning" && <Progress target={view.target} stage={view.stage} detail={view.detail} elapsed={elapsed} onCancel={cancel} />}

      {view.kind === "error" && (
        <ErrorState
          view={view}
          headingRef={errorRef}
          onRetry={view.target ? () => void start(view.target) : undefined}
          onScanAnother={view.code === "invalid_url" || view.code === "not_found" ? () => editUrl(view.target) : scanAnother}
        />
      )}

      {view.kind === "results" && (
        <Report
          result={view.result}
          exampleLabel={view.exampleLabel}
          previous={view.previous}
          // Examples are stored reports: there is nothing to scan again.
          onScanAgain={view.exampleLabel ? undefined : () => void start(view.result.target)}
          onScanAnother={scanAnother}
          announce={announce}
          headingRef={headingRef}
        />
      )}
    </>
  );
}

/* ----------------------------------------------------------------------------------------- */

function EmptyState({
  input,
  setInput,
  inputError,
  onSubmit,
  inputRef,
}: {
  input: string;
  setInput: (v: string) => void;
  inputError: string | null;
  onSubmit: (e: React.FormEvent) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  return (
    <div className={styles.empty}>
      <div className={styles.intro}>
        <p className={styles.eyebrow}>Security pre-flight</p>
        <h1 className={styles.h1}>Check a repo before you ship it</h1>
        <p className={styles.lede}>
          Paste a public GitHub repository. Drydock reads its JavaScript and TypeScript, looks for leaked keys, injection,
          unsafe rendering and risky config, and tells you what to fix first, in plain English.
        </p>

        <form className={styles.form} onSubmit={onSubmit} noValidate>
          <label htmlFor="repo-url" className={styles.label}>
            Public GitHub repository URL
          </label>
          <div className={styles.field}>
            <input
              ref={inputRef}
              id="repo-url"
              name="repo"
              type="text"
              inputMode="url"
              autoComplete="url"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="https://github.com/owner/repo"
              maxLength={300}
              className={styles.input}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              aria-invalid={inputError ? true : undefined}
              aria-describedby={inputError ? "repo-error repo-hint" : "repo-hint"}
            />
            <Button type="submit" variant="primary" size="lg" icon={<ArrowIcon />} className={styles.submit}>
              Scan repository
            </Button>
          </div>
          {inputError && (
            <p id="repo-error" className={styles.inputError}>
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
                <circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="M7 3.8v3.8M7 9.6v.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
              {inputError}
            </p>
          )}
          <p id="repo-hint" className={styles.hint}>
            Public repositories only. A scan takes up to two minutes.
          </p>
        </form>

        <p className={styles.exampleLink}>
          Want to see what you get first?{" "}
          <Link href="/scan?example=demo">
            View an example report with fixes<span aria-hidden="true">→</span>
          </Link>
          <span className={styles.exampleSecondary}>
            Or see the report for <Link href="/scan?example=nodegoat">OWASP NodeGoat</Link>.
          </span>
        </p>

        <p className={styles.privacy}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
            <rect x="2.5" y="6" width="9" height="6.5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M4.5 6V4.5a2.5 2.5 0 0 1 5 0V6" fill="none" stroke="currentColor" strokeWidth="1.4" />
          </svg>
          <span>
            Hosted scans clone to a temporary folder that is deleted after the scan. Local mode never sends code anywhere.
          </span>
        </p>
      </div>

      <aside className={styles.checks} aria-labelledby="checks-heading">
        <h2 id="checks-heading" className={styles.checksTitle}>
          What gets checked
        </h2>
        <ul className={styles.checkList}>
          <li>
            <strong>Hardcoded secrets</strong>
            <span>API keys, tokens and passwords in code, config and example files.</span>
          </li>
          <li>
            <strong>Secrets in git history</strong>
            <span>Keys deleted in a later commit but still readable in recent history.</span>
          </li>
          <li>
            <strong>Injection</strong>
            <span>SQL, NoSQL, shell commands, eval, file paths and redirects built from user input.</span>
          </li>
          <li>
            <strong>Unsafe rendering</strong>
            <span>User input written into HTML without escaping.</span>
          </li>
          <li>
            <strong>Auth and crypto</strong>
            <span>JWTs signed with a hardcoded or fallback secret, and fast hashes used for passwords.</span>
          </li>
          <li>
            <strong>Risky configuration</strong>
            <span>Wide-open CORS, weak session settings, server secrets sent to the browser.</span>
          </li>
        </ul>
        <p className={styles.checksNote}>
          Code is read, never run. No dependencies are installed.{" "}
          <Link href="/limitations">What Drydock can&apos;t see</Link>
        </p>
      </aside>
    </div>
  );
}

/* ----------------------------------------------------------------------------------------- */

function Progress({
  target,
  stage,
  detail,
  elapsed,
  onCancel,
}: {
  target: string;
  stage: ScanStage;
  detail?: string;
  elapsed: number;
  onCancel: () => void;
}) {
  const current = stage === "done" ? STAGES.length : STAGES.findIndex((s) => s.id === stage);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The form that had focus is gone; keep keyboard and screen reader users on the page, not on <body>.
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body) headingRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className={styles.progress}>
      <p className={styles.eyebrow}>Scanning</p>
      <h1 className={styles.h1Small} ref={headingRef} tabIndex={-1}>
        {displayName(target)}
      </h1>
      <p className={styles.progressMeta}>
        <span className={styles.mono}>{target}</span>
      </p>

      <div className={styles.progressCard}>
        <div className={styles.progressHead}>
          <span className={styles.progressLabel} id="stage-list-label">
            Progress
          </span>
          <span className={styles.elapsed}>
            <span aria-hidden="true">{elapsed}s</span>
            <span className={styles.srOnly}>{elapsed} seconds elapsed</span>
          </span>
        </div>
        <ol className={styles.stages} aria-labelledby="stage-list-label">
          {STAGES.map((s, i) => {
            const state = i < current ? "done" : i === current ? "current" : "todo";
            return (
              <li key={s.id} className={styles.stage} data-state={state} aria-current={state === "current" ? "step" : undefined}>
                <span className={styles.stageIcon} aria-hidden="true">
                  {state === "done" ? (
                    <svg width="14" height="14" viewBox="0 0 14 14">
                      <path d="M3 7.5l2.5 2.5L11 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  ) : state === "current" ? (
                    <span className={styles.spinner} />
                  ) : (
                    <span className={styles.pending} />
                  )}
                </span>
                <span className={styles.stageText}>
                  <span className={styles.stageLabel}>
                    {s.label}
                    <span className={styles.srOnly}>{state === "done" ? " (done)" : state === "current" ? " (in progress)" : ""}</span>
                  </span>
                  {state === "current" && <span className={styles.stageHint}>{detail || s.hint}</span>}
                </span>
              </li>
            );
          })}
        </ol>
        <div className={styles.progressFoot}>
          <p className={styles.progressNote}>Code is read, never run. The temporary clone is deleted when the scan ends.</p>
          <Button variant="secondary" size="md" onClick={onCancel} fullOnPhone={false}>
            Cancel scan
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------------------------------- */

function ErrorState({
  view,
  headingRef,
  onRetry,
  onScanAnother,
}: {
  view: Extract<View, { kind: "error" }>;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onRetry?: () => void;
  onScanAnother: () => void;
}) {
  const waitMin = view.retryAfter ? Math.max(1, Math.ceil(view.retryAfter / 60)) : null;
  const retryLabel = view.code === "invalid_url" || view.code === "not_found" ? null : "Try again";
  return (
    <div className={styles.errorWrap}>
      <div className={styles.errorCard}>
        <span className={styles.errorIcon} aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 20 20">
            <path d="M10 2.5l8 14.5H2z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M10 8v4M10 14.2v.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </span>
        <div className={styles.errorBody}>
          <p className={styles.eyebrow}>Scan stopped</p>
          <h1 className={styles.errorTitle} ref={headingRef} tabIndex={-1}>
            {ERROR_TITLES[view.code]}
          </h1>
          <p className={styles.errorMsg}>{view.message}</p>
          {waitMin && (
            <p className={styles.errorWait}>
              You can try again in about {waitMin} {waitMin === 1 ? "minute" : "minutes"}.
            </p>
          )}
          {view.target && (
            <p className={styles.errorTarget}>
              <span>Repository:</span> <span className={styles.mono}>{view.target}</span>
            </p>
          )}
          <div className={styles.errorActions}>
            {onRetry && retryLabel && (
              <Button variant="primary" size="md" onClick={onRetry} fullOnPhone={false}>
                {retryLabel}
              </Button>
            )}
            <Button variant={onRetry && retryLabel ? "secondary" : "primary"} size="md" onClick={onScanAnother} fullOnPhone={false}>
              {view.code === "invalid_url" || view.code === "not_found" ? "Try a different URL" : "Scan a different repo"}
            </Button>
            <Link className={styles.errorExample} href="/scan?example=demo">
              View the example report
            </Link>
          </div>
          <p className={styles.errorCode}>Error code: {view.code}</p>
        </div>
      </div>
    </div>
  );
}
