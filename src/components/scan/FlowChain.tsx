import type { FlowStep } from "@/engine/types";
import styles from "./flow.module.css";

const KIND_LABEL: Record<FlowStep["kind"], string> = { source: "Source", pass: "Step", sink: "Sink" };

/** The traced path from user input to the dangerous call, as connected nodes. */
export function FlowChain({ steps, headingId }: { steps: FlowStep[]; headingId: string }) {
  return (
    <div className={styles.wrap}>
      <ol className={styles.chain} aria-labelledby={headingId}>
        {steps.map((s, i) => (
          <li key={`${s.line}-${i}`} className={`${styles.node} ${styles[s.kind]}`}>
            <div className={styles.top}>
              <span className={styles.kind}>
                <span className={styles.dot} aria-hidden="true" />
                {KIND_LABEL[s.kind]}
              </span>
              <span className={styles.line}>line {s.line}</span>
            </div>
            <p className={styles.label}>{s.label}</p>
            <code className={styles.code}>{s.code}</code>
          </li>
        ))}
      </ol>
    </div>
  );
}
