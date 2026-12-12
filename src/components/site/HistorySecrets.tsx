"use client";
/**
 * HistorySecrets: the page's one dealt moment.
 * A commit timeline where a key is added, "deleted" four commits later,
 * and stays highlighted in history. Plays once when it scrolls into view.
 * Server render and reduced motion both show the final state, so nothing is ever hidden
 * without JavaScript. "Replay timeline" re-runs it (only offered when motion is allowed).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import s from "./Section.module.css";
import styles from "./HistorySecrets.module.css";

type Commit = {
  sha: string;
  msg: string;
  event?: "added" | "deleted";
  head?: boolean;
};

const COMMITS: Commit[] = [
  { sha: "a81c0de", msg: "init express app" },
  { sha: "3f9c1a2", msg: "add stripe checkout", event: "added" },
  { sha: "9b2e417", msg: "fix webhook signature" },
  { sha: "c04d5a8", msg: "add notes search" },
  { sha: "2d7e9f0", msg: "tidy routes" },
  { sha: "71fe3b9", msg: "remove .env, update .gitignore", event: "deleted" },
  { sha: "d19f6b0", msg: "add rate limit", head: true },
];
const KEY_INDEX = 1;

type Phase = "done" | "idle" | "run";

export function HistorySecrets() {
  const figRef = useRef<HTMLElement>(null);
  const [phase, setPhase] = useState<Phase>("done");
  const [canAnimate, setCanAnimate] = useState(false);

  const play = useCallback(() => {
    setPhase("idle");
    // two frames so the idle state paints before transitions start
    requestAnimationFrame(() => requestAnimationFrame(() => setPhase("run")));
  }, []);

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduce.matches || !("IntersectionObserver" in window) || !figRef.current) return;
    setCanAnimate(true);
    setPhase("idle");
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          setPhase("run");
        }
      },
      { threshold: 0.35 },
    );
    io.observe(figRef.current);
    const onChange = () => {
      if (reduce.matches) {
        io.disconnect();
        setCanAnimate(false);
        setPhase("done");
      }
    };
    reduce.addEventListener("change", onChange);
    return () => {
      io.disconnect();
      reduce.removeEventListener("change", onChange);
    };
  }, []);

  return (
    <section id="history" className={s.section} aria-labelledby="history-title">
      <div className={`wrap ${s.inner}`}>
        <div className={s.head}>
          <h2 id="history-title" className={s.h2}>
            Deleting a key from the repo doesn&apos;t delete the key
          </h2>
          <p className={s.lead}>
            Git keeps every version of every file. If an assistant pasted a live key into <code>.env</code> and you
            removed it later, anyone with a clone can still read it. Shipcheck reads your last 20 commits for secrets
            that are gone from HEAD but still in history, and tells you how to rotate them.
          </p>
        </div>

        <figure ref={figRef} className={styles.panel} data-phase={phase} aria-labelledby="history-fig-label">
          <div className={styles.panelTop}>
            <p id="history-fig-label" className={styles.panelLabel}>
              <span className={styles.repo}>pinewood/notes-api</span>
              <span className={styles.branch}>main · last 7 of 20 commits read</span>
            </p>
            {canAnimate ? (
              <button type="button" className={styles.replay} onClick={play}>
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M2.5 7a4.5 4.5 0 1 0 1.4-3.3M2.5 1.5v2.6h2.6" stroke="currentColor" strokeWidth="1.4" />
                </svg>
                Replay timeline
              </button>
            ) : null}
          </div>

          <ol role="list" className={styles.track}>
            {COMMITS.map((c, i) => {
              const inHistory = i >= KEY_INDEX;
              return (
                <li
                  key={c.sha}
                  className={[
                    styles.commit,
                    inHistory ? styles.inHistory : "",
                    i === KEY_INDEX ? styles.isKey : "",
                    c.event === "deleted" ? styles.isDeleted : "",
                    c.head ? styles.isHead : "",
                  ].join(" ")}
                  style={{ "--i": i } as React.CSSProperties}
                >
                  <div className={styles.annot}>
                    {c.event === "added" ? (
                      <span className={`${styles.chip} ${styles.chipKey}`}>
                        <span className={styles.chipFile}>+ .env</span>
                        <code>STRIPE_SECRET_KEY=sk_l••••••••</code>
                      </span>
                    ) : null}
                    {c.event === "deleted" ? (
                      <span className={`${styles.chip} ${styles.chipDel}`}>
                        <span className={styles.chipFile}>− .env</span>
                        <span>file deleted</span>
                      </span>
                    ) : null}
                  </div>
                  <div className={styles.rail} aria-hidden="true">
                    <span className={styles.seg} />
                    <span className={styles.band} />
                    <span className={styles.dot} />
                  </div>
                  <div className={styles.meta}>
                    <code className={styles.sha}>
                      {c.sha}
                      {c.head ? <span className={styles.headTag}>HEAD</span> : null}
                    </code>
                    <span className={styles.msg}>{c.msg}</span>
                  </div>
                </li>
              );
            })}
          </ol>

          <div className={styles.verdict}>
            <span className={styles.verdictMark} aria-hidden="true" />
            <p>
              <strong>Still in history.</strong> <code>git show 3f9c1a2:.env</code> prints the live key today.
            </p>
            <p className={styles.rotate}>No code change un-leaks a key: rotate it in Stripe, then purge history.</p>
          </div>
        </figure>
      </div>
    </section>
  );
}

export default HistorySecrets;
