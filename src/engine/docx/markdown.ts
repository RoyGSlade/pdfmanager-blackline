import type { FlowBlock, FlowDoc, Run } from './flow';

const SPECIAL = new Set(['\\', '`', '*', '_', '{', '}', '[', ']', '<', '>', '#', '|']);

function esc(text: string): string {
  let out = '';
  for (const ch of text) out += SPECIAL.has(ch) ? `\\${ch}` : ch;
  return out;
}

export function runsToMarkdown(runs: readonly Run[]): string {
  let out = '';
  for (const r of runs) {
    if (r.noteId !== undefined) { out += `[^${r.noteId}]`; continue; }
    if (!r.text) continue;
    const lead = /^\s*/.exec(r.text)![0];
    const trail = /\s*$/.exec(r.text)![0];
    const core = r.text.trim();
    if (!core) { out += r.text; continue; }
    let t = esc(core);
    if (r.sub) t = `<sub>${t}</sub>`;
    if (r.sup) t = `<sup>${t}</sup>`;
    if (r.bold && r.italic) t = `***${t}***`; else if (r.bold) t = `**${t}**`; else if (r.italic) t = `*${t}*`;
    out += lead + t + trail;
  }
  return out;
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

/** Markdown for the flow. Pictures link to `images/<name>`; equations are `$$ LaTeX $$` when readable. */
export function flowToMarkdown(flow: FlowDoc, options: { imageDir?: string } = {}): string {
  const dir = options.imageDir ?? 'images';
  const parts: string[] = [];
  if (flow.title) parts.push(`# ${esc(flow.title)}`);
  const emit = (b: FlowBlock) => {
    switch (b.kind) {
      case 'heading': parts.push(`${'#'.repeat(Math.max(1, Math.min(6, b.level + (flow.title ? 1 : 0))))} ${runsToMarkdown(b.runs)}`); break;
      case 'paragraph': { const t = runsToMarkdown(b.runs).trim(); if (t) parts.push(t); break; }
      case 'quote': parts.push(runsToMarkdown(b.runs).trim().split('\n').map(l => `> ${l}`).join('\n')); break;
      case 'caption': parts.push(`*${runsToMarkdown(b.runs).trim()}*`); break;
      case 'table': {
        if (!b.rows.length) break;
        const cols = Math.max(...b.rows.map(r => r.length));
        const row = (r: string[]) => `| ${Array.from({ length: cols }, (_, i) => cell(r[i] ?? '')).join(' | ')} |`;
        parts.push([row(b.rows[0]), `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`, ...b.rows.slice(1).map(row)].join('\n'));
        break;
      }
      case 'image': parts.push(b.image ? `![${esc(b.alt)}](${dir}/${b.image.name})` : `*[${esc(b.alt)}]*`); break;
      case 'equation':
        if (b.latex && !b.image) parts.push(`$$${b.latex} \\tag{${b.number}}$$`);
        else parts.push(b.image
          ? `*[Equation ${b.number}]*\n\n![Equation ${b.number}](${dir}/${b.image.name})${b.fallbackText?.length ? `\n\n*[Equation ${b.number}] text:* ${runsToMarkdown(b.fallbackText)}` : ''}`
          : `*[Equation ${b.number}]*`);
        break;
    }
  };
  flow.blocks.forEach(emit);
  if (flow.footnotes.length) parts.push(flow.footnotes.map(f => `[^${f.id}]: ${runsToMarkdown(f.runs).trim()}`).join('\n'));
  return parts.join('\n\n') + '\n';
}
