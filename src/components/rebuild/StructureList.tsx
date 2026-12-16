import {
  ArrowDown, ArrowUp, Columns2, FolderPlus, Heading, ListChecks, Merge, PenLine, Pilcrow, Rows3, Scissors,
  Table2, TextCursorInput, Trash2, TriangleAlert, Ungroup,
} from 'lucide-react';
import { BlockEditor } from './BlockEditor';
import {
  canMerge, canSplit, convertBlock, deleteBlock, mergeSectionWithPrevious, mergeWithNext, moveBlock, renameSection, splitBlock,
  startSectionAt, toTwoColumnTable, updateBlock,
} from '../../engine/rebuild/edit';
import type { SourceLine } from '../../engine/rebuild/extract';
import { BLOCK_TYPES, BLOCK_TYPE_LABELS, blockSlots, type Block, type BlockType, type RebuiltForm } from '../../engine/rebuild/model';

const ICONS: Record<BlockType, typeof Heading> = {
  heading: Heading,
  paragraph: Pilcrow,
  field: TextCursorInput,
  kvTable: Rows3,
  choice: ListChecks,
  signature: PenLine,
  table: Table2,
};

const tool = 'inline-flex min-h-8 items-center gap-1.5 rounded-md border border-white/15 px-2 text-xs hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer';

function summary(block: Block) {
  switch (block.type) {
    case 'heading':
    case 'paragraph':
      return block.text;
    case 'field':
      return block.label || 'Writing line';
    case 'kvTable':
      return block.rows.map(row => row.label).filter(Boolean).join(' · ') || `${block.rows.length} writing lines`;
    case 'choice':
      return [block.question, block.options.map(option => option.label).join(' / ')].filter(Boolean).join(' — ');
    case 'signature':
      return [block.label, block.dateLabel].filter(Boolean).join(' · ');
    case 'table':
      return block.headers.filter(Boolean).join(' · ') || `${block.rows.length} rows`;
  }
}

interface Props {
  form: RebuiltForm;
  lines: SourceLine[];
  selected: string | null;
  uncertain: Set<string>;
  onSelect: (id: string | null) => void;
  onChange: (next: RebuiltForm, coalesce?: string) => void;
}

export function StructureList({ form, lines, selected, uncertain, onSelect, onChange }: Props) {
  const action = (label: string, Icon: typeof Heading, run: () => RebuiltForm, disabled = false, title?: string) => (
    <button type="button" className={tool} disabled={disabled} title={title ?? label} onClick={() => onChange(run())}>
      <Icon className="size-3.5" aria-hidden="true" /> {label}
    </button>
  );

  return (
    <ol className="space-y-3" aria-label="Form structure">
      {form.sections.map((section, sectionIndex) => (
        <li key={section.id} className="rounded-xl border border-white/10 bg-white/[0.02]">
          <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
            <span className="shrink-0 text-[10px] font-mono uppercase tracking-widest text-slate-400">Section {sectionIndex + 1}</span>
            <input
              className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xs text-white placeholder:text-slate-500 hover:border-white/10 focus:border-sky-300 focus:outline-none"
              aria-label={`Section ${sectionIndex + 1} name`}
              placeholder="Add a section name (optional)"
              value={section.heading ?? ''}
              onChange={event => onChange(renameSection(form, section.id, event.target.value), `section:${section.id}`)}
            />
            {sectionIndex > 0 && (
              <button type="button" className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
                title="Join with the section above" aria-label={`Join section ${sectionIndex + 1} with the section above`}
                onClick={() => onChange(mergeSectionWithPrevious(form, section.id))}>
                <Ungroup className="size-3.5" />
              </button>
            )}
          </div>
          <ul className="divide-y divide-white/5">
            {section.blocks.map((block, blockIndex) => {
              const Icon = ICONS[block.type];
              const isSelected = block.id === selected;
              const slots = blockSlots(block).length;
              const unsure = block.sourceIds.some(id => uncertain.has(id));
              const last = sectionIndex === form.sections.length - 1 && blockIndex === section.blocks.length - 1;
              const first = sectionIndex === 0 && blockIndex === 0;
              const next = section.blocks[blockIndex + 1];
              const fieldLike = block.type === 'field' || block.type === 'kvTable';
              return (
                <li key={block.id} className={isSelected ? 'bg-sky-300/[0.07]' : ''}>
                  <button
                    type="button"
                    aria-expanded={isSelected}
                    onClick={() => onSelect(isSelected ? null : block.id)}
                    className="flex w-full items-start gap-2 px-3 py-2 text-left text-sm hover:bg-white/5 cursor-pointer"
                  >
                    <Icon className={`mt-0.5 size-4 shrink-0 ${isSelected ? 'text-sky-300' : 'text-slate-400'}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[10px] font-mono uppercase tracking-widest text-slate-400">
                        {BLOCK_TYPE_LABELS[block.type]}{slots ? ` · ${slots} ${slots === 1 ? 'box' : 'boxes'}` : ''}
                      </span>
                      <span className={`block ${isSelected ? '' : 'line-clamp-2'} break-words text-slate-100`}>{summary(block) || '(empty)'}</span>
                    </span>
                    {unsure && <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-300" aria-label="Hard to read on the scan" />}
                  </button>
                  {isSelected && (
                    <div className="space-y-3 px-3 pb-3">
                      <label className="flex items-center gap-2 text-xs text-slate-300">
                        Type
                        <select
                          className="min-h-8 rounded-md border border-white/15 bg-[#101415] px-2 text-xs text-white"
                          value={block.type}
                          onChange={event => onChange(updateBlock(form, block.id, convertBlock(block, event.target.value as BlockType)))}
                        >
                          {BLOCK_TYPES.map(type => <option key={type} value={type}>{BLOCK_TYPE_LABELS[type]}</option>)}
                        </select>
                      </label>
                      <BlockEditor block={block} onChange={nextBlock => onChange(updateBlock(form, block.id, nextBlock), `edit:${block.id}`)} />
                      {unsure && <p className="text-xs text-amber-300">Some words here were hard to read on the scan. Compare them with the original.</p>}
                      <div className="flex flex-wrap gap-1.5">
                        {action('Up', ArrowUp, () => moveBlock(form, block.id, -1), first)}
                        {action('Down', ArrowDown, () => moveBlock(form, block.id, 1), last)}
                        {action('Merge with next', Merge, () => mergeWithNext(form, block.id), !next || !canMerge(block, next),
                          next && !canMerge(block, next) ? 'These two can\'t be one block without losing words or boxes' : 'Join this with the block below')}
                        {action('Split', Scissors, () => splitBlock(form, block.id, lines), !canSplit(block), 'Break this back into one block per original line')}
                        {action('New section here', FolderPlus, () => startSectionAt(form, block.id), blockIndex === 0)}
                        {fieldLike && action('Two-column table', Columns2, () => toTwoColumnTable(form, block.id), false,
                          'Join this and the fields right after it into one two-column table')}
                        {action('Delete', Trash2, () => {
                          onSelect(null);
                          return deleteBlock(form, block.id);
                        })}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ol>
  );
}
