import { useEffect, useRef, useState } from 'react';

/** Width the preview is laid out at (a letter page plus the screen margin). */
const PAGE_WIDTH = 860;

/**
 * Live preview of the rebuilt form. The visible frame is fully sandboxed (no
 * scripts, no same-origin access). A hidden twin, also without scripts, is
 * measured so the frame can be as tall as the form: the outer panel then does
 * the scrolling and keeps its place while the form is edited.
 */
export function PreviewFrame({ html, selectedId }: { html: string; selectedId: string | null }) {
  const outer = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLIFrameElement>(null);
  const scrolledTo = useRef<string | null>(null);
  const [height, setHeight] = useState(1056);
  const [scale, setScale] = useState(1);
  const [shown, setShown] = useState(html);

  // Typing shouldn't reload the frame on every key.
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(html), 120);
    return () => window.clearTimeout(timer);
  }, [html]);

  useEffect(() => {
    const element = outer.current;
    if (!element) return;
    const update = () => setScale(Math.min(1, (element.clientWidth - 8) / PAGE_WIDTH));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const onMeasured = () => {
    const doc = measure.current?.contentDocument;
    if (!doc) return;
    setHeight(Math.max(400, doc.documentElement.scrollHeight));
    if (selectedId && selectedId !== scrolledTo.current) {
      const target = doc.getElementById(selectedId);
      if (target && outer.current) {
        const top = target.getBoundingClientRect().top + (doc.defaultView?.scrollY ?? 0);
        outer.current.scrollTo({ top: Math.max(0, top * scale - 80), behavior: 'smooth' });
      }
    }
    scrolledTo.current = selectedId;
  };

  return (
    <div ref={outer} className="relative h-full overflow-auto rounded-xl bg-[#e9ecef]">
      <iframe
        ref={measure}
        title="Preview measure"
        aria-hidden="true"
        tabIndex={-1}
        sandbox="allow-same-origin"
        srcDoc={shown}
        onLoad={onMeasured}
        className="pointer-events-none invisible absolute left-0 top-0 h-24 border-0"
        style={{ width: PAGE_WIDTH }}
      />
      <div style={{ width: PAGE_WIDTH * scale, height: height * scale }} className="mx-auto">
        <iframe
          title="Preview of the modern form"
          sandbox=""
          srcDoc={shown}
          className="block origin-top-left border-0 bg-[#e9ecef]"
          style={{ width: PAGE_WIDTH, height, transform: `scale(${scale})` }}
        />
      </div>
    </div>
  );
}
