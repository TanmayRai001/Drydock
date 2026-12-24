"use client";

import { useId, useMemo, useState } from "react";
import type { ScanResult } from "@/engine/types";
import { combinedPatchText } from "./diff";
import { useFix } from "./FixContext";
import { FixPrDialog, type FixItem } from "./FixPrDialog";
import { CheckIcon, DownloadIcon, SparkIcon } from "./FixSection";
import { download, knownLines } from "./lib";
import ui from "./ui.module.css";
import styles from "./summary.module.css";

interface Props {
  /** The result with verified AI patches merged in (see withAiPatches). */
  result: ScanResult;
  repoLabel: string;
  /** Fix PRs are offered only for live scans of GitHub repositories, never for stored examples. */
  canOpenPr: boolean;
  fileName: string;
}

/** "N of M findings have a verified fix", plus Download all patches, Fix PR and AI settings. */
export function FixSummary({ result, repoLabel, canOpenPr, fileName }: Props) {
  const { announce, openSettings, providerLabel, aiAvailable } = useFix();
  const [prOpen, setPrOpen] = useState(false);
  const noneId = useId();
  const items: FixItem[] = useMemo(
    () => result.findings.filter((f) => f.patch?.verification?.verified).map((f) => ({ finding: f, patch: f.patch! })),
    [result.findings],
  );
  const total = result.findings.length;
  const n = items.length;
  const aiCount = items.filter((it) => it.patch.source === "ai").length;

  // Built up front so the page can say what the file leaves out before anyone downloads it.
  const { text, included, skipped } = useMemo(() => {
    const entries = items.map((it) => ({ patch: it.patch, known: knownLines(it.finding) }));
    const left = combinedPatchText(entries).skipped.length;
    return combinedPatchText(entries, [
      `Drydock patches for ${repoLabel}${result.commit ? ` at ${result.commit.slice(0, 12)}` : ""}`,
      "Each patch was re-scanned on its own: the finding is gone. The app was not run, so test it before you merge.",
      ...(left ? [`${left} more not included: they change the same lines as a patch in this file.`] : []),
      "Apply from the repository root: git apply " + fileName,
    ]);
  }, [items, repoLabel, result.commit, fileName]);
  const leftOut = skipped.length;

  const onDownloadAll = () => {
    if (!text) return;
    download(text, "text/x-diff", fileName);
    announce(
      `Downloaded ${included.length} ${included.length === 1 ? "patch" : "patches"} as ${fileName}.` +
        (leftOut ? ` ${leftOut} left out because they change the same lines as another patch.` : ""),
    );
  };

  return (
    <div className={styles.row}>
      <div className={styles.main}>
        <h3 className={styles.title}>Re-scanned fixes</h3>
        <p className={styles.stat}>
          <span className={styles.num}>
            {n} of {total}
          </span>{" "}
          {total === 1 ? "finding has" : "findings have"} a re-scanned fix
        </p>
        <div className={styles.meter} aria-hidden="true">
          <span style={{ flexGrow: n }} className={styles.meterOn} />
          <span style={{ flexGrow: Math.max(0, total - n) }} className={styles.meterOff} />
        </div>
        <p className={styles.fine} id={noneId}>
          {n
            ? "Drydock applied each patch to a copy of the file and re-ran its checks: it parses, the finding is gone and nothing new appeared. It did not run your app, so test it before you merge." +
              (aiCount ? " AI patches were re-checked on the code region captured with the finding, not the whole file." : "")
            : "No re-scanned patches for these findings. Every finding has a fix prompt you can paste into your AI coding tool."}
        </p>
        {leftOut > 0 && (
          <p className={styles.fine}>
            <strong>
              The download holds {included.length} of these {n} fixes.
            </strong>{" "}
            {leftOut === 1 ? "One changes" : `${leftOut} change`} the same lines as another fix, so they can&apos;t go in one file. Apply the download, then
            scan again to get the rest.
          </p>
        )}
      </div>
      <div className={styles.actions}>
        <button
          type="button"
          className={ui.btn}
          onClick={onDownloadAll}
          aria-disabled={!n || undefined}
          aria-describedby={!n ? noneId : undefined}
        >
          <DownloadIcon /> Download all patches
        </button>
        {canOpenPr && (
          <button
            type="button"
            className={n ? ui.btnPrimary : ui.btn}
            onClick={() => n && setPrOpen(true)}
            aria-disabled={!n || undefined}
            aria-describedby={!n ? noneId : undefined}
            aria-haspopup="dialog"
          >
            <CheckIcon /> Open a pull request
          </button>
        )}
        {aiAvailable && (
          <button type="button" className={ui.btnGhost} onClick={openSettings} aria-haspopup="dialog">
            <SparkIcon /> AI explanations: <span className={styles.provider}>{providerLabel}</span>
          </button>
        )}
      </div>
      {canOpenPr && n > 0 && <FixPrDialog open={prOpen} onClose={() => setPrOpen(false)} result={result} repoLabel={repoLabel} items={items} />}
    </div>
  );
}
