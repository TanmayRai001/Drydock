"use client";

import { Fragment, useMemo, useState, useSyncExternalStore } from "react";
import type { Patch } from "@/engine/types";
import { changeCounts, collapse, diffRows, splitRows, type DiffRow, type Segment, type SplitCell } from "./diff";
import { lineRange } from "./lib";
import styles from "./diff.module.css";

type Mode = "split" | "unified";

const WIDE = "(min-width: 1024px)";

function subscribe(cb: () => void) {
  const mq = window.matchMedia(WIDE);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

/** Split on wide screens, unified on narrow ones, following the viewport until the user picks. */
function useDefaultMode(): Mode {
  return useSyncExternalStore(
    subscribe,
    () => (window.matchMedia(WIDE).matches ? "split" : "unified"),
    () => "split",
  );
}

interface Props {
  patch: Pick<Patch, "file" | "before" | "after" | "startLine" | "endLine">;
}

/**
 * The red/green view of a verified patch: real file line numbers, split or unified layout,
 * word-level highlights inside changed lines, long unchanged runs folded away.
 */
export function DiffView({ patch }: Props) {
  const auto = useDefaultMode();
  const [picked, setPicked] = useState<Mode | null>(null);
  const mode = picked ?? auto;
  // Expanded gaps per layout: gap ids are row indexes, which differ between the two layouts.
  const [openGaps, setOpenGaps] = useState<Record<Mode, ReadonlySet<number>>>(() => ({ split: new Set(), unified: new Set() }));
  const open = openGaps[mode];

  const rows = useMemo(() => diffRows(patch), [patch]);
  const split = useMemo(() => splitRows(rows), [rows]);
  const { added, removed } = changeCounts(rows);
  const range = lineRange(patch.startLine, patch.endLine);
  const label = `Proposed change to ${patch.file} ${range}: ${added} ${added === 1 ? "line" : "lines"} added, ${removed} removed`;

  const expand = (id: number) => setOpenGaps((g) => ({ ...g, [mode]: new Set(g[mode]).add(id) }));

  return (
    <figure className={styles.figure}>
      <figcaption className={styles.caption}>
        <span className={styles.path}>{patch.file}</span>
        <span className={styles.range}>{range}</span>
        <span className={styles.counts} aria-hidden="true">
          <span className={styles.plus}>+{added}</span>
          <span className={styles.minus}>−{removed}</span>
        </span>
        <span className={styles.modes} role="group" aria-label="Diff layout">
          <button type="button" className={styles.mode} aria-pressed={mode === "split"} onClick={() => setPicked("split")}>
            Split
          </button>
          <button type="button" className={styles.mode} aria-pressed={mode === "unified"} onClick={() => setPicked("unified")}>
            Unified
          </button>
        </span>
      </figcaption>

      {/* Scrollable regions must be reachable by keyboard: tabIndex + label. */}
      <div className={`${styles.scroller} ${mode === "split" ? styles.isSplit : styles.isUnified}`} tabIndex={0} role="region" aria-label={label}>
        <div className={styles.pre}>
          {mode === "unified"
            ? collapse(rows, (r) => r.kind === "ctx", open).map((item) =>
                item.type === "gap" ? (
                  <Gap key={`g${item.id}`} count={item.count} onExpand={() => expand(item.id)} />
                ) : (
                  <Fragment key={`r${item.from}`}>
                    {item.rows.map((r, i) => (
                      <UnifiedLine key={item.from + i} row={r} />
                    ))}
                  </Fragment>
                ),
              )
            : collapse(split, (r) => r.left?.kind === "ctx", open).map((item) =>
                item.type === "gap" ? (
                  <Gap key={`g${item.id}`} count={item.count} onExpand={() => expand(item.id)} />
                ) : (
                  <Fragment key={`r${item.from}`}>
                    {item.rows.map((r, i) => (
                      <div key={item.from + i} className={styles.splitRow}>
                        <Cell cell={r.left} side="old" />
                        <Cell cell={r.right} side="new" />
                      </div>
                    ))}
                  </Fragment>
                ),
              )}
        </div>
      </div>
    </figure>
  );
}

function Gap({ count, onExpand }: { count: number; onExpand: () => void }) {
  return (
    <button type="button" className={styles.gap} onClick={onExpand}>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
        <path d="M3 4.5L6 1.5l3 3M3 7.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      Show {count} unchanged {count === 1 ? "line" : "lines"}
    </button>
  );
}

function Code({ text, segments }: { text: string; segments?: Segment[] }) {
  if (!segments) return <>{text || " "}</>;
  return (
    <>
      {segments.map((s, i) =>
        s.changed ? (
          <span key={i} className={styles.word}>
            {s.text}
          </span>
        ) : (
          <Fragment key={i}>{s.text}</Fragment>
        ),
      )}
    </>
  );
}

const KIND_CLASS = { ctx: styles.ctx, del: styles.del, add: styles.add } as const;
const SIGN = { ctx: " ", del: "−", add: "+" } as const;

function srPrefix(kind: DiffRow["kind"], no: number | null): string {
  if (kind === "del") return `Removed, line ${no}: `;
  if (kind === "add") return `Added, line ${no}: `;
  return "";
}

function UnifiedLine({ row }: { row: DiffRow }) {
  const no = row.kind === "del" ? row.oldNo : row.newNo;
  return (
    <div className={`${styles.line} ${KIND_CLASS[row.kind]}`}>
      <span className={styles.num} aria-hidden="true">
        {row.oldNo ?? ""}
      </span>
      <span className={styles.num} aria-hidden="true">
        {row.newNo ?? ""}
      </span>
      <span className={styles.sign} aria-hidden="true">
        {SIGN[row.kind]}
      </span>
      <span className={styles.code}>
        {row.kind !== "ctx" && <span className={styles.srOnly}>{srPrefix(row.kind, no)}</span>}
        <Code text={row.text} segments={row.segments} />
      </span>
    </div>
  );
}

function Cell({ cell, side }: { cell: SplitCell | null; side: "old" | "new" }) {
  if (!cell) {
    return (
      <div className={`${styles.cell} ${styles.empty}`} aria-hidden="true">
        <span className={styles.num} />
        <span className={styles.sign} />
        <span className={styles.code} />
      </div>
    );
  }
  // Context lines appear on both sides; announce them once (from the new side).
  const hideCtx = cell.kind === "ctx" && side === "old";
  return (
    <div className={`${styles.cell} ${KIND_CLASS[cell.kind]}`} aria-hidden={hideCtx || undefined}>
      <span className={styles.num} aria-hidden="true">
        {cell.no}
      </span>
      <span className={styles.sign} aria-hidden="true">
        {SIGN[cell.kind]}
      </span>
      <span className={styles.code}>
        {cell.kind !== "ctx" && <span className={styles.srOnly}>{srPrefix(cell.kind, cell.no)}</span>}
        <Code text={cell.text} segments={cell.segments} />
      </span>
    </div>
  );
}
