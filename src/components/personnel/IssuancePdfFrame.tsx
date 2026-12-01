"use client";

import { useEffect, useState } from "react";
import styles from "./IssuancePdfFrame.module.css";

/**
 * Shows the server-rendered PDF (the client's official workbook) exactly as it
 * will print. Uses the browser's native PDF viewer so the logo, borders and
 * merges are identical to the Excel template.
 *
 * A lightweight overlay covers the frame until the PDF viewer reports the
 * document has loaded, so opening the dialog never shows a blank white box.
 */
export function IssuancePdfFrame({
  href,
  title,
}: {
  href: string;
  title: string;
}) {
  const [loaded, setLoaded] = useState(false);
  // The native PDF viewer measures the frame once, when it mounts. If it is
  // mounted during the dialog's opening animation it measures the scaled-down
  // box and then crops the page. Wait one paint so the frame has its final
  // width before the viewer loads the document.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const src = `${href}#toolbar=0&navpanes=0&statusbar=0&messages=0&view=FitH`;
  return (
    <div className={styles.wrap}>
      <div className={styles.frameWrap}>
        {!loaded ? (
          <div className={styles.loading} role="status" aria-live="polite">
            <span className={styles.spinner} aria-hidden="true" />
            <span>Preparing document…</span>
          </div>
        ) : null}
        {mounted ? (
          <iframe
            key={href}
            className={styles.frame}
            src={src}
            title={title}
            onLoad={() => setLoaded(true)}
          />
        ) : null}
      </div>
      <p className={styles.hint}>
        Preview generated from the official Excel template.{" "}
        <a href={`${href}#view=FitH`} target="_blank" rel="noreferrer">
          Open PDF
        </a>
        <span className={styles.dot} aria-hidden="true">
          ·
        </span>
        <a href={href} download>
          Download PDF
        </a>
      </p>
    </div>
  );
}
