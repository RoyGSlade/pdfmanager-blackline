// Renders a rebuilt form as one standalone, print-ready HTML5 document with
// its CSS inside. No scripts, no external files; every piece of text escaped.
import type { Block, ChoiceBlock, ChoiceOption, FormValues, KvRow, RebuiltForm, SignatureBlock, TableBlock } from './model';

export interface HtmlOptions {
  /** 'filled' prints the values the user typed into the original form. */
  mode?: 'blank' | 'filled';
  values?: FormValues;
  /** 'word' makes the copy Word opens: Office markup and tick characters instead of CSS boxes. */
  flavor?: 'web' | 'word';
  /** Outlines one block, for the editor's preview. */
  highlightId?: string;
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' };

export function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, char => ESCAPES[char]);
}

const SCREEN_CSS = `
@media screen {
  body { background: #e9ecef; padding: 24px 12px; }
  main { background: #fff; padding: 0.6in; max-width: 8.5in; box-shadow: 0 1px 3px rgba(0,0,0,.12), 0 10px 30px rgba(0,0,0,.08); }
}`;

const BASE_CSS = `
@page { size: letter; margin: 0.6in; }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; color: #111; background: #fff; font: 10.5pt/1.45 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
main { max-width: 7.3in; margin: 0 auto; }
h1, h2, h3 { break-after: avoid; page-break-after: avoid; font-weight: 700; }
h1 { font-size: 17pt; line-height: 1.2; margin: 0 0 8pt; letter-spacing: -0.01em; }
h2 { font-size: 12pt; line-height: 1.25; margin: 18pt 0 8pt; padding-bottom: 3pt; border-bottom: 1.5pt solid #111; }
h3 { font-size: 10.5pt; line-height: 1.3; margin: 12pt 0 4pt; }
main > section:first-child > .keep:first-child > :first-child, main > section:first-child > :first-child { margin-top: 0; }
.keep, .block, tr, .opt { break-inside: avoid; page-break-inside: avoid; }
p.block { margin: 0 0 8pt; }
table { border-collapse: collapse; width: 100%; }
table.fields { margin: 0 0 8pt; table-layout: fixed; }
table.fields td { vertical-align: bottom; padding: 5pt 12pt 2pt 0; }
table.fields td:last-child { padding-right: 0; }
.label { font-size: 8.5pt; line-height: 1.3; color: #444; margin-bottom: 2pt; }
.slot { display: block; border-bottom: 1px solid #222; min-height: 19pt; padding: 3pt 2pt 1pt; white-space: pre-wrap; overflow-wrap: anywhere; }
.slot.multi { min-height: 56pt; background: repeating-linear-gradient(to bottom, transparent 0, transparent 18pt, #c4c8cc 18pt, #c4c8cc 19pt); }
.choice { margin: 2pt 0 10pt; }
.choice .q { margin-bottom: 4pt; break-after: avoid; page-break-after: avoid; }
.opts { display: flex; flex-wrap: wrap; gap: 4pt 18pt; }
.opt { display: inline-flex; align-items: center; gap: 6pt; }
.box { position: relative; display: inline-block; flex: none; width: 10pt; height: 10pt; border: 1.2px solid #222; border-radius: 2px; }
.box.round { border-radius: 50%; }
.box.on::after { content: ""; position: absolute; inset: 2px; background: #111; border-radius: inherit; }
.choice table.fields { margin-top: 4pt; }
table.sig { margin: 18pt 0 12pt; table-layout: fixed; }
table.sig td { vertical-align: bottom; padding: 0; }
table.sig td.gap { width: 6%; }
table.sig td.when { width: 32%; }
table.sig .slot { min-height: 28pt; }
.cap { font-size: 8.5pt; color: #444; padding-top: 3pt; }
table.grid { margin: 4pt 0 12pt; font-size: 9.5pt; }
table.grid thead { display: table-header-group; }
table.grid th, table.grid td { border: 1px solid #555; padding: 4pt 6pt; text-align: left; vertical-align: top; }
table.grid th { background: #f1f3f5; font-weight: 600; }
table.grid td.write { height: 22pt; white-space: pre-wrap; }
table.grid td.tick { vertical-align: middle; }
.hl { outline: 2px solid #0ea5e9; outline-offset: 4px; border-radius: 2px; }`;

