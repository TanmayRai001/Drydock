"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import styles from "./dialog.module.css";

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Short line under the title; also the dialog's description. */
  description?: ReactNode;
  /** "sheet" slides in from the right on wide screens; "modal" is centred. */
  variant?: "modal" | "sheet";
  children: ReactNode;
  footer?: ReactNode;
  /** Element to focus first (defaults to the first focusable element after the close button). */
  initialFocus?: React.RefObject<HTMLElement | null>;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * Accessible modal built on the native <dialog> element with showModal(): the rest of the page
 * becomes inert, Esc closes, and the dialog is labelled by its title. Focus is kept inside
 * (Tab wraps) and returns to the element that opened it.
 */
export function Dialog({ open, onClose, title, description, variant = "modal", children, footer, initialFocus }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      d.showModal();
      const html = document.documentElement;
      const prev = html.style.overflow;
      html.style.overflow = "hidden";
      const target =
        initialFocus?.current ??
        Array.from(d.querySelectorAll<HTMLElement>(FOCUSABLE)).find((el) => !el.dataset.dialogClose && el.offsetParent !== null);
      target?.focus();
      return () => {
        html.style.overflow = prev;
      };
    }
    if (!open && d.open) d.close();
  }, [open, initialFocus]);

  // Return focus to the opener whenever the dialog closes (Esc, close button, backdrop).
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onNativeClose = () => {
      const el = opener.current;
      opener.current = null;
      if (el && el.isConnected) el.focus();
      onCloseRef.current();
    };
    d.addEventListener("close", onNativeClose);
    return () => d.removeEventListener("close", onNativeClose);
  }, []);

  // Close if the component unmounts while open, so the page doesn't stay inert.
  useEffect(() => {
    const d = ref.current;
    return () => {
      if (d?.open) d.close();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDialogElement>) => {
    if (e.key !== "Tab") return;
    const d = ref.current;
    if (!d) return;
    const items = Array.from(d.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <dialog
      ref={ref}
      className={`${styles.dialog} ${variant === "sheet" ? styles.sheet : styles.modal}`}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      aria-modal="true"
      onKeyDown={onKeyDown}
      onClick={(e) => {
        // A click on the backdrop lands on the <dialog> itself, outside the panel.
        if (e.target === ref.current) ref.current?.close();
      }}
    >
      {open && (
        <div className={styles.panel}>
          <header className={styles.head}>
            <div className={styles.headText}>
              <h2 id={titleId} className={styles.title}>
                {title}
              </h2>
              {description && (
                <p id={descId} className={styles.desc}>
                  {description}
                </p>
              )}
            </div>
            <button type="button" className={styles.close} data-dialog-close="true" onClick={() => ref.current?.close()}>
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
              <span className={styles.srOnly}>Close</span>
            </button>
          </header>
          <div className={styles.body}>{children}</div>
          {footer && <footer className={styles.foot}>{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}
