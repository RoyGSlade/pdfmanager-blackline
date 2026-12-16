import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Search, ShieldCheck, Unlink, X } from 'lucide-react';
import { useEditor } from '../../context/EditorContext';
import { buildInventory, fieldLabel, isFilled, type InventoryEntry } from '../../engine/forms/inventory';
import { describeSanitize } from '../../engine/forms/sanitize';
import { unlinkAll, unlinkField } from '../../engine/forms/unlink';
import { FieldEntry, MARK_STYLES } from './fields/FieldEntry';
import { announceFieldFocus, onFieldFocus, scrollToBox, scrollToEntry } from './fields/focusSync';
import { fieldFit } from './fields/fit';
import { requestSignBox, requestSignTool } from './fields/signTool';

interface Section {
  key: string;
  title: string;
  sourceId: string;
  pageId?: string;
  entries: InventoryEntry[];
}

/** Every fillable box grouped by page in reading order, editable in place. */
export const FieldsTab: React.FC = () => {
  const {
    state,
    inspections,
    setFormFieldValue,
    fieldMarks,
    focusedField,
    setFocusedField,
    replaceSourceBytes,
    setMode,
    setTool,
    setSelectedPage,
  } = useEditor();
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  const sections = useMemo(() => {
    const inventories = new Map(state.sources.map(source => [
      source.sourceId, buildInventory(inspections.get(source.sourceId)?.formFields ?? []),
    ]));
    const seen = new Set<string>();
    const result: Section[] = [];
    state.pages.forEach((page, index) => {
      if (page.isBlank) return;
      const key = `${page.sourceId}:${page.sourcePageIndex}`;
      if (seen.has(key)) return;
      seen.add(key);
      const group = inventories.get(page.sourceId)?.find(item => item.pageIndex === page.sourcePageIndex);
      if (group) result.push({ key, title: `Page ${index + 1}`, sourceId: page.sourceId, pageId: page.pageId, entries: group.entries });
    });
    for (const source of state.sources) {
      const other = inventories.get(source.sourceId)?.find(item => item.pageIndex === null);
      if (other) result.push({ key: `${source.sourceId}:other`, title: 'Other boxes', sourceId: source.sourceId, entries: other.entries });
    }
    return result;
  }, [state.pages, state.sources, inspections]);

  const fields = useMemo(() => {
    const byName = new Map<string, { sourceId: string; linked: boolean }>();
    for (const source of state.sources) {
      for (const field of inspections.get(source.sourceId)?.formFields ?? []) {
        if (field.type === 'button' || byName.has(field.name)) continue;
        byName.set(field.name, { sourceId: source.sourceId, linked: !!field.linked && field.type !== 'radio' });
      }
    }
    return byName;
  }, [state.sources, inspections]);

  const total = fields.size;
  const filled = [...fields.keys()].filter(name => isFilled(state.formValues[name])).length;
  const linkedSources = [...new Set([...fields.values()].filter(field => field.linked).map(field => field.sourceId))];
  const linkedCount = [...fields.values()].filter(field => field.linked).length;
  const repairs = state.sources
    .map(source => describeSanitize(inspections.get(source.sourceId)?.repairs))
    .filter(Boolean);
  const boxFixes = state.sources.reduce((total, source) => total + (source.boxFixes ?? 0), 0);
  const notes = [
    ...repairs.map(line => `${line} Your file on disk is never changed.`),
    ...(boxFixes
      ? [`Your file on disk is never changed; this copy includes ${boxFixes} box ${boxFixes === 1 ? 'fix' : 'fixes'} (unlinked boxes). Undo puts them back.`]
      : []),
  ];
  const hasMarks = Object.keys(fieldMarks).length > 0;

  // The page asked for a box: open its section and bring its entry into view.
  useEffect(() => onFieldFocus(focus => {
    if (focus.origin !== 'page') return;
    const section = sections.find(item => item.entries.some(entry => entry.name === focus.name));
    if (section && collapsed.has(section.key)) {
      setCollapsed(prev => {
        const next = new Set(prev);
        next.delete(section.key);
        return next;
      });
      requestAnimationFrame(() => scrollToEntry(focus.name, focus.widgetIndex));
    } else {
      scrollToEntry(focus.name, focus.widgetIndex);
    }
  }), [sections, collapsed]);

  const needle = query.trim().toLowerCase();
  const matches = (entry: InventoryEntry) => {
    if (!needle) return true;
    const value = state.formValues[entry.name];
    return [fieldLabel(entry.field), entry.name, entry.field.tooltip ?? '', typeof value === 'string' ? value : '']
      .some(text => text.toLowerCase().includes(needle));
  };

  const focusEntry = (entry: InventoryEntry, section: Section) => {
    if (focusedField !== entry.name) setFocusedField(entry.name);
    if (section.pageId && entry.widgetIndex >= 0) {
      setSelectedPage(section.pageId);
      scrollToBox(entry.name, entry.widgetIndex);
      announceFieldFocus({ name: entry.name, widgetIndex: entry.widgetIndex, origin: 'panel' });
    }
  };

  const runUnlink = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    setError('');
    try {
      await work();
    } catch (err) {
      console.error('Unlink failed:', err);
      setError('Could not unlink those boxes. The form was left as it was.');
    } finally {
      setBusy(null);
    }
  };

  const unlinkOne = (entry: InventoryEntry, sourceId: string) => runUnlink(entry.name, async () => {
    const source = state.sources.find(item => item.sourceId === sourceId);
    if (!source) return;
    const result = await unlinkField(source.bytes, entry.name);
    if (!result.split) return;
    await replaceSourceBytes(sourceId, result.bytes, {
      description: `Unlinked ${fieldLabel(entry.field)}`,
      renamed: result.renamed,
    });
  });

  const unlinkEverything = () => runUnlink('*', async () => {
    for (const sourceId of linkedSources) {
      const source = state.sources.find(item => item.sourceId === sourceId);
      if (!source) continue;
      const result = await unlinkAll(source.bytes);
      if (!result.split) continue;
      await replaceSourceBytes(sourceId, result.bytes, { description: 'Unlinked all shared boxes', renamed: result.renamed });
    }
  });

  // "Sign here": the page view puts the signature in this box, asking for one first if none is ready.
  const sign = (entry: InventoryEntry, section: Section) => {
    focusEntry(entry, section);
    if (section.pageId && entry.widgetIndex >= 0) {
      requestSignBox({ pageId: section.pageId, name: entry.name, widgetIndex: entry.widgetIndex });
      return;
    }
    // A box with no place on a page: just pick the signature tool.
    setMode('form');
    if (state.activeTool !== 'signature') {
      requestSignTool('signature');
      setTool('signature');
    }
  };

  if (total === 0) {
    return (
      <div className="space-y-3 p-4 text-xs leading-relaxed text-white/60">
        <p>This PDF has no fillable boxes. Pick a tool and click on the page to place text, ticks, dates or a signature.</p>
        {repairs.map(line => <p key={line} className="text-white/40">{line}</p>)}
      </div>
    );
  }

  const visibleSections = sections
    .map(section => ({ ...section, shown: section.entries.filter(matches) }))
    .filter(section => section.shown.length > 0);

  return (
    <div className="flex min-h-full flex-col">
      <div className="sticky top-0 z-10 space-y-2.5 border-b border-white/10 bg-[#0b0b0e]/95 px-4 py-3 backdrop-blur">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-white/80">
            <span className="font-semibold text-white">{filled}</span> of {total} filled
          </p>
          {linkedCount > 0 && (
            <button
              type="button"
              onClick={unlinkEverything}
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 rounded-full border border-sky-300/40 px-2.5 py-1 text-[10px] font-mono uppercase tracking-widest text-sky-100 hover:bg-sky-300/10 disabled:opacity-50 cursor-pointer"
              title="Give every box its own answer"
            >
              {busy === '*' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Unlink className="h-3 w-3" />}
              Unlink all ({linkedCount})
            </button>
          )}
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
          <div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${total ? (filled / total) * 100 : 0}%` }} />
        </div>
        <label className="flex items-center gap-2 rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 focus-within:border-white/50">
          <Search className="h-3.5 w-3.5 shrink-0 text-white/40" />
          <input
            type="text"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Filter boxes"
            aria-label="Filter boxes"
            className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder:text-white/30 focus:outline-none"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="Clear filter" className="text-white/40 hover:text-white cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </label>
        {notes.map(line => (
          <p key={line} className="flex items-start gap-1.5 text-[10px] leading-snug text-emerald-200/80">
            <ShieldCheck className="mt-px h-3 w-3 shrink-0" />
            <span>{line}</span>
          </p>
        ))}
        {hasMarks && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-white/50" aria-label="Legend">
            <span className="inline-flex items-center gap-1.5">
              <span className={`h-2.5 w-2.5 rounded-sm border ${MARK_STYLES.autofilled.chip}`} /> Suggested or auto-filled: check it
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className={`h-2.5 w-2.5 rounded-sm border ${MARK_STYLES.na.chip}`} /> N/A
            </span>
          </div>
        )}
        {error && <p role="alert" className="text-[10px] text-rose-300">{error}</p>}
      </div>

      <div className="flex-1 space-y-3 px-3 py-3">
        {visibleSections.length === 0 && (
          <p className="px-1 text-xs text-white/40">No boxes match “{query}”.</p>
        )}
        {visibleSections.map(section => {
          const isCollapsed = collapsed.has(section.key) && !needle;
          const sectionFilled = section.entries.filter(entry => isFilled(state.formValues[entry.name])).length;
          const inspection = inspections.get(section.sourceId);
          return (
            <section key={section.key} aria-label={section.title}>
              <button
                type="button"
                onClick={() => setCollapsed(prev => {
                  const next = new Set(prev);
                  if (next.has(section.key)) next.delete(section.key);
                  else next.add(section.key);
                  return next;
                })}
                aria-expanded={!isCollapsed}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-left hover:bg-white/5 cursor-pointer"
              >
                <span className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-[0.18em] text-white/60">
                  {isCollapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  {section.title} · {section.entries.length} {section.entries.length === 1 ? 'box' : 'boxes'}
                </span>
                <span className="text-[10px] font-mono text-white/40">{sectionFilled}/{section.entries.length}</span>
              </button>
              {!isCollapsed && (
                <div className="mt-1.5 space-y-1.5">
                  {section.shown.map(entry => {
                    const value = state.formValues[entry.name] ?? entry.field.value;
                    const fit = entry.field.type === 'text' && typeof value === 'string' && value
                      ? fieldFit(entry.field, value, inspection?.textSizes)
                      : undefined;
                    return (
                      <FieldEntry
                        key={entry.key}
                        entry={entry}
                        value={value}
                        mark={fieldMarks[entry.name]}
                        focused={focusedField === entry.name}
                        fit={fit}
                        unlinking={busy === entry.name || busy === '*'}
                        onChange={next => setFormFieldValue(entry.name, next)}
                        onFocus={() => focusEntry(entry, section)}
                        onUnlink={entry.linked ? () => unlinkOne(entry, section.sourceId) : undefined}
                        onSign={() => sign(entry, section)}
                      />
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
};
