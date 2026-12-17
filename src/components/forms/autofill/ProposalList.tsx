import React from 'react';
import { Crosshair } from 'lucide-react';
import type { Confidence, MapperField, Proposal } from '../../../engine/profiles/mapper';
import { isGenericName, normalize } from '../../../engine/profiles/text';

export interface PreviewRow {
  proposal: Proposal;
  field: MapperField;
  include: boolean;
  value: string | boolean;
}

const CHIP: Record<Confidence, { text: string; className: string; title: string }> = {
  high: { text: 'Sure', className: 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200', title: 'Clear match' },
  medium: { text: 'Check', className: 'border-amber-300/50 bg-amber-300/10 text-amber-200', title: 'Likely right; worth a look' },
  low: { text: 'Unsure', className: 'border-rose-400/50 bg-rose-400/10 text-rose-200', title: 'A guess; check it' },
};

/** A long printed question cut to its end, where the actual question is. */
function shortQuestion(text: string | undefined, limit = 160) {
  const question = text?.replace(/\s+/g, ' ').trim() ?? '';
  if (question.length <= limit) return question;
  const sentences = question.split(/(?<=[.?!])\s+/);
  let out = '';
  for (let index = sentences.length - 1; index >= 0; index -= 1) {
    const next = out ? `${sentences[index]} ${out}` : sentences[index];
    if (next.length > limit) break;
    out = next;
  }
  return `…${out || question.slice(-(limit - 1)).trimStart()}`;
}

/**
 * What to call a box. Radios and tick boxes show the printed question (and
 * the word beside a tick box), so a yes/no answer is checked against what the
 * form actually asks, not a name like "Group12". Other boxes: their name when
 * that means something, else the printed label.
 */
export function fieldTitle(field: MapperField) {
  if (field.type === 'radio' || field.type === 'checkbox') {
    const question = shortQuestion(field.question);
    const label = field.type === 'checkbox' ? field.label?.trim() : '';
    if (question) return label && !question.toLowerCase().endsWith(label.toLowerCase()) ? `${question} — ${label}` : question;
    if (label && isGenericName(normalize(field.name))) return label;
  }
  if (!isGenericName(normalize(field.name))) return field.name;
  return field.label || field.caption || field.tooltip || field.name;
}

function optionLabel(field: MapperField, option: string) {
  const printed = field.widgets?.find(widget => widget.option === option)?.label;
  return printed && printed.toLowerCase() !== option.toLowerCase() ? `${option} (${printed})` : option;
}

const input = 'w-full rounded-md border border-white/15 bg-black/40 px-2 py-1 text-xs text-white placeholder:text-white/30 focus:border-amber-300/70 focus:outline-none disabled:opacity-40';

export const ProposalList: React.FC<{
  rows: PreviewRow[];
  focusedField: string | null;
  onToggle: (index: number) => void;
  onChange: (index: number, value: string | boolean) => void;
  onFocus: (fieldName: string) => void;
}> = ({ rows, focusedField, onToggle, onChange, onFocus }) => {
  let lastPage = -1;
  return (
    <ul className="space-y-1.5" aria-label="Proposed values">
      {rows.map((row, index) => {
        const { field, proposal } = row;
        const chip = CHIP[proposal.confidence];
        const title = fieldTitle(field);
        const pageHeader = field.pageIndex !== lastPage;
        lastPage = field.pageIndex;
        const id = `autofill-row-${index}`;
        return (
          <React.Fragment key={`${proposal.fieldName}-${index}`}>
            {pageHeader && (
              <li aria-hidden="true" className="pt-2 text-[10px] font-mono uppercase tracking-widest text-white/40">
                Page {field.pageIndex + 1}
              </li>
            )}
            <li
              className={`rounded-lg border px-2.5 py-2 ${focusedField === proposal.fieldName ? 'border-amber-300/60 bg-amber-300/[0.06]' : 'border-white/10 bg-white/[0.02]'}`}
            >
              <div className="flex items-start gap-2">
                <input
                  id={id}
                  type="checkbox"
                  className="mt-0.5 accent-amber-300 cursor-pointer"
                  checked={row.include}
                  onChange={() => onToggle(index)}
                  aria-label={`Include ${title}`}
                />
                <button
                  type="button"
                  onClick={() => onFocus(proposal.fieldName)}
                  className="group flex min-w-0 flex-1 items-start gap-1 text-left text-xs text-white/85 hover:text-white cursor-pointer"
                  title={`Show this box: ${proposal.fieldName}`}
                >
                  <span className="min-w-0 flex-1 break-words">
                    {title}
                    {title !== field.name && !isGenericName(normalize(field.name)) && (
                      <span className="block text-[10px] text-white/40">{field.name}</span>
                    )}
                  </span>
                  <Crosshair className="mt-0.5 h-3 w-3 shrink-0 text-white/30 group-hover:text-amber-200" aria-hidden="true" />
                </button>
                <span
                  className={`shrink-0 rounded-full border px-1.5 py-px text-[9px] font-mono uppercase tracking-wider ${chip.className}`}
                  title={chip.title}
                >
                  {chip.text}
                </span>
              </div>
              <div className="mt-1.5 pl-5">
                <ValueEditor row={row} disabled={!row.include} label={`Value for ${title}`} onChange={value => onChange(index, value)} />
                <p className="mt-1 text-[10px] leading-snug text-white/45">{proposal.reason}</p>
              </div>
            </li>
          </React.Fragment>
        );
      })}
    </ul>
  );
};

const ValueEditor: React.FC<{ row: PreviewRow; disabled: boolean; label: string; onChange: (value: string | boolean) => void }> = ({
  row, disabled, label, onChange,
}) => {
  const { field, value } = row;
  if (field.type === 'checkbox') {
    return (
      <label className="flex items-center gap-2 text-xs text-white/80">
        <input type="checkbox" className="accent-amber-300" checked={value === true} disabled={disabled}
          onChange={event => onChange(event.target.checked)} aria-label={label} />
        {value === true ? 'Tick this box' : 'Leave unticked'}
      </label>
    );
  }
  if (field.type === 'radio' || field.type === 'dropdown' || field.type === 'option') {
    return (
      <select className={input} value={String(value)} disabled={disabled} aria-label={label} onChange={event => onChange(event.target.value)}>
        {(field.options ?? []).map(option => <option key={option} value={option}>{optionLabel(field, option)}</option>)}
      </select>
    );
  }
  const text = String(value);
  return field.multiline || text.length > 60 ? (
    <textarea className={`${input} min-h-[3.5rem] resize-y`} value={text} disabled={disabled} aria-label={label}
      maxLength={field.maxLength || undefined} onChange={event => onChange(event.target.value)} />
  ) : (
    <input className={input} value={text} disabled={disabled} aria-label={label}
      maxLength={field.maxLength || undefined} onChange={event => onChange(event.target.value)} />
  );
};
