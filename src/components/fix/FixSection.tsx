"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { Finding, Patch, PatchVerification } from "@/engine/types";
import { DiffView } from "./DiffView";
import { patchFileName, patchText } from "./diff";
import { useFix } from "./FixContext";
import { copyText, download, fixPromptFor, hasRedaction, isVerified, knownLines, lineRange, orderFollowUps } from "./lib";
import ui from "./ui.module.css";
import styles from "./fix.module.css";

/**
 * Everything about fixing one finding: the verified patch (diff, verification, actions,
 * follow-ups), or the fix prompt when there is no verified patch, plus the optional AI help.
 */
export function FixSection({ finding: f }: { finding: Finding }) {
  const verified = isVerified(f.patch);
  const headingId = useId();
  const followUps = orderFollowUps(f, verified ? f.patch!.followUps ?? [] : []);
  const secretFirst = verified ? followUps.first : orderFollowUps(f, []).first;

  return (
    <div className={styles.fix} role="group" aria-labelledby={headingId}>
      <div className={styles.head}>
        <h5 className={styles.label} id={headingId}>
          {verified ? "Re-scanned fix" : "Fix it with your AI coding tool"}
        </h5>
        {verified && <SourceChip source={f.patch!.source} />}
      </div>

      {secretFirst && <FirstStep text={secretFirst} />}

      {verified ? (
        <PatchBlock finding={f} patch={f.patch!} rest={followUps.rest} />
      ) : (
        <PromptOnly finding={f} unverified={!!f.patch} />
      )}

      <AskAi finding={f} hasVerified={verified} />
    </div>
  );
}

/* ----------------------------------------------------------------------------------------- */

function SourceChip({ source }: { source: Patch["source"] }) {
  return <span className={styles.source}>{source === "ai" ? "AI draft · re-scanned" : "Rule template"}</span>;
}

/** Chartreuse "Re-scan clean" mark with a hover/focus explanation and a disclosure of the checks. */
export function VerifiedBadge({ verification, source = "rule" }: { verification: PatchVerification; source?: Patch["source"] }) {
  const tipId = useId();
  const [tip, setTip] = useState(false);
  // An AI patch is checked on the code region the scanner captured, not the whole file: the
  // server answering /api/fix doesn't have the rest of the file. Say so instead of implying more.
  const what = source === "ai" ? "patched code region" : "patched file";
  const checks: [string, boolean, string][] = [
    ["Parses", verification.parses, `The ${what} still parses.`],
    ["Finding gone", verification.findingGone, "The same rule no longer reports this issue."],
    ["No new issues", verification.newFindings === 0, `No rule reports anything new in the ${what}.`],
  ];
  return (
    <details className={styles.verify}>
      <summary
        className={styles.verifySummary}
        aria-describedby={tipId}
        onMouseEnter={() => setTip(true)}
        onMouseLeave={() => setTip(false)}
        onFocus={() => setTip(true)}
        onBlur={() => setTip(false)}
        onClick={() => setTip(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setTip(false);
        }}
      >
        <CheckIcon />
        Re-scan clean: finding gone
        <svg className={styles.verifyChevron} width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
          <path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <span id={tipId} role="tooltip" className={styles.tip} data-show={tip || undefined}>
        {source === "ai"
          ? "Drydock applied this AI patch to a copy of the captured code region and re-ran its checks there. It did not run your app."
          : "Drydock applied this patch to a copy of the file and re-ran its checks. It did not run your app."}
      </span>
      <div className={styles.verifyBody}>
        <ul className={styles.checks} role="list">
          {checks.map(([name, ok, why]) => (
            <li key={name} className={ok ? styles.ok : styles.bad}>
              <span className={styles.checkMark} aria-hidden="true">
                {ok ? "✓" : "✕"}
              </span>
              <span>
                <strong>{name}</strong>
                <span className={styles.srOnly}>{ok ? ": passed." : ": failed."}</span> <span className={styles.checkWhy}>{why}</span>
              </span>
            </li>
          ))}
        </ul>
        {verification.note && <p className={styles.verifyNote}>{verification.note}</p>}
        <p className={styles.verifyNote}>Checked by reading the code. Nothing from the repository was run, so test your app before you merge.</p>
      </div>
    </details>
  );
}

function FirstStep({ text }: { text: string }) {
  const id = useId();
  const [done, setDone] = useState(false);
  return (
    <div className={styles.first} data-done={done || undefined}>
      <input id={id} type="checkbox" className={styles.box} checked={done} onChange={(e) => setDone(e.target.checked)} />
      <label htmlFor={id}>
        <span className={styles.firstLabel}>Do this first</span>
        <span className={styles.firstText}>{text}</span>
      </label>
    </div>
  );
}

