"use client";

import { useId, useMemo, useRef, useState } from "react";
import type { Finding, Patch, ScanResult } from "@/engine/types";
import { FixApiError, openFixPr, type FixPrResponse } from "./api";
import { Dialog } from "./Dialog";
import { overlaps } from "./diff";
import { useFix } from "./FixContext";
import { newTokenUrl, repoSlug, lineRange } from "./lib";
import ui from "./ui.module.css";
import styles from "./pr.module.css";

export interface FixItem {
  finding: Finding;
  patch: Patch;
}

interface Props {
  open: boolean;
  onClose: () => void;
  result: ScanResult;
  repoLabel: string;
  items: FixItem[];
}

/** Default selection: every verified patch, except ones that overlap a patch already selected. */
function defaultSelection(items: FixItem[]): Set<string> {
  const picked: FixItem[] = [];
  for (const it of items) if (!picked.some((p) => overlaps(p.patch, it.patch))) picked.push(it);
  return new Set(picked.map((p) => p.finding.id));
}

type State = { kind: "form" } | { kind: "sending" } | { kind: "done"; pr: FixPrResponse } | { kind: "error"; message: string; code: string };

export function FixPrDialog(props: Props) {
  // Remount the form each time the dialog opens, so the token and selection start fresh.
  const [session, setSession] = useState(0);
  return (
    <Dialog
      open={props.open}
      onClose={() => {
        props.onClose();
        setSession((s) => s + 1);
      }}
      title="Open a pull request"
      description={
        <>
          Drydock opens a pull request on <strong className={styles.repo}>{props.repoLabel}</strong> with the re-scanned patches
          you choose, against its default branch. You need push access to it. For someone else&apos;s repository, fork it on GitHub and scan your fork.
        </>
      }
    >
      {props.open && <FixPrForm key={session} {...props} />}
    </Dialog>
  );
}

