import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eraser, Loader2, Settings2, ShieldCheck, Sparkles, UserPlus, Wand2, X } from 'lucide-react';
import { useEditor } from '../../context/EditorContext';
import type { FieldMark } from '../../types';
import { fillBlanks, proposeFill, type MapperField } from '../../engine/profiles/mapper';
import { loadProfiles, rememberLastUsed, type LoadResult } from '../../engine/profiles/storage';
import { gatherFields, todayForForms } from './autofill/gather';
import { ProposalList, type PreviewRow } from './autofill/ProposalList';
import { ProfileManagerModal } from '../profiles/ProfileManagerModal';
import { SSN_NOTE } from '../profiles/ProfileEditor';

interface Preview {
  rows: PreviewRow[];
  fields: MapperField[];
  total: number;
  profileName: string;
  /** Marks the proposed boxes had before the preview, restored on discard. */
  before: Record<string, FieldMark | undefined>;
}

const button = 'inline-flex items-center justify-center gap-1.5 rounded-full border border-white/15 px-3 py-1.5 text-xs text-white/85 hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer';
const primary = 'inline-flex items-center justify-center gap-1.5 rounded-full bg-amber-300 px-3.5 py-1.5 text-xs font-semibold text-black hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer';

const LEFT_ALONE = 'Boxes whose name or printed words mention a signature, a date or a Social Security number were left alone.';