function useFlash(): [string | null, (msg: string) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  const t = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (t.current) clearTimeout(t.current);
  }, []);
  return [
    msg,
    (m: string) => {
      setMsg(m);
      if (t.current) clearTimeout(t.current);
      t.current = setTimeout(() => setMsg(null), 2400);
    },
  ];
}

function PatchBlock({ finding: f, patch, rest }: { finding: Finding; patch: Patch; rest: string[] }) {
  const { announce } = useFix();
  const [flash, setFlash] = useFlash();
  const text = () => patchText(patch, knownLines(f));
  const redacted = hasRedaction(patch);

  const onCopyPatch = async () => {
    const ok = await copyText(text());
    if (!ok) download(text(), "text/x-diff", patchFileName(patch));
    setFlash(ok ? "patch" : "patch-dl");
    announce(ok ? "Patch copied as a unified diff." : "Clipboard unavailable, so the patch was downloaded instead.");
  };
  const onDownload = () => {
    download(text(), "text/x-diff", patchFileName(patch));
    announce(`Downloaded ${patchFileName(patch)}.`);
  };
  const onCopyPrompt = async () => {
    const ok = await copyText(fixPromptFor(f));
    setFlash(ok ? "prompt" : "prompt-fail");
    announce(ok ? "Fix prompt copied." : "Clipboard unavailable. Open “Show prompt” and copy it by hand.");
  };

  return (
    <>
      <div className={styles.verifyRow}>
        <VerifiedBadge verification={patch.verification} source={patch.source} />
        {patch.summary && <p className={styles.summary}>{patch.summary}</p>}
      </div>

      <DiffView patch={patch} />

      <div className={styles.actions}>
        <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={onCopyPatch}>
          <CopyIcon /> {flash === "patch" ? "Copied" : flash === "patch-dl" ? "Downloaded" : "Copy patch"}
        </button>
        <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={onDownload}>
          <DownloadIcon /> Download .patch
        </button>
        <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={onCopyPrompt}>
          <SparkIcon /> {flash === "prompt" ? "Copied" : flash === "prompt-fail" ? "Copy failed" : "Copy fix prompt"}
        </button>
        <span className={styles.hint}>
          Apply from the repository root with <code>git apply</code>.
        </span>
      </div>
      {redacted && (
        <p className={styles.quiet}>
          This change removes a redacted secret, so <code>git apply</code> can&apos;t match that line. Make the same edit by
          hand.
        </p>
      )}

      {rest.length > 0 && <Checklist items={rest} />}
    </>
  );
}

