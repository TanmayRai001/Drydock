"use client";
/**
 * Nav: sticky top bar shared by the landing page and the /scan app.
 *
 * Props
 * - hideCta: hide the "Scan a repo" button (useful on /scan itself). Default false.
 *
 * Under 860px the links fold into a full-screen menu behind a "Menu" button
 * (aria-expanded / aria-controls, Escape closes, focus returns to the button).
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "./Button";
import { Logo } from "./Logo";
import { NAV_LINKS } from "./links";
import styles from "./Nav.module.css";

export function Nav({ hideCta = false }: { hideCta?: boolean }) {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    panelRef.current?.querySelector<HTMLElement>("a, button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        toggleRef.current?.focus();
      }
    };
    const mq = window.matchMedia("(min-width: 861px)");
    const onMq = () => mq.matches && setOpen(false);
    window.addEventListener("keydown", onKey);
    mq.addEventListener("change", onMq);
    return () => {
      document.documentElement.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
      mq.removeEventListener("change", onMq);
    };
  }, [open]);

  const close = () => setOpen(false);

  return (
    <header className={styles.header} data-scrolled={scrolled || open ? "" : undefined}>
      <div className={`wrap ${styles.bar}`}>
        <Logo href="/" />

        <nav className={styles.desktop} aria-label="Main">
          <ul role="list" className={styles.links}>
            {NAV_LINKS.map((l) => (
              <li key={l.label}>
                {"external" in l ? (
                  <a className={styles.link} href={l.href} target="_blank" rel="noreferrer">
                    {l.label}
                    <ExternalIcon />
                  </a>
                ) : (
                  <Link className={styles.link} href={l.href}>
                    {l.label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
          {hideCta ? null : (
            <Button href="/scan" variant="primary" size="md" fullOnPhone={false}>
              Scan a repo
            </Button>
          )}
        </nav>

        <button
          ref={toggleRef}
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          aria-controls="site-menu"
          onClick={() => setOpen((v) => !v)}
        >
          <span>{open ? "Close" : "Menu"}</span>
          <span className={styles.burger} data-open={open ? "" : undefined} aria-hidden="true">
            <i />
            <i />
          </span>
        </button>
      </div>

      <div
        id="site-menu"
        ref={panelRef}
        className={styles.panel}
        data-open={open ? "" : undefined}
        hidden={!open}
      >
        <nav className="wrap" aria-label="Main menu">
          <ul role="list" className={styles.panelLinks}>
            {NAV_LINKS.map((l) => (
              <li key={l.label}>
                {"external" in l ? (
                  <a className={styles.panelLink} href={l.href} target="_blank" rel="noreferrer" onClick={close}>
                    {l.label}
                    <ExternalIcon />
                  </a>
                ) : (
                  <Link className={styles.panelLink} href={l.href} onClick={close}>
                    {l.label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
          {hideCta ? null : (
            <Button href="/scan" variant="primary" size="lg" block onClick={close}>
              Scan a repo
            </Button>
          )}
        </nav>
      </div>
    </header>
  );
}

function ExternalIcon() {
  return (
    <svg className={styles.ext} width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M3 1.5h5.5V7M8.5 1.5 1.5 8.5" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export default Nav;