/** Phase 3: local auto-fill profiles mapped onto the open form. */
export const AutoFillTab: React.FC = () => {
  const {
    state, inspections, setFormValues, fieldMarks, setFieldMarks, focusedField, setFocusedField,
    reloadSavedSignatures,
  } = useEditor();
  const [store, setStore] = useState<LoadResult>(() => loadProfiles());
  const [selectedId, setSelectedId] = useState<string | null>(() => store.lastUsedId ?? store.profiles[0]?.id ?? null);
  const [manager, setManager] = useState<null | { create: boolean }>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [alsoBlanks, setAlsoBlanks] = useState(false);
  const fillersUsed = useRef(new Set<string>(['N/A']));
  const generation = useRef(0);
  // What is typed now, not when a slow read started.
  const valuesNow = useRef(state.formValues);
  valuesNow.current = state.formValues;

  const profile = store.profiles.find(item => item.id === selectedId) ?? null;
  const filler = profile?.defaults.naText.trim() || 'N/A';
  const fieldCount = useMemo(
    () => state.sources.reduce((total, source) => total + (inspections.get(source.sourceId)?.formFields.length ?? 0), 0),
    [state.sources, inspections],
  );

  useEffect(() => {
    setAlsoBlanks(profile?.defaults.fillBlanksWithNA ?? false);
  }, [profile?.id, profile?.defaults.fillBlanksWithNA]);

  // A different document, or boxes swapped by unlinking or fixing: the preview no longer fits.
  const sourcesKey = state.sources.map(source => `${source.sourceId}:${source.bytes.byteLength}`).join('|');
  const previewRef = useRef(preview);
  previewRef.current = preview;
  useEffect(() => {
    if (previewRef.current) discard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcesKey, inspections]);
  // Leaving the tab drops an open preview, so no amber "proposed" boxes are left behind.
  useEffect(() => () => {
    if (previewRef.current) discard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const reload = useCallback((pick?: string | null) => {
    const next = loadProfiles();
    setStore(next);
    setSelectedId(current => {
      const wanted = pick ?? current;
      return wanted && next.profiles.some(item => item.id === wanted) ? wanted : next.lastUsedId ?? next.profiles[0]?.id ?? null;
    });
  }, []);

  function choose(id: string) {
    setSelectedId(id);
    rememberLastUsed(id);
    if (preview) discard();
  }

  function restoreMarks(before: Record<string, FieldMark | undefined>, names: Iterable<string>, prev: Record<string, FieldMark>) {
    const next = { ...prev };
    for (const name of names) {
      if (next[name] !== 'proposed') continue;
      const old = before[name];
      if (old) next[name] = old;
      else delete next[name];
    }
    return next;
  }

  async function runPreview() {
    if (!profile || busy) return;
    const run = ++generation.current;
    setBusy(true);
    setNotice('');
    try {
      const { fields, total } = await gatherFields(state.sources, inspections, state.formValues);
      if (run !== generation.current) return;
      const proposals = proposeFill(fields, profile, { overwrite, today: todayForForms() });
      const byName = new Map(fields.map(field => [field.name, field]));
      const rows: PreviewRow[] = proposals.flatMap(proposal => {
        const field = byName.get(proposal.fieldName);
        return field ? [{ proposal, field, include: true, value: proposal.value }] : [];
      });
      if (!rows.length) {
        setNotice(`Nothing in "${profile.name}" matched an empty box here. Add more details to the profile, or fill this one by hand.`);
        return;
      }
      const before: Record<string, FieldMark | undefined> = {};
      for (const row of rows) before[row.proposal.fieldName] = fieldMarks[row.proposal.fieldName];
      setFieldMarks(prev => {
        const next = { ...prev };
        for (const row of rows) next[row.proposal.fieldName] = 'proposed';
        return next;
      });
      setPreview({ rows, fields, total, profileName: profile.name, before });
    } catch {
      if (run === generation.current) setNotice('Could not read this form. Try again, or fill it by hand.');
    } finally {
      if (run === generation.current) setBusy(false);
    }
  }

  function discard() {
    generation.current += 1;
    setBusy(false);
    const current = previewRef.current;
    if (!current) return;
    setFieldMarks(prev => restoreMarks(current.before, current.rows.map(row => row.proposal.fieldName), prev));
    setPreview(null);
  }

  function toggle(index: number) {
    if (!preview) return;
    const rows = preview.rows.map((row, at) => at === index ? { ...row, include: !row.include } : row);
    const name = preview.rows[index].proposal.fieldName;
    const include = rows[index].include;
    setFieldMarks(prev => include ? { ...prev, [name]: 'proposed' } : restoreMarks(preview.before, [name], prev));
    setPreview({ ...preview, rows });
  }

  function edit(index: number, value: string | boolean) {
    if (!preview) return;
    setPreview({ ...preview, rows: preview.rows.map((row, at) => at === index ? { ...row, value } : row) });
  }

  function apply() {
    if (!preview) return;
    const included = preview.rows.filter(row => row.include && (typeof row.value === 'boolean' || row.value.trim() || row.field.type !== 'text'));
    const values: Record<string, string | boolean> = {};
    for (const row of included) values[row.proposal.fieldName] = typeof row.value === 'string' ? row.value.trim() : row.value;
    let blanks: Record<string, string> = {};
    if (alsoBlanks) {
      blanks = fillBlanks(preview.fields, { ...state.formValues, ...values }, filler);
      fillersUsed.current.add(filler);
    }
    const all = { ...blanks, ...values };
    if (!Object.keys(all).length) {
      discard();
      return;
    }
    setFormValues(all, `Auto-filled from ${preview.profileName}`);
    setFieldMarks(prev => {
      const next = restoreMarks(preview.before, preview.rows.map(row => row.proposal.fieldName), prev);
      for (const name of Object.keys(blanks)) next[name] = 'na';
      for (const name of Object.keys(values)) next[name] = 'autofilled';
      return next;
    });
    const filled = Object.keys(values).length;
    const naCount = Object.keys(blanks).length;
    setNotice(`Filled ${filled} ${filled === 1 ? 'box' : 'boxes'}${naCount ? ` and put ${filler} in ${naCount} empty ${naCount === 1 ? 'box' : 'boxes'}` : ''}. Check the amber boxes before you save. Undo takes it all back.`);
    setPreview(null);
  }

  async function fillWithFiller() {
    if (busy) return;
    const run = ++generation.current;
    setBusy(true);
    setNotice('');
    try {
      // The printed words say which "Text12" is a signature, a date or an SSN box.
      const { fields } = await gatherFields(state.sources, inspections, valuesNow.current);
      if (run !== generation.current) return;
      const blanks = fillBlanks(fields, valuesNow.current, filler);
      const count = Object.keys(blanks).length;
      if (!count) {
        setNotice('There are no empty text boxes to fill.');
        return;
      }
      fillersUsed.current.add(filler);
      setFormValues(blanks, `Filled blanks with ${filler}`);
      setFieldMarks(prev => {
        const next = { ...prev };
        for (const name of Object.keys(blanks)) next[name] = 'na';
        return next;
      });
      setNotice(`Put ${filler} in ${count} empty ${count === 1 ? 'box' : 'boxes'}. ${LEFT_ALONE}`);
    } catch {
      if (run === generation.current) setNotice('Could not read this form. Try again, or fill it by hand.');
    } finally {
      if (run === generation.current) setBusy(false);
    }
  }

  const naNames = Object.entries(fieldMarks)
    .filter(([name, mark]) => {
      const value = state.formValues[name];
      return mark === 'na' && typeof value === 'string' && (value === filler || fillersUsed.current.has(value));
    })
    .map(([name]) => name);

  function removeFiller() {
    if (!naNames.length) return;
    setFormValues(Object.fromEntries(naNames.map(name => [name, ''])), `Removed ${filler}`);
    setFieldMarks(prev => {
      const next = { ...prev };
      for (const name of naNames) delete next[name];
      return next;
    });
    setNotice(`Cleared ${naNames.length} ${naNames.length === 1 ? 'box' : 'boxes'}.`);
  }

  function focus(name: string) {
    setFocusedField(name);
  }

  const managerModal = manager && (
    <ProfileManagerModal
      startWithNew={manager.create}
      selectedId={selectedId}
      onClose={pick => {
        setManager(null);
        reload(pick);
        // A backup import may have restored saved signatures.
        reloadSavedSignatures();
      }}
    />
  );

  if (fieldCount === 0) {
    return (
      <div className="space-y-3 p-4 text-xs leading-relaxed text-white/70">
        <p className="font-semibold text-white">This PDF has no fillable boxes.</p>
        <p>Auto-fill needs boxes to put your details in. Use the <span className="font-semibold text-amber-200">Fix</span> button on the left: it can add boxes on the blank lines, then come back here.</p>
      </div>
    );
  }

  const included = preview?.rows.filter(row => row.include).length ?? 0;
  const matched = preview ? new Set(preview.rows.map(row => row.proposal.fieldName)).size : 0;

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-3 border-b border-white/10 p-4">
        {store.problem && <p role="alert" className="rounded-md border border-amber-300/30 bg-amber-300/10 px-2.5 py-2 text-xs text-amber-100">{store.problem}</p>}
        {store.profiles.length === 0 ? (
          <div className="space-y-2 text-xs text-white/70">
            <p className="font-semibold text-white">No profiles yet</p>
            <p>A profile holds the details job applications ask for: name, address, past jobs, schools and your usual yes/no answers. Type them once, then fill any form in a click.</p>
            <button type="button" className={primary} onClick={() => setManager({ create: true })}>
              <UserPlus className="h-3.5 w-3.5" /> Create a profile
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-end gap-2">
              <label className="min-w-0 flex-1 text-[10px] font-mono uppercase tracking-widest text-white/50">
                Profile
                <select
                  className="mt-1 block w-full rounded-md border border-white/15 bg-black/40 px-2 py-1.5 font-sans text-xs normal-case tracking-normal text-white focus:border-amber-300/70 focus:outline-none"
                  value={selectedId ?? ''}
                  onChange={event => choose(event.target.value)}
                  disabled={busy}
                >
                  {store.profiles.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <button type="button" className={button} onClick={() => setManager({ create: false })} title="Manage profiles">
                <Settings2 className="h-3.5 w-3.5" /> Manage profiles
              </button>
            </div>
            {!preview && (
              <div className="space-y-2">
                <label className="flex items-start gap-2 text-xs text-white/70">
                  <input type="checkbox" className="mt-0.5 accent-amber-300" checked={overwrite} onChange={event => setOverwrite(event.target.checked)} />
                  Also replace what is already typed
                </label>
                <button type="button" className={primary} onClick={() => void runPreview()} disabled={!profile || busy}>
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  {busy ? 'Reading the form' : 'Preview auto-fill'}
                </button>
              </div>
            )}
          </>
        )}
        {notice && <p role="status" className="text-xs leading-relaxed text-white/75">{notice}</p>}
      </div>

      {preview ? (
        <>
          <div className="border-b border-white/10 px-4 py-2.5 text-xs text-white/75" role="status">
            Matched {matched} of {preview.total} {preview.total === 1 ? 'box' : 'boxes'}. Check the amber boxes before you save.
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
            <ProposalList rows={preview.rows} focusedField={focusedField} onToggle={toggle} onChange={edit} onFocus={focus} />
          </div>
          <div className="space-y-2 border-t border-white/10 bg-[#0b0b0e] p-3">
            <label className="flex items-start gap-2 text-xs text-white/70">
              <input type="checkbox" className="mt-0.5 accent-amber-300" checked={alsoBlanks} onChange={event => setAlsoBlanks(event.target.checked)} />
              Also put "{filler}" in the boxes left empty
            </label>
            <div className="flex gap-2">
              <button type="button" className={primary} onClick={apply} disabled={!included}>
                <Wand2 className="h-3.5 w-3.5" /> Apply {included}
              </button>
              <button type="button" className={button} onClick={discard}>
                <X className="h-3.5 w-3.5" /> Discard
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="space-y-3 p-4">
          <div className="space-y-2">
            <p className="text-[10px] font-mono uppercase tracking-widest text-white/50">Strict forms</p>
            <p className="text-xs leading-relaxed text-white/60">Some employers reject forms with empty boxes. This puts "{filler}" in every empty text box except boxes whose name or printed words mention a signature, a date or a Social Security number.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={button} onClick={() => void fillWithFiller()} disabled={busy}>
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />} Fill blanks with {filler}
              </button>
              <button type="button" className={button} onClick={removeFiller} disabled={!naNames.length}>
                <Eraser className="h-3.5 w-3.5" /> Remove {filler}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="mt-auto flex items-start gap-2 border-t border-white/10 px-4 py-3 text-[11px] leading-relaxed text-white/50">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-300/70" aria-hidden="true" />
        <p>Profiles are stored unencrypted on this device and never leave it. {SSN_NOTE}</p>
      </div>
      {managerModal}
    </div>
  );
};
