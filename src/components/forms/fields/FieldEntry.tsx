import React from 'react';
import { AlertTriangle, Link2, Loader2, Lock, Unlink } from 'lucide-react';
import type { FieldMark } from '../../../types';
import { fieldLabel, type InventoryEntry } from '../../../engine/forms/inventory';
import { FieldControl } from './FieldControl';
import { boxKey } from './focusSync';

export const MARK_STYLES: Record<FieldMark, { label: string; chip: string; row: string }> = {
  proposed: { label: 'Suggested', chip: 'bg-amber-400/15 text-amber-200 border-amber-300/40', row: 'border-amber-300/50 bg-amber-300/[0.06]' },
  autofilled: { label: 'Auto-filled', chip: 'bg-amber-400/15 text-amber-200 border-amber-300/40', row: 'border-amber-300/50 bg-amber-300/[0.06]' },
  na: { label: 'N/A', chip: 'bg-zinc-400/15 text-zinc-300 border-zinc-400/40', row: 'border-zinc-400/40 bg-zinc-400/[0.06]' },
};

interface FieldEntryProps {
  entry: InventoryEntry;
  value: string | boolean;
  mark?: FieldMark;
  focused: boolean;
  fit?: { size: number; maxSize: number; overflow: boolean };
  unlinking: boolean;
  onChange: (value: string | boolean) => void;
  onFocus: () => void;
  onUnlink?: () => void;
  onSign: () => void;
}

export const FieldEntry: React.FC<FieldEntryProps> = ({
  entry, value, mark, focused, fit, unlinking, onChange, onFocus, onUnlink, onSign,
}) => {
  const { field } = entry;
  const label = fieldLabel(field);
  const showRawName = label.trim().toLowerCase() !== field.name.trim().toLowerCase();
  const inputId = `field-${boxKey(field.name, entry.widgetIndex)}`.replace(/[^\w-]/g, '_');
  const markStyle = mark ? MARK_STYLES[mark] : undefined;
  const hasText = typeof value === 'string' && value.length > 0;

  return (
    <div
      data-field-entry={boxKey(field.name, entry.widgetIndex)}
      data-field-name={field.name}
      onFocusCapture={onFocus}
      onMouseDown={event => {
        if (!(event.target as HTMLElement).closest('input, textarea, select, button, label')) onFocus();
      }}
      className={`rounded-xl border px-3 py-2.5 transition-colors ${
        markStyle ? markStyle.row : 'border-white/10 bg-white/[0.02]'
      } ${focused ? 'ring-1 ring-sky-400/70' : ''}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <label htmlFor={inputId} className="block text-xs leading-snug text-white/90 break-words">
            {label}
            {field.required && <span className="ml-1 text-rose-300" aria-label="required">*</span>}
          </label>
          {showRawName && (
            <p className="mt-0.5 truncate font-mono text-[9px] text-white/35" title={field.name}>{field.name}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {markStyle && (
            <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-mono uppercase tracking-wider ${markStyle.chip}`}>
              {markStyle.label}
            </span>
          )}
          {field.readOnly && (
            <span className="inline-flex items-center gap-1 rounded-full border border-white/15 px-1.5 py-0.5 text-[9px] font-mono uppercase tracking-wider text-white/40" title="This box is locked in the PDF">
              <Lock className="h-2.5 w-2.5" /> Locked
            </span>
          )}
          {entry.linked && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-sky-300/40 bg-sky-400/10 px-1.5 py-0.5 text-[9px] font-mono uppercase tracking-wider text-sky-200"
              title={`Typing here fills ${entry.linkedCount} boxes`}
            >
              <Link2 className="h-2.5 w-2.5" /> Linked ×{entry.linkedCount}
            </span>
          )}
        </div>
      </div>

      {entry.linked && (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-sky-100/70">
          <span>Typing here fills {entry.linkedCount} boxes.</span>
          {onUnlink && (
            <button
              type="button"
              onClick={onUnlink}
              disabled={unlinking}
              className="inline-flex items-center gap-1 rounded-full border border-white/15 px-2 py-0.5 text-[10px] text-white/80 hover:bg-white/10 disabled:opacity-50 cursor-pointer"
              title="Give each box its own answer"
            >
              {unlinking ? <Loader2 className="h-3 w-3 animate-spin" /> : <Unlink className="h-3 w-3" />}
              Unlink
            </button>
          )}
        </div>
      )}

      <div className="mt-2">
        <FieldControl field={field} value={value} label={label} inputId={inputId} onChange={onChange} onSign={onSign} />
      </div>

      {field.type === 'text' && hasText && fit && fit.overflow && (
        <p className="mt-1.5 flex items-start gap-1 text-[10px] text-rose-200">
          <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
          Too long for this box, even at {fit.size} pt. The end will be cut off.
        </p>
      )}
      {field.type === 'text' && hasText && fit && !fit.overflow && fit.size < fit.maxSize && (
        <p className="mt-1.5 text-[10px] text-white/45">Shrunk to {fit.size} pt to fit.</p>
      )}
      {field.maxLength !== undefined && field.type === 'text' && (
        <p className="mt-1 text-[10px] text-white/30">
          {typeof value === 'string' ? value.length : 0} of {field.maxLength} characters
        </p>
      )}
    </div>
  );
};
