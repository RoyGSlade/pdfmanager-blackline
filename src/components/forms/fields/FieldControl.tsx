import React from 'react';
import { PenLine } from 'lucide-react';
import type { FormFieldInfo } from '../../../types';

const inputClass =
  'w-full rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs text-white placeholder:text-white/25 focus:border-white/50 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50';

interface FieldControlProps {
  field: FormFieldInfo;
  value: string | boolean;
  label: string;
  inputId: string;
  onChange: (value: string | boolean) => void;
  onSign: () => void;
}

/** The input that fits the field's type: text, multiline text, toggle, choice or signature. */
export const FieldControl: React.FC<FieldControlProps> = ({ field, value, label, inputId, onChange, onSign }) => {
  const disabled = field.readOnly;
  const text = typeof value === 'string' ? value : '';

  if (field.type === 'checkbox') {
    const checked = value === true;
    return (
      <button
        id={inputId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="group inline-flex items-center gap-2 text-xs text-white/70 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
      >
        <span className={`relative h-4 w-7 rounded-full transition-colors ${checked ? 'bg-emerald-400' : 'bg-white/15'}`}>
          <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
        </span>
        <span>{checked ? 'Ticked' : 'Not ticked'}</span>
      </button>
    );
  }

  if (field.type === 'radio') {
    const options = field.options ?? [];
    return (
      <div role="radiogroup" aria-label={label} className="flex flex-wrap items-center gap-1.5">
        {options.map(option => {
          const selected = value === option;
          return (
            <label
              key={option}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
              } ${selected ? 'border-white bg-white text-black' : 'border-white/15 text-white/70 hover:border-white/40'}`}
            >
              <input
                type="radio"
                name={inputId}
                className="sr-only"
                checked={selected}
                disabled={disabled}
                onChange={() => onChange(option)}
              />
              {option}
            </label>
          );
        })}
        {typeof value === 'string' && value && !disabled && (
          <button type="button" onClick={() => onChange('')} className="px-1.5 text-[10px] text-white/40 hover:text-white cursor-pointer">
            Clear
          </button>
        )}
      </div>
    );
  }

  if (field.type === 'dropdown' || field.type === 'option') {
    const options = field.options ?? [];
    return (
      <select id={inputId} value={text} disabled={disabled} onChange={event => onChange(event.target.value)} className={inputClass}>
        <option value="">Choose…</option>
        {text && !options.includes(text) && <option value={text}>{text}</option>}
        {options.map(option => <option key={option} value={option}>{option}</option>)}
      </select>
    );
  }

  if (field.type === 'signature') {
    return (
      <button
        type="button"
        onClick={onSign}
        className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3 py-1 text-[10px] font-mono uppercase tracking-widest text-white/70 hover:bg-white/10 hover:text-white cursor-pointer"
      >
        <PenLine className="h-3 w-3" />
        Sign here
      </button>
    );
  }

  if (field.multiline) {
    return (
      <textarea
        id={inputId}
        value={text}
        rows={3}
        maxLength={field.maxLength}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
        className={`${inputClass} resize-y`}
      />
    );
  }

  return (
    <input
      id={inputId}
      type="text"
      value={text}
      maxLength={field.maxLength}
      disabled={disabled}
      onChange={event => onChange(event.target.value)}
      className={inputClass}
    />
  );
};
