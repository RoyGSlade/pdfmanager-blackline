import { FIELD_KINDS, type Block, type FieldKind, type KvRow } from '../../engine/rebuild/model';

const input = 'w-full min-h-9 rounded-md border border-white/15 bg-[#101415] px-2.5 py-1.5 text-sm text-white placeholder:text-slate-500 focus:border-sky-300 focus:outline-none';
const small = 'min-h-9 rounded-md border border-white/15 bg-[#101415] px-2 text-xs text-white focus:border-sky-300 focus:outline-none';

const KIND_LABELS: Record<FieldKind, string> = {
  text: 'Text',
  multiline: 'Several lines',
  date: 'Date',
  phone: 'Phone',
  email: 'Email',
};

function KindSelect({ value, onChange, label }: { value: FieldKind; onChange: (kind: FieldKind) => void; label: string }) {
  return (
    <select aria-label={label} className={small} value={value} onChange={event => onChange(event.target.value as FieldKind)}>
      {FIELD_KINDS.map(kind => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}
    </select>
  );
}

function FieldNote({ name }: { name?: string }) {
  return name
    ? <p className="truncate text-[11px] text-slate-400" title={name}>Box: {name}</p>
    : <p className="text-[11px] text-slate-500">New box (not in the original form)</p>;
}

function RowsEditor({ rows, onChange, what }: { rows: KvRow[]; onChange: (rows: KvRow[]) => void; what: string }) {
  return (
    <div className="space-y-2">
      {rows.map((row, index) => (
        <div key={index} className="space-y-1 rounded-md border border-white/10 p-2">
          <div className="flex gap-2">
            <input
              className={input}
              aria-label={`${what} ${index + 1} label`}
              placeholder={row.label ? '' : 'Writing line (no label)'}
              value={row.label}
              onChange={event => onChange(rows.map((item, at) => (at === index ? { ...item, label: event.target.value } : item)))}
            />
            <KindSelect
              label={`${what} ${index + 1} answer type`}
              value={row.kind}
              onChange={kind => onChange(rows.map((item, at) => (at === index ? { ...item, kind } : item)))}
            />
          </div>
          <FieldNote name={row.fieldName} />
        </div>
      ))}
    </div>
  );
}

/** The text and settings of one block. Field names are shown, never edited. */
export function BlockEditor({ block, onChange }: { block: Block; onChange: (next: Block) => void }) {
  switch (block.type) {
    case 'heading':
      return (
        <div className="space-y-2">
          <input className={input} aria-label="Heading text" value={block.text} onChange={event => onChange({ ...block, text: event.target.value })} />
          <label className="flex items-center gap-2 text-xs text-slate-300">
            Size
            <select className={small} value={block.level} onChange={event => onChange({ ...block, level: Number(event.target.value) as 1 | 2 | 3 })}>
              <option value={1}>Title</option>
              <option value={2}>Section heading</option>
              <option value={3}>Small heading</option>
            </select>
          </label>
        </div>
      );
    case 'paragraph':
      return (
        <textarea
          className={`${input} min-h-28 leading-relaxed`}
          aria-label="Text"
          value={block.text}
          onChange={event => onChange({ ...block, text: event.target.value })}
        />
      );
    case 'field':
      return (
        <div className="space-y-1">
          <div className="flex gap-2">
            <input className={input} aria-label="Label" value={block.label} onChange={event => onChange({ ...block, label: event.target.value })} />
            <KindSelect label="Answer type" value={block.kind} onChange={kind => onChange({ ...block, kind })} />
          </div>
          <FieldNote name={block.fieldName} />
        </div>
      );
    case 'kvTable':
      return (
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-xs text-slate-300">
            Columns
            <select className={small} value={block.columns} onChange={event => onChange({ ...block, columns: Number(event.target.value) as 1 | 2 })}>
              <option value={1}>One</option>
              <option value={2}>Two</option>
            </select>
          </label>
          <RowsEditor rows={block.rows} what="Row" onChange={rows => onChange({ ...block, rows })} />
        </div>
      );
    case 'choice':
      return (
        <div className="space-y-2">
          <textarea className={`${input} min-h-16`} aria-label="Question" value={block.question}
            onChange={event => onChange({ ...block, question: event.target.value })} />
          <label className="flex items-center gap-2 text-xs text-slate-300">
            Answers
            <select className={small} value={block.multiple ? 'many' : 'one'} onChange={event => onChange({ ...block, multiple: event.target.value === 'many' })}>
              <option value="one">Pick one</option>
              <option value="many">Tick any</option>
            </select>
          </label>
          {block.options.map((option, index) => (
            <input
              key={index}
              className={input}
              aria-label={`Option ${index + 1}`}
              value={option.label}
              onChange={event => onChange({
                ...block,
                options: block.options.map((item, at) => (at === index ? { ...item, label: event.target.value } : item)),
              })}
            />
          ))}
          {block.multiple ? null : <FieldNote name={block.fieldName} />}
          {block.details?.length ? (
            <>
              <p className="text-xs text-slate-300">Write-in lines</p>
              <RowsEditor rows={block.details} what="Write-in" onChange={details => onChange({ ...block, details })} />
            </>
          ) : null}
        </div>
      );
    case 'signature':
      return (
        <div className="space-y-2">
          <input className={input} aria-label="Signature caption" value={block.label} onChange={event => onChange({ ...block, label: event.target.value })} />
          <FieldNote name={block.fieldName} />
          <input className={input} aria-label="Date caption" placeholder="Date" value={block.dateLabel}
            onChange={event => onChange({ ...block, dateLabel: event.target.value })} />
          <FieldNote name={block.dateFieldName} />
        </div>
      );
    case 'table':
      return (
        <div className="space-y-2">
          <p className="text-xs text-slate-300">Column headings</p>
          {block.headers.map((header, index) => (
            <input key={index} className={input} aria-label={`Column ${index + 1} heading`} value={header}
              onChange={event => onChange({ ...block, headers: block.headers.map((item, at) => (at === index ? event.target.value : item)) })} />
          ))}
          <p className="text-xs text-slate-400">
            {block.rows.length} {block.rows.length === 1 ? 'row' : 'rows'}; empty cells are places to write.
          </p>
          {block.rows.map((row, rowIndex) => row.map((cell, cellIndex) => (cell.text !== undefined && cell.text !== '' ? (
            <input
              key={`${rowIndex}-${cellIndex}`}
              className={input}
              aria-label={`Row ${rowIndex + 1}, column ${cellIndex + 1}`}
              value={cell.text}
              onChange={event => onChange({
                ...block,
                rows: block.rows.map((items, at) => (at === rowIndex
                  ? items.map((item, position) => (position === cellIndex ? { ...item, text: event.target.value } : item))
                  : items)),
              })}
            />
          ) : null)))}
        </div>
      );
  }
}
