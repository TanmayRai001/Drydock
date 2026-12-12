"use client";

import { useEffect, useRef } from "react";
import styles from "./page.module.css";

/** Last-resort boundary for unexpected rendering errors on /scan. Never shows error details. */
export default function ScanError({ retry }: { error: unknown; retry: () => void }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <main id="main" className={styles.main}>
      <div className="wrap">
        <div className={styles.crash} role="alert">
          <h1 ref={ref} tabIndex={-1}>
            This page hit a problem
          </h1>
          <p>Something went wrong while showing the scanner. Your code was not affected.</p>
          <div className={styles.crashActions}>
            <button type="button" onClick={() => retry()}>
              Try again
            </button>
            <a href="/scan">Start over</a>
          </div>
        </div>
      </div>
    </main>
  );
}
