import React, { useId } from 'react';
import { looksLikeSsn, type YesNo } from '../../engine/profiles/schema';

export const inputClass = 'w-full rounded-md border border-white/15 bg-black/40 px-2.5 py-1.5 text-sm text-white placeholder:text-white/30 focus:border-amber-300/70 focus:outline-none';
export const buttonClass = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-white/15 px-3 text-sm text-white/85 hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer';
export const primaryClass = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-amber-300 px-3 text-sm font-semibold text-black hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer';
export const iconButtonClass = 'grid size-8 place-items-center rounded-md text-white/60 hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-30 cursor-pointer';

export function SsnWarning({ value }: { value: string }) {
  if (!looksLikeSsn(value)) return null;
  return <p className="mt-1 text-xs text-rose-300">That looks like a Social Security number. It will not be saved.</p>;
}

export function TextField({
  label, value, onChange, maxLength, hint, placeholder, wide, type = 'text', autoComplete = 'off',
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  hint?: string;
  placeholder?: string;
  wide?: boolean;
  type?: 'text' | 'email' | 'tel';
  autoComplete?: string;
}) {
  const id = useId();
  return (
    <div className={wide ? 'sm:col-span-2' : undefined}>
      <label htmlFor={id} className="mb-1 block text-xs text-white/60">{label}</label>
      <input
        id={id}
        type={type}
        className={inputClass}
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        autoComplete={autoComplete}
        spellCheck={false}
        onChange={event => onChange(event.target.value)}
      />
      {hint && <p className="mt-1 text-xs text-white/40">{hint}</p>}
      <SsnWarning value={value} />
    </div>
  );
}

export function AreaField({
  label, value, onChange, maxLength, hint, rows = 3,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  hint?: string;
  rows?: number;
}) {
  const id = useId();
  return (
    <div className="sm:col-span-2">
      <label htmlFor={id} className="mb-1 block text-xs text-white/60">{label}</label>
      <textarea
        id={id}
        className={`${inputClass} resize-y`}
        rows={rows}
        value={value}
        maxLength={maxLength}
        onChange={event => onChange(event.target.value)}
      />
      {hint && <p className="mt-1 text-xs text-white/40">{hint}</p>}
      <SsnWarning value={value} />
    </div>
  );
}

const CHOICES: { value: YesNo; text: string }[] = [
  { value: 'yes', text: 'Yes' },
  { value: 'no', text: 'No' },
  { value: '', text: 'Not set' },
];

/** Yes / No / Not set as three native radios styled as one control. */
export function YesNoField({ label, value, onChange, hint }: {
  label: string;
  value: YesNo;
  onChange: (value: YesNo) => void;
  hint?: string;
}) {
  const name = useId();
  return (
    <fieldset className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 py-1">
      <legend className="sr-only">{label}</legend>
      <span aria-hidden="true" className="min-w-0 flex-1 text-sm text-white/80">
        {label}
        {hint && <span className="block text-xs text-white/40">{hint}</span>}
      </span>
      <span className="inline-flex shrink-0 overflow-hidden rounded-lg border border-white/15">
        {CHOICES.map(choice => (
          <label
            key={choice.value || 'unset'}
            className={`relative cursor-pointer px-2.5 py-1 text-xs transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-amber-300 ${
              value === choice.value
                ? choice.value ? 'bg-amber-300 font-semibold text-black' : 'bg-white/15 text-white'
                : 'text-white/60 hover:bg-white/10 hover:text-white'
            }`}
          >
            <input
              type="radio"
              className="sr-only"
              name={name}
              value={choice.value}
              checked={value === choice.value}
              onChange={() => onChange(choice.value)}
            />
            {choice.text}
          </label>
        ))}
      </span>
    </fieldset>
  );
}

export function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-3 sm:grid-cols-2">{children}</div>;
}

export function Group({ title, note, children, actions }: {
  title: string;
  note?: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <section className="space-y-3 rounded-xl border border-white/10 bg-white/[0.02] p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-white">{title}</h4>
          {note && <p className="mt-0.5 text-xs text-white/50">{note}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
