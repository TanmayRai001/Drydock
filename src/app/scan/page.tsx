import type { Metadata } from "next";
import { Suspense } from "react";
import { Footer, Nav } from "@/components/site";
import { ScanRoute } from "@/components/scan/ScanRoute";
import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Scan a repo",
  description:
    "Paste a public GitHub repository and get a ranked, plain-English security report: secrets, secrets in git history, injection, unsafe rendering, JWT and session setup, and risky configuration.",
};

/**
 * The static shell (nav, footer, frame) is prerendered; the part that reads ?repo= and
 * ?example= renders in the browser inside the Suspense boundary.
 */
export default function ScanPage() {
  return (
    <>
      <Nav hideCta />
      <main id="main" tabIndex={-1} className={styles.main}>
        <div className="wrap">
          <Suspense fallback={<ScanFallback />}>
            <ScanRoute />
          </Suspense>
        </div>
      </main>
      <Footer />
    </>
  );
}

function ScanFallback() {
  return (
    <div className={styles.fallback} aria-busy="true">
      <p className="visually-hidden">Loading the scanner…</p>
    </div>
  );
}
