// Getting the rebuilt form out of the browser: downloads and printing.

export function downloadFile(data: Uint8Array | string, fileName: string, type: string) {
  const blob = new Blob([data as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A safe file name stem from the project name. */
export function fileStem(projectName: string) {
  const stem = projectName.replace(/\.pdf$/i, '').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '');
  return stem || 'form';
}

/**
 * Prints the HTML from a hidden frame, so the browser's print dialog (and its
 * "Save as PDF") shows only the form. The frame runs no scripts.
 */
export function printHtml(html: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.setAttribute('aria-hidden', 'true');
  frame.title = 'Print';
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    window.setTimeout(() => frame.remove(), 500);
  };
  frame.addEventListener('load', () => {
    const view = frame.contentWindow;
    if (!view) return cleanup();
    view.addEventListener('afterprint', cleanup, { once: true });
    view.focus();
    view.print();
    // Some browsers return from print() only after the dialog closes; others never fire afterprint.
    window.setTimeout(cleanup, 60_000);
  }, { once: true });
  frame.srcdoc = html;
  document.body.appendChild(frame);
}