const WORD_CSS = `
@page WordSection1 { size: 8.5in 11.0in; margin: 0.6in; }
div.WordSection1 { page: WordSection1; }
body { font-family: Calibri, Arial, sans-serif; font-size: 10.5pt; }
.slot { border-bottom: solid windowtext 1.0pt; padding-top: 6pt; }
.mark { font-family: "Segoe UI Symbol", "MS Gothic", sans-serif; }
.opt { margin-right: 18pt; }`;

export function renderHtml(form: RebuiltForm, options: HtmlOptions = {}): string {
  const word = options.flavor === 'word';
  const body = form.sections.map(section => {
    const parts: string[] = [];
    const blocks = section.blocks;
    const name = section.heading ? `<h2>${escapeHtml(section.heading)}</h2>` : '';
    let i = 0;
    let lead = name;
    while (i < blocks.length) {
      // Headings stay on the same page as what follows them.
      let keep = lead;
      lead = '';
      while (i < blocks.length && blocks[i].type === 'heading') {
        keep += renderBlock(blocks[i], options);
        i += 1;
      }
      if (keep) {
        const next = i < blocks.length ? renderBlock(blocks[i], options) : '';
        parts.push(`<div class="keep">${keep}${next}</div>`);
        if (next) i += 1;
        continue;
      }
      parts.push(renderBlock(blocks[i], options));
      i += 1;
    }
    if (lead) parts.push(lead);
    return `<section>${parts.join('\n')}</section>`;
  }).join('\n');

  const title = escapeHtml(form.title || 'Form');
  if (word) {
    return `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40" lang="en">
<head>
<meta charset="utf-8">
<meta name="ProgId" content="Word.Document">
<title>${title}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom><w:DoNotOptimizeForBrowser/></w:WordDocument></xml><![endif]-->
<style>${BASE_CSS}${WORD_CSS}</style>
</head>
<body><div class="WordSection1"><main>
${body}
</main></div></body>
</html>
`;
  }
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="PDFManager Modernize">
<title>${title}</title>
<style>${BASE_CSS}${SCREEN_CSS}</style>
</head>
<body><main>
${body}
</main></body>
</html>
`;
}

function attrs(block: Block, options: HtmlOptions, className: string) {
  const highlight = options.highlightId === block.id ? ' hl' : '';
  return `id="${escapeHtml(block.id)}" class="block ${className}${highlight}"`;
}

function valueOf(options: HtmlOptions, fieldName?: string) {
  if (options.mode !== 'filled' || !fieldName) return '';
  const value = options.values?.[fieldName];
  return typeof value === 'string' ? value : '';
}

function slot(options: HtmlOptions, fieldName: string | undefined, multi: boolean) {
  const value = valueOf(options, fieldName);
  const filler = options.flavor === 'word' && !value ? '&nbsp;' : '';
  return `<div class="slot${multi ? ' multi' : ''}">${escapeHtml(value)}${filler}</div>`;
}

function pairCell(row: KvRow, options: HtmlOptions, span = 1) {
  const label = row.label ? `<div class="label">${escapeHtml(row.label)}</div>` : '';
  return `<td${span > 1 ? ` colspan="${span}"` : ''}>${label}${slot(options, row.fieldName, row.kind === 'multiline')}</td>`;
}

function fieldTable(rows: KvRow[], columns: 1 | 2, options: HtmlOptions, open: string) {
  const out: string[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const wide = (item?: KvRow) => !item || !item.label || item.kind === 'multiline';
    if (columns === 2 && !wide(row) && !wide(rows[i + 1])) {
      out.push(`<tr>${pairCell(row, options)}${pairCell(rows[i + 1], options)}</tr>`);
      i += 1;
    } else {
      out.push(`<tr>${pairCell(row, options, columns)}</tr>`);
    }
  }
  return `<table ${open}>${columns === 2 ? '<colgroup><col style="width:50%"><col style="width:50%"></colgroup>' : ''}${out.join('')}</table>`;
}

function isChecked(block: ChoiceBlock, option: ChoiceOption, options: HtmlOptions) {
  if (options.mode !== 'filled') return false;
  const values = options.values ?? {};
  if (option.fieldName) return values[option.fieldName] === true;
  if (block.fieldName) {
    const value = values[block.fieldName];
    return typeof value === 'string' && value !== '' && (value === option.value || value === option.label);
  }
  return false;
}

function renderChoice(block: ChoiceBlock, options: HtmlOptions) {
  const word = options.flavor === 'word';
  const opts = block.options.map(option => {
    const on = isChecked(block, option, options);
    const mark = word
      ? `<span class="mark">${block.multiple ? (on ? '&#9746;' : '&#9744;') : (on ? '&#9673;' : '&#9675;')}</span> `
      : `<span class="box${block.multiple ? '' : ' round'}${on ? ' on' : ''}"></span>`;
    return `<span class="opt">${mark}${escapeHtml(option.label)}</span>`;
  }).join(word ? ' ' : '');
  const question = block.question ? `<div class="q">${escapeHtml(block.question)}</div>` : '';
  const details = block.details?.length ? fieldTable(block.details, 1, options, 'class="fields"') : '';
  return `<div ${attrs(block, options, 'choice')}>${question}<div class="opts">${opts}</div>${details}</div>`;
}

function renderSignature(block: SignatureBlock, options: HtmlOptions) {
  return `<table ${attrs(block, options, 'sig')}><tr>` +
    `<td>${slot(options, block.fieldName, false)}<div class="cap">${escapeHtml(block.label)}</div></td>` +
    '<td class="gap"></td>' +
    `<td class="when">${slot(options, block.dateFieldName, false)}<div class="cap">${escapeHtml(block.dateLabel || 'Date')}</div></td>` +
    '</tr></table>';
}

function renderTable(block: TableBlock, options: HtmlOptions) {
  const width = Math.max(block.headers.length, ...block.rows.map(row => row.length));
  const headers = block.headers.some(Boolean)
    ? `<thead><tr>${Array.from({ length: width }, (_, index) => `<th>${escapeHtml(block.headers[index] ?? '')}</th>`).join('')}</tr></thead>`
    : '';
  const rows = block.rows.map(row => `<tr>${Array.from({ length: width }, (_, index) => {
    const cell = row[index] ?? { text: '' };
    if (cell.text !== undefined) return `<td>${escapeHtml(cell.text)}</td>`;
    if (cell.tick) {
      const on = options.mode === 'filled' && !!cell.fieldName && options.values?.[cell.fieldName] === true;
      const mark = options.flavor === 'word' ? `<span class="mark">${on ? '&#9746;' : '&#9744;'}</span>` : `<span class="box${on ? ' on' : ''}"></span>`;
      return `<td class="tick">${mark}</td>`;
    }
    return `<td class="write">${escapeHtml(valueOf(options, cell.fieldName))}</td>`;
  }).join('')}</tr>`).join('');
  return `<table ${attrs(block, options, 'grid')}>${headers}<tbody>${rows}</tbody></table>`;
}

function renderBlock(block: Block, options: HtmlOptions): string {
  switch (block.type) {
    case 'heading': {
      const tag = `h${block.level}`;
      return `<${tag} ${attrs(block, options, 'h')}>${escapeHtml(block.text)}</${tag}>`;
    }
    case 'paragraph':
      return `<p ${attrs(block, options, 'para')}>${escapeHtml(block.text)}</p>`;
    case 'field':
      return fieldTable([{ label: block.label, fieldName: block.fieldName, kind: block.kind }], 1, options, attrs(block, options, 'fields'));
    case 'kvTable':
      return fieldTable(block.rows, block.columns, options, attrs(block, options, 'fields'));
    case 'choice':
      return renderChoice(block, options);
    case 'signature':
      return renderSignature(block, options);
    case 'table':
      return renderTable(block, options);
  }
}