function Checklist({ items }: { items: string[] }) {
  const base = useId();
  const [done, setDone] = useState<Set<number>>(() => new Set());
  return (
    <div className={styles.todo}>
      <p className={styles.todoTitle} id={`${base}-t`}>
        You still need to:
      </p>
      <ul className={styles.todoList} role="list" aria-labelledby={`${base}-t`}>
        {items.map((item, i) => (
          <li key={i} data-done={done.has(i) || undefined}>
            <input
              id={`${base}-${i}`}
              type="checkbox"
              className={styles.box}
              checked={done.has(i)}
              onChange={() =>
                setDone((s) => {
                  const n = new Set(s);
                  if (n.has(i)) n.delete(i);
                  else n.add(i);
                  return n;
                })
              }
            />
            <label htmlFor={`${base}-${i}`}>{item}</label>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PromptOnly({ finding: f, unverified }: { finding: Finding; unverified: boolean }) {
  const { announce } = useFix();
  const [flash, setFlash] = useFlash();
  const prompt = fixPromptFor(f);
  const onCopy = async () => {
    const ok = await copyText(prompt);
    setFlash(ok ? "ok" : "fail");
    announce(ok ? "Fix prompt copied." : "Clipboard unavailable. Open “Show prompt” and copy it by hand.");
  };
  return (
    <>
      <p className={styles.text}>
        Paste this prompt into Cursor, Claude, Copilot or any coding assistant. It names the file, the line and the safe
        pattern to use.
      </p>
      {unverified && (
        <p className={styles.quiet}>
          Drydock drafted a patch for this, but the re-scan didn&apos;t come back clean, so it isn&apos;t shown.
        </p>
      )}
      <div className={styles.actions}>
        <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={onCopy}>
          <SparkIcon /> {flash === "ok" ? "Copied" : flash === "fail" ? "Copy failed" : "Copy fix prompt"}
        </button>
      </div>
      <details className={styles.prompt}>
        <summary className={ui.textBtn}>Show prompt</summary>
        <pre className={styles.promptText} tabIndex={0} aria-label="Fix prompt">
          {prompt}
        </pre>
      </details>
    </>
  );
}

/* ----------------------------------------------------------------------------------------- */

function AskAi({ finding: f, hasVerified }: { finding: Finding; hasVerified: boolean }) {
  const { entries, ask, cancel, settings, openSettings, providerLabel, aiAvailable } = useFix();
  const entry = entries[f.id];
  const off = settings.mode === "off";
  if (!aiAvailable) return null;

  return (
    <div className={styles.ai}>
      {!entry && (
        <div className={styles.aiIdle}>
          <button type="button" className={`${ui.btnGhost} ${ui.btnSm}`} onClick={() => ask(f)} aria-haspopup={off ? "dialog" : undefined}>
            <SparkIcon /> {hasVerified ? "Ask AI to explain this fix" : "Ask AI to explain and draft a fix"}
          </button>
          <span className={styles.hint}>
            {off ? "Optional. Choose a local model or your own key first." : `Uses ${providerLabel}.`}{" "}
            {!off && (
              <button type="button" className={ui.textBtn} onClick={openSettings} aria-haspopup="dialog">
                Change
              </button>
            )}
          </span>
        </div>
      )}

      {entry?.state === "loading" && (
        <div className={styles.aiLoading} role="status">
          <span className={ui.spinner} aria-hidden="true" />
          <span>Asking {providerLabel}… this can take up to a minute.</span>
          <button type="button" className={`${ui.btnGhost} ${ui.btnSm}`} onClick={() => cancel(f.id)}>
            Cancel
          </button>
        </div>
      )}

      {entry?.state === "error" && (
        <div className={styles.aiError} role="alert">
          <p>{entry.message}</p>
          <div className={styles.actions}>
            {entry.needsSettings ? (
              <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={openSettings} aria-haspopup="dialog">
                Open AI settings
              </button>
            ) : (
              <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={() => ask(f)}>
                Try again
              </button>
            )}
            <button type="button" className={ui.textBtn} onClick={() => cancel(f.id)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {entry?.state === "done" && <AiAnswer finding={f} entry={entry.result} onClear={() => cancel(f.id)} />}
    </div>
  );
}

function AiAnswer({
  finding: f,
  entry,
  onClear,
}: {
  finding: Finding;
  entry: { explanation: string | null; patch: Patch | null; note?: string };
  onClear: () => void;
}) {
  const headingId = useId();
  const patch = entry.patch;
  const verified = isVerified(patch);
  const followUps = orderFollowUps(f, verified ? patch.followUps ?? [] : []);
  return (
    <div className={styles.aiAnswer} aria-labelledby={headingId} role="group">
      <div className={styles.aiHead}>
        <p className={styles.aiLabel} id={headingId}>
          AI explanation — verify before acting
        </p>
        <button type="button" className={ui.textBtn} onClick={onClear}>
          Clear
        </button>
      </div>
      {entry.explanation ? (
        // Plain text only: React escapes it, and paragraphs come from blank lines.
        <div className={styles.aiText}>
          {entry.explanation
            .split(/\n{2,}/)
            .map((p) => p.trim())
            .filter(Boolean)
            .slice(0, 12)
            .map((p, i) => (
              <p key={i}>{p}</p>
            ))}
        </div>
      ) : (
        <p className={styles.quiet}>The AI didn&apos;t return an explanation.</p>
      )}
      {verified ? (
        <div className={styles.aiPatch}>
          <div className={styles.head}>
            <p className={styles.label}>AI patch</p>
            <SourceChip source="ai" />
          </div>
          {followUps.first && <FirstStep text={followUps.first} />}
          <PatchBlock finding={f} patch={patch} rest={followUps.rest} />
        </div>
      ) : patch ? (
        <p className={styles.quiet}>The AI drafted a patch, but Drydock&apos;s re-scan didn&apos;t come back clean, so it isn&apos;t shown.</p>
      ) : null}
      {entry.note && <p className={styles.quiet}>{entry.note}</p>}
    </div>
  );
}

/* ----------------------------------------------------------------------------------------- */

export function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      <path d="M3 7.4l2.6 2.6L11 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CopyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.5 3.5v-.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function DownloadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function SparkIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M3.6 3.6l2 2M10.4 10.4l2 2M3.6 12.4l2-2M10.4 5.6l2-2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export { lineRange };