function FixPrForm({ result, items, onClose }: Props) {
  const { announce } = useFix();
  const base = useId();
  const [selected, setSelected] = useState<Set<string>>(() => defaultSelection(items));
  const [token, setToken] = useState("");
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [state, setState] = useState<State>({ kind: "form" });
  const abort = useRef<AbortController | null>(null);
  const tokenRef = useRef<HTMLInputElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);

  const chosen = items.filter((it) => selected.has(it.finding.id));
  const conflicts = useMemo(() => {
    const ids = new Set<string>();
    chosen.forEach((a, i) =>
      chosen.slice(i + 1).forEach((b) => {
        if (overlaps(a.patch, b.patch)) {
          ids.add(a.finding.id);
          ids.add(b.finding.id);
        }
      }),
    );
    return ids;
  }, [chosen]);

  /** Extra steps the chosen patches need, such as installing a package. */
  const installs = [...new Set(chosen.flatMap((c) => c.patch.followUps ?? []))];

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state.kind === "sending") return;
    if (!chosen.length || conflicts.size) return;
    const t = token.trim();
    if (!t) {
      setTokenError("Paste a GitHub token to continue.");
      tokenRef.current?.focus();
      return;
    }
    setTokenError(null);
    const ac = new AbortController();
    abort.current = ac;
    setState({ kind: "sending" });
    announce("Opening the pull request…");
    try {
      const pr = await openFixPr(
        {
          repo: result.target,
          commit: result.commit,
          patches: chosen.map((c) => ({ ...c.patch, ruleId: c.finding.ruleId })),
          token: t,
          title: `Fix ${chosen.length} security ${chosen.length === 1 ? "issue" : "issues"} found by Drydock`,
        },
        ac.signal,
      );
      setToken(""); // sent once, never kept
      setState({ kind: "done", pr });
      announce(`Pull request #${pr.number} opened.`);
      requestAnimationFrame(() => statusRef.current?.focus());
    } catch (err) {
      if (ac.signal.aborted) return;
      const fe = err instanceof FixApiError ? err : new FixApiError("internal", "Something went wrong while opening the pull request.");
      setState({ kind: "error", message: fe.message, code: fe.code });
      announce(fe.message);
      requestAnimationFrame(() => statusRef.current?.focus());
    } finally {
      abort.current = null;
    }
  };

  if (state.kind === "done") {
    return (
      <div className={styles.done} ref={statusRef} tabIndex={-1}>
        <p className={styles.doneTitle}>
          <span className={styles.doneMark} aria-hidden="true">
            ✓
          </span>
          Pull request #{state.pr.number} is open
        </p>
        <p className={styles.text}>
          Your code hasn&apos;t changed yet. It is waiting on the branch <code>{state.pr.branch}</code>.
        </p>
        <section className={styles.help} aria-label="What to do next">
          <ol className={styles.steps}>
            <li>Open the pull request and read the changes under Files changed.</li>
            {installs.map((step) => (
              <li key={step}>{step}</li>
            ))}
            <li>Test your app, then press Merge pull request on GitHub.</li>
            <li>Come back here and press Scan again to compare your score.</li>
            <li>
              Delete your token on{" "}
              <a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noreferrer noopener">
                GitHub&apos;s token list
                <span className={ui.srOnly}> (opens in a new tab)</span>
              </a>
              .
            </li>
          </ol>
        </section>
        <div className={styles.row}>
          <a className={ui.btnPrimary} href={state.pr.url} target="_blank" rel="noreferrer noopener">
            View pull request #{state.pr.number}
            <span aria-hidden="true">↗</span>
            <span className={ui.srOnly}> (opens GitHub in a new tab)</span>
          </a>
          <button type="button" className={ui.btn} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    );
  }

  const sending = state.kind === "sending";

  return (
    <form onSubmit={submit} noValidate className={styles.form}>
      <fieldset className={styles.fieldset} disabled={sending}>
        <legend className={styles.legend}>
          Patches <span className={styles.count}>{chosen.length} of {items.length} selected</span>
        </legend>
        <ul className={styles.list} role="list">
          {items.map((it) => {
            const id = `${base}-${it.finding.id}`;
            const conflict = conflicts.has(it.finding.id);
            const overlapsOther = !conflict && items.some((o) => o !== it && overlaps(o.patch, it.patch));
            return (
              <li key={it.finding.id} className={styles.item} data-conflict={conflict || undefined}>
                <input
                  id={id}
                  type="checkbox"
                  className={styles.box}
                  checked={selected.has(it.finding.id)}
                  onChange={() => toggle(it.finding.id)}
                  aria-describedby={`${id}-d`}
                />
                <label htmlFor={id} className={styles.itemLabel}>
                  <span className={styles.itemTitle}>{it.finding.title}</span>
                  <span id={`${id}-d`} className={styles.itemMeta}>
                    {it.patch.file} · {lineRange(it.patch.startLine, it.patch.endLine)} ·{" "}
                    {it.patch.source === "ai" ? "AI draft · re-scanned" : "Rule template"}
                    {conflict && <span className={styles.conflict}> · Changes the same lines as another selected patch. Pick one.</span>}
                    {overlapsOther && <span className={styles.overlap}> · Changes some of the same lines as another patch, so only one of them can be included.</span>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>

      <section className={styles.help} aria-labelledby={`${base}-steps`}>
        <h3 id={`${base}-steps`} className={styles.stepsTitle}>
          How to get your token (about a minute)
        </h3>
        <p>A token is a temporary password that lets Drydock open the pull request. It only works for a project you own.</p>
        <ol className={styles.steps}>
          <li>
            Open{" "}
            <a href={newTokenUrl(result.target)} target="_blank" rel="noreferrer noopener">
              GitHub&apos;s token page
              <span className={ui.srOnly}> (opens in a new tab)</span>
            </a>
            . The name, a 7-day expiry and the permissions are already filled in.
          </li>
          <li>
            Under <strong>Repository access</strong>, choose <strong>Only select repositories</strong> and pick{" "}
            <strong>{repoSlug(result.target)?.name ?? "this project"}</strong>.
          </li>
          <li>
            Check that <strong>Contents</strong> and <strong>Pull requests</strong> say <strong>Read and write</strong>.
          </li>
          <li>
            Click <strong>Generate token</strong> and copy it. GitHub shows it only once.
          </li>
          <li>Paste it below and press the Open pull request button.</li>
        </ol>
      </section>

      <div className={styles.field}>
        <label htmlFor={`${base}-token`}>GitHub token</label>
        <input
          ref={tokenRef}
          id={`${base}-token`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          disabled={sending}
          onChange={(e) => setToken(e.target.value)}
          aria-invalid={tokenError ? true : undefined}
          aria-describedby={`${base}-token-help${tokenError ? ` ${base}-token-err` : ""}`}
        />
        {tokenError && (
          <p id={`${base}-token-err`} className={styles.error}>
            {tokenError}
          </p>
        )}
        <p id={`${base}-token-help`} className={styles.note}>
          The token is sent once to open the PR and is never stored.
        </p>
      </div>

      <div ref={statusRef} tabIndex={-1} className={styles.statusSlot}>
        {state.kind === "error" && (
          <div className={styles.alert} role="alert">
            <p>{state.message}</p>
          </div>
        )}
        {(conflicts.size > 0 || chosen.length === 0) && (
          <p className={styles.blocked}>
            {chosen.length === 0 ? "Select at least one patch." : "Two selected patches change the same lines. Unselect one of them."}
          </p>
        )}
      </div>

      <div className={styles.actions}>
        {sending ? (
          <button
            type="button"
            className={ui.btnGhost}
            onClick={() => {
              abort.current?.abort();
              setState({ kind: "form" });
              announce("Cancelled. If GitHub already received the request, a branch may exist.");
            }}
          >
            Cancel
          </button>
        ) : (
          <button type="button" className={ui.btnGhost} onClick={onClose}>
            Close
          </button>
        )}
        <button
          type="submit"
          className={ui.btnPrimary}
          aria-disabled={sending || !chosen.length || conflicts.size > 0 || undefined}
        >
          {sending && <span className={ui.spinner} aria-hidden="true" />}
          {sending ? "Opening pull request…" : `Open pull request with ${chosen.length} ${chosen.length === 1 ? "patch" : "patches"}`}
        </button>
      </div>
    </form>
  );
}
