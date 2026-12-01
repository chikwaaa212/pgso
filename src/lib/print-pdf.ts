/**
 * Print a server-generated PDF as its own document.
 *
 * Printing the parent page while a PDF sits in an `<iframe>` produces blank
 * pages: the browser does not paginate embedded plugin content with the host
 * document. Loading the PDF into a same-origin print frame and printing that
 * frame instead gives the exact template the user sees in the preview.
 */
export function printPdf(href: string) {
  if (typeof document === "undefined") return;

  // One print frame at a time — a second click replaces the first.
  document
    .querySelectorAll<HTMLIFrameElement>('iframe[data-print-pdf="true"]')
    .forEach((frame) => frame.remove());

  const frame = document.createElement("iframe");
  frame.dataset.printPdf = "true";
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // Keep it in the layout (display:none can make print() a no-op) but out of
  // sight: zero-sized, transparent, and non-interactive.
  frame.style.position = "fixed";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";
  frame.style.opacity = "0";
  frame.style.pointerEvents = "none";

  let printed = false;
  const remove = () => frame.remove();

  const print = () => {
    if (printed) return;
    printed = true;
    const win = frame.contentWindow;
    if (!win) {
      window.open(href, "_blank", "noopener");
      remove();
      return;
    }
    try {
      win.addEventListener("afterprint", () => window.setTimeout(remove, 0), {
        once: true,
      });
    } catch {
      // Cross-document listener refused — the timer below still cleans up.
    }
    // Let the embedded PDF viewer finish its first paint before printing.
    window.setTimeout(() => {
      try {
        win.focus();
        win.print();
      } catch {
        window.open(href, "_blank", "noopener");
      }
      // Some browsers never fire afterprint on a frame; drop it eventually.
      window.setTimeout(remove, 60_000);
    }, 400);
  };

  frame.addEventListener("load", print, { once: true });
  frame.src = href;
  document.body.appendChild(frame);
}
