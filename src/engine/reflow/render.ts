/** Markdown, HTML and plain-text renderers for a ReflowDocument, and the block manifest. */
import type { Block, Box } from '../doc/model';
import type { Element, ReflowDocument, StepItem } from './model';

export interface RenderOptions {
  /** Write "<!-- page N -->" lines (Markdown/HTML) or "[page N]" lines (text). Default false. */
  pageMarkers?: boolean;
  /** Write a placeholder where a picture was. Default false. */
  figureMarkers?: boolean;
  /** Title for the HTML document. */
  title?: string;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeMd(s: string): string {
  // only what would change meaning at a line start; the rest stays readable
  return s.replace(/^(#{1,6}\s)/, '\\$1').replace(/^>/, '\\>').replace(/^(\d+)\.(\s)/, '$1\\.$2').replace(/^([-*+])(\s)/, '\\$1$2');
}

/** Elements regrouped for output: ads of a page move to the end of that page. */
function arrange(elements: readonly Element[]): Element[] {
  const out: Element[] = [];
  let ads: Element[] = [];
  const flush = () => { out.push(...ads); ads = []; };
  for (const el of elements) {
    if (el.kind === 'pageBreak') { flush(); out.push(el); continue; }
    if (el.kind === 'ad') { ads.push(el); continue; }
    out.push(el);
  }
  flush();
  return out;
}

function stepMd(item: StepItem): string {
  if (item.depth === 0 && item.family === 'num.') return `${item.marker} ${item.text}`;
  const indent = '   '.repeat(item.depth);
  return `${indent}- ${item.marker} ${item.text}`;
}

export function renderMarkdown(doc: ReflowDocument, options: RenderOptions = {}): string {
  const parts: string[] = [];
  let lastWasStep = false;
  let adsHeaderFor = -1;
  for (const el of arrange(doc.elements)) {
    const isStep = el.kind === 'step';
    switch (el.kind) {
      case 'heading': parts.push(`${'#'.repeat(el.level)} ${el.text}`); break;
      case 'paragraph': parts.push(escapeMd(el.text)); break;
      case 'step': {
        const line = stepMd(el.item);
        if (lastWasStep && parts.length) parts[parts.length - 1] += '\n' + line; else parts.push(line);
        break;
      }
      case 'callout': parts.push(`> **${el.label ?? 'NOTE'}:** ${el.text}`.trimEnd()); break;
      case 'caption': parts.push(`*${el.text}*`); break;
      case 'footnote': parts.push(`> *${el.text}*`); break;
      case 'table': parts.push('```text\n' + el.text + '\n```'); break;
      case 'ad':
        if (adsHeaderFor !== el.page) { parts.push(`#### Advertisements and notices (page ${el.page})`); adsHeaderFor = el.page; }
        parts.push(`> ${el.text}`);
        break;
      case 'figure': if (options.figureMarkers) parts.push('*[figure]*'); break;
      case 'pageBreak': if (options.pageMarkers) parts.push(`<!-- page ${el.page} -->`); break;
    }
    if (el.kind !== 'pageBreak') lastWasStep = isStep;
  }
  return parts.join('\n\n').trim() + '\n';
}

export function renderText(doc: ReflowDocument, options: RenderOptions = {}): string {
  const parts: string[] = [];
  let lastWasStep = false;
  for (const el of arrange(doc.elements)) {
    const isStep = el.kind === 'step';
    switch (el.kind) {
      case 'heading': parts.push(el.text); break;
      case 'paragraph': parts.push(el.text); break;
      case 'step': {
        const line = `${'   '.repeat(el.item.depth)}${el.item.marker} ${el.item.text}`;
        if (lastWasStep && parts.length) parts[parts.length - 1] += '\n' + line; else parts.push(line);
        break;
      }
      case 'callout': parts.push(`${el.label ?? 'NOTE'}: ${el.text}`.trimEnd()); break;
      case 'caption': parts.push(el.text); break;
      case 'footnote': parts.push(el.text); break;
      case 'table': parts.push(el.text); break;
      case 'ad': parts.push(el.text); break;
      case 'figure': if (options.figureMarkers) parts.push('[figure]'); break;
      case 'pageBreak': if (options.pageMarkers) parts.push(`[page ${el.page}]`); break;
    }
    if (el.kind !== 'pageBreak') lastWasStep = isStep;
  }
  return parts.join('\n\n').trim() + '\n';
}

export function renderHtml(doc: ReflowDocument, options: RenderOptions = {}): string {
  const body: string[] = [];
  const openLists: number[] = []; // stack of open depths
  const closeLists = (to: number) => {
    while (openLists.length > to) { openLists.pop(); body.push('</ol>'); }
  };
  for (const el of arrange(doc.elements)) {
    if (el.kind !== 'step') closeLists(0);
    switch (el.kind) {
      case 'heading': body.push(`<h${el.level}>${escapeHtml(el.text)}</h${el.level}>`); break;
      case 'paragraph': body.push(`<p>${escapeHtml(el.text)}</p>`); break;
      case 'step': {
        const d = el.item.depth;
        while (openLists.length < d + 1) { openLists.push(openLists.length); body.push('<ol class="steps">'); }
        closeLists(d + 1);
        body.push(`<li data-marker="${escapeHtml(el.item.marker)}"><span class="marker">${escapeHtml(el.item.marker)}</span> ${escapeHtml(el.item.text)}</li>`);
        break;
      }
      case 'callout': body.push(`<aside class="callout ${(el.label ?? 'note').toLowerCase()}"><strong>${escapeHtml(el.label ?? 'NOTE')}:</strong> ${escapeHtml(el.text)}</aside>`); break;
      case 'caption': body.push(`<p class="caption"><em>${escapeHtml(el.text)}</em></p>`); break;
      case 'footnote': body.push(`<p class="footnote"><small>${escapeHtml(el.text)}</small></p>`); break;
      case 'table': body.push(`<pre class="table">${escapeHtml(el.text)}</pre>`); break;
      case 'ad': body.push(`<aside class="ad">${escapeHtml(el.text)}</aside>`); break;
      case 'figure': if (options.figureMarkers) body.push('<figure class="figure"></figure>'); break;
      case 'pageBreak': if (options.pageMarkers) body.push(`<!-- page ${el.page} -->`); break;
    }
  }
  closeLists(0);
  const title = escapeHtml(options.title ?? 'Reflowed document');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>body{max-width:42em;margin:2em auto;padding:0 1em;font:1.1em/1.55 Georgia,serif}ol.steps{list-style:none;padding-left:1.4em}.callout{border-left:4px solid #b00;background:#fdf3f3;padding:.4em .8em;margin:1em 0}.ad,.footnote,.caption{color:#444}.ad{border:1px solid #ccc;padding:.4em .8em}</style>
</head>
<body>
${body.join('\n')}
</body>
</html>
`;
}

export interface ManifestPage {
  pageNumber: number;
  width: number;
  height: number;
  bodyHeight: number;
  blocks: Block[];
}

export interface BlockManifest {
  schema: 'pdfmanager.blocks/1';
  units: 'pt-top-left';
  file: string;
  pageCount: number;
  pages: Array<{
    page: number;
    width: number;
    height: number;
    bodyTextHeight: number;
    blocks: Array<{
      id: string;
      type: Block['type'];
      /** Bounding box in page points, origin top-left. */
      box: Box;
      /** Same box as [x0, y0, x1, y1]. */
      bbox: [number, number, number, number];
      readingIndex: number;
      lineCount: number;
      wordCount: number;
      text: string;
    }>;
  }>;
}

/** The block manifest (NEWS-04): every typed block with its box, reading index and text. */
export function buildManifest(file: string, pageCount: number, pages: ManifestPage[]): BlockManifest {
  return {
    schema: 'pdfmanager.blocks/1',
    units: 'pt-top-left',
    file,
    pageCount,
    pages: pages.map(p => ({
      page: p.pageNumber,
      width: p.width,
      height: p.height,
      bodyTextHeight: Math.round(p.bodyHeight * 100) / 100,
      blocks: [...p.blocks]
        .sort((a, b) => a.readingIndex - b.readingIndex)
        .map((b, i) => ({
          id: `p${p.pageNumber}-b${i}`,
          type: b.type,
          box: b.box,
          bbox: [b.box.x, b.box.y, Math.round((b.box.x + b.box.w) * 100) / 100, Math.round((b.box.y + b.box.h) * 100) / 100] as [number, number, number, number],
          readingIndex: b.readingIndex,
          lineCount: b.lines.length,
          wordCount: b.lines.reduce((s, l) => s + l.words.length, 0),
          text: b.lines.map(l => l.text).join('\n'),
        })),
    })),
  };
}
