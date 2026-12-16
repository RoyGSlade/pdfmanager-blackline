import React, { useEffect, useRef, useState } from 'react';
import { Copy, Download, ShieldCheck, Trash2, Upload, UserPlus, Users, X } from 'lucide-react';
import { emptyProfile, LIMITS, type Profile } from '../../engine/profiles/schema';
import {
  backupFileName, createBackup, duplicateProfile, importBackup, loadProfiles, readSignatures, saveProfiles,
  uniqueProfileName, type ImportSummary,
} from '../../engine/profiles/storage';
import { ProfileEditor, SECTIONS, SSN_NOTE, type Edit, type Section } from './ProfileEditor';
import { buttonClass, inputClass, primaryClass, SsnWarning } from './inputs';

/** Backups bigger than this are not profiles (signatures included, they stay well under it). */
const MAX_BACKUP_BYTES = 50 * 1024 * 1024;

type Status = { kind: 'idle' } | { kind: 'saved' } | { kind: 'error'; text: string };

interface Props {
  /** Start a new profile as soon as the manager opens. */
  startWithNew?: boolean;
  /** The profile picked in the auto-fill tab; it opens first. */
  selectedId?: string | null;
  /** Gets the profile that was open last, so the auto-fill tab can pick it. */
  onClose: (pick: string | null) => void;
}

function clone(profile: Profile): Profile {
  return JSON.parse(JSON.stringify(profile)) as Profile;
}

function readText(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

/** Profiles: list, create, copy, rename, delete, edit by section, and backups. All local. */
export function ProfileManagerModal({ startWithNew = false, selectedId = null, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [initial] = useState(() => {
    const loaded = loadProfiles();
    let profiles = loaded.profiles;
    let activeId = selectedId && profiles.some(item => item.id === selectedId) ? selectedId : profiles[0]?.id ?? null;
    const create = startWithNew && profiles.length < LIMITS.profiles;
    if (create) {
      const fresh = emptyProfile(uniqueProfileName('My profile', profiles));
      profiles = [...profiles, fresh];
      activeId = fresh.id;
    }
    return { profiles, activeId, lastUsedId: loaded.lastUsedId, problem: loaded.problem, created: create };
  });
  const [profiles, setProfiles] = useState<Profile[]>(initial.profiles);
  const [activeId, setActiveId] = useState<string | null>(initial.activeId);
  const [section, setSection] = useState<Section>('personal');
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [withSignatures, setWithSignatures] = useState(false);
  const [backupNote, setBackupNote] = useState('');
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [focusName, setFocusName] = useState(initial.created);
  const list = useRef(profiles);
  const lastUsed = useRef(initial.lastUsedId);

  const active = profiles.find(item => item.id === activeId) ?? null;

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) {
      // Older browsers (and test DOMs) have no showModal; the dialog still shows, just not modal.
      if (typeof node.showModal === 'function') node.showModal();
      else node.setAttribute('open', '');
    }
    // A profile made on open is kept right away (saving the same list twice is harmless).
    if (initial.created) persist(initial.profiles);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!focusName) return;
    nameInput.current?.focus();
    nameInput.current?.select();
    setFocusName(false);
  }, [focusName, activeId]);

  function persist(next: Profile[]) {
    const result = saveProfiles(next, lastUsed.current);
    setStatus(result.ok === false ? { kind: 'error', text: result.error } : { kind: 'saved' });
  }

  function commit(next: Profile[]) {
    list.current = next;
    setProfiles(next);
    persist(next);
  }

  const edit: Edit = change => {
    const current = list.current;
    const index = current.findIndex(item => item.id === activeId);
    if (index < 0) return;
    const draft = clone(current[index]);
    change(draft);
    draft.updatedAt = Date.now();
    const next = [...current];
    next[index] = draft;
    commit(next);
  };

  /** Empty or taken names get a usable one when the person leaves the name box. */
  function settleName() {
    const current = list.current.find(item => item.id === activeId);
    if (!current) return;
    const name = uniqueProfileName(current.name.replace(/\s+/g, ' ').trim() || 'My profile', list.current, current.id);
    if (name !== current.name) edit(draft => { draft.name = name; });
  }

  function open(id: string) {
    settleName();
    setActiveId(id);
    setConfirmDelete(null);
  }

  function create() {
    settleName();
    const fresh = emptyProfile(uniqueProfileName('My profile', list.current));
    commit([...list.current, fresh]);
    setActiveId(fresh.id);
    setSection('personal');
    setConfirmDelete(null);
    setFocusName(true);
  }

  function duplicate() {
    if (!active) return;
    settleName();
    const copy = duplicateProfile(list.current.find(item => item.id === active.id) ?? active, list.current);
    const index = list.current.findIndex(item => item.id === active.id);
    const next = [...list.current];
    next.splice(index + 1, 0, copy);
    commit(next);
    setActiveId(copy.id);
    setConfirmDelete(null);
    setFocusName(true);
  }

  function remove(id: string) {
    const index = list.current.findIndex(item => item.id === id);
    if (index < 0) return;
    const next = list.current.filter(item => item.id !== id);
    if (lastUsed.current === id) lastUsed.current = null;
    commit(next);
    setActiveId(next[Math.min(index, next.length - 1)]?.id ?? null);
    setConfirmDelete(null);
  }

  function close() {
    settleName();
    onClose(activeId && list.current.some(item => item.id === activeId) ? activeId : null);
  }

  function exportBackup() {
    settleName();
    const signatures = withSignatures ? readSignatures() : null;
    const backup = createBackup(list.current, signatures);
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = backupFileName();
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    const parts = [plural(backup.profiles.length, 'profile', 'profiles')];
    if (backup.signatures) parts.push(plural(backup.signatures.length, 'signature', 'signatures'));
    setSummary(null);
    setBackupNote(`Downloaded ${link.download} with ${parts.join(' and ')}. The file is not encrypted: keep it somewhere private.`);
  }

  async function importFile(file: File | undefined) {
    if (!file) return;
    setBackupNote('');
    if (file.size > MAX_BACKUP_BYTES) {
      setSummary({ ok: false, added: 0, replaced: 0, skipped: 0, signaturesAdded: 0, signaturesReplaced: 0, problems: [], message: 'That file is too big to be a profile backup.' });
      return;
    }
    let text: string;
    try {
      text = await readText(file);
    } catch {
      setSummary({ ok: false, added: 0, replaced: 0, skipped: 0, signaturesAdded: 0, signaturesReplaced: 0, problems: [], message: 'That file could not be read.' });
      return;
    }
    const result = importBackup(text);
    setSummary(result);
    if (!result.ok) return;
    const loaded = loadProfiles();
    list.current = loaded.profiles;
    setProfiles(loaded.profiles);
    lastUsed.current = loaded.lastUsedId;
    setStatus({ kind: 'saved' });
    if (!loaded.profiles.some(item => item.id === activeId)) setActiveId(loaded.profiles[0]?.id ?? null);
    setConfirmDelete(null);
  }

  const atLimit = profiles.length >= LIMITS.profiles;
  const notes = summary ? summary.problems.filter(line => line !== summary.message) : [];
  const problem = status.kind === 'error' ? status.text : initial.problem;

  return (
    <dialog
      ref={dialog}
      aria-label="Manage profiles"
      onCancel={event => { event.preventDefault(); close(); }}
      onKeyDown={event => event.stopPropagation()}
      className="m-auto max-h-[calc(100dvh-1rem)] w-[min(64rem,calc(100%-1rem))] max-w-none overflow-hidden rounded-2xl border border-white/15 bg-[#0b1112] p-0 text-white shadow-2xl backdrop:bg-black/80"
    >
      <div className="flex h-[min(46rem,calc(100dvh-1rem))] flex-col">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-white/10 p-4 sm:px-6">
          <div className="flex min-w-0 items-start gap-3">
            <Users className="mt-1 size-5 shrink-0 text-amber-300" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="text-lg font-semibold">Profiles</h2>
              <p className="text-sm text-slate-300">Details you type once and reuse on job applications.</p>
            </div>
          </div>
          <button type="button" className={buttonClass} aria-label="Close profiles" onClick={close}><X className="size-4" /></button>
        </header>

        <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[15rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)]">
          <aside className="flex max-h-[35dvh] min-h-0 flex-col gap-4 overflow-y-auto border-b border-white/10 p-4 md:max-h-none md:border-b-0 md:border-r">
            <div className="space-y-2">
              <h3 className="text-[10px] font-mono uppercase tracking-widest text-white/50">Your profiles</h3>
              {profiles.length ? (
                <ul className="space-y-1" aria-label="Profiles">
                  {profiles.map(item => (
                    <li key={item.id}>
                      <button
                        type="button"
                        aria-current={item.id === activeId ? 'true' : undefined}
                        onClick={() => open(item.id)}
                        className={`w-full truncate rounded-lg px-3 py-2 text-left text-sm cursor-pointer ${
                          item.id === activeId ? 'bg-amber-300/15 text-amber-100 ring-1 ring-amber-300/40' : 'text-white/80 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        {item.name || 'Untitled'}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-white/50">None yet.</p>
              )}
              <button type="button" className={`${buttonClass} w-full`} onClick={create} disabled={atLimit}
                title={atLimit ? `This device holds at most ${LIMITS.profiles} profiles` : undefined}>
                <UserPlus className="size-4" /> New profile
              </button>
            </div>

            <div className="space-y-2 border-t border-white/10 pt-4">
              <h3 className="text-[10px] font-mono uppercase tracking-widest text-white/50">Backup</h3>
              <p className="text-xs text-white/50">Save your profiles to a file, or bring them back on another browser.</p>
              <label className="flex items-start gap-2 text-xs text-white/75">
                <input type="checkbox" className="mt-0.5 accent-amber-300" checked={withSignatures} onChange={event => setWithSignatures(event.target.checked)} />
                Include saved signatures
              </label>
              <button type="button" className={`${buttonClass} w-full`} onClick={exportBackup} disabled={!profiles.length && !withSignatures}>
                <Download className="size-4" /> Export backup
              </button>
              <button type="button" className={`${buttonClass} w-full`} onClick={() => fileInput.current?.click()}>
                <Upload className="size-4" /> Import backup
              </button>
              <input
                ref={fileInput}
                type="file"
                accept=".json,application/json"
                className="hidden"
                aria-label="Backup file to import"
                onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  void importFile(file);
                }}
              />
              {backupNote && <p role="status" className="text-xs text-emerald-200/90">{backupNote}</p>}
              {summary && (
                <div role="status" className="space-y-1 text-xs">
                  <p className={summary.ok ? 'text-emerald-200/90' : 'text-amber-300'}>{summary.message}</p>
                  {notes.length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-4 text-white/55">
                      {notes.slice(0, 6).map(line => <li key={line}>{line}</li>)}
                      {notes.length > 6 && <li>And {notes.length - 6} more notes.</li>}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </aside>

          <section className="flex min-h-0 flex-col" aria-label="Profile details">
            {problem && (
              <p role="alert" className="mx-4 mt-4 rounded-md border border-amber-300/30 bg-amber-300/10 px-3 py-2 text-xs text-amber-100 sm:mx-6">{problem}</p>
            )}
            {!active ? (
              <div className="m-auto max-w-sm space-y-3 p-6 text-center text-sm text-white/70">
                <p className="font-semibold text-white">No profiles yet</p>
                <p>Make one with your name, address, past jobs, schools and usual yes/no answers. Or import a backup.</p>
                <button type="button" className={primaryClass} onClick={create}><UserPlus className="size-4" /> Create a profile</button>
              </div>
            ) : (
              <>
                <div className="shrink-0 space-y-3 border-b border-white/10 px-4 py-3 sm:px-6">
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="min-w-[12rem] flex-1 text-xs text-white/60">
                      Profile name
                      <input
                        ref={nameInput}
                        className={`${inputClass} mt-1`}
                        value={active.name}
                        maxLength={LIMITS.profileName}
                        spellCheck={false}
                        onChange={event => edit(draft => { draft.name = event.target.value; })}
                        onBlur={settleName}
                      />
                    </label>
                    <button type="button" className={buttonClass} onClick={duplicate} disabled={atLimit} title="Make a copy to change for another kind of job">
                      <Copy className="size-4" /> Duplicate
                    </button>
                    <button type="button" className={buttonClass} onClick={() => setConfirmDelete(active.id)} aria-label={`Delete ${active.name}`}>
                      <Trash2 className="size-4" /> Delete
                    </button>
                  </div>
                  <SsnWarning value={active.name} />
                  {confirmDelete === active.id && (
                    <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-400/40 bg-rose-400/10 px-3 py-2 text-sm">
                      <span className="min-w-0 flex-1 text-rose-100">Delete "{active.name}"? This can't be undone.</span>
                      <button type="button" className={`${buttonClass} border-rose-300/50 text-rose-100 hover:bg-rose-400/20`} onClick={() => remove(active.id)}>
                        <Trash2 className="size-4" /> Delete profile
                      </button>
                      <button type="button" className={buttonClass} onClick={() => setConfirmDelete(null)}>Keep it</button>
                    </div>
                  )}
                  <div role="tablist" aria-label="Profile sections" className="flex flex-wrap gap-1">
                    {SECTIONS.map(item => {
                      const count = item.id === 'employment' ? active.employment.length : item.id === 'references' ? active.references.length : 0;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="tab"
                          id={`profile-tab-${item.id}`}
                          aria-selected={section === item.id}
                          aria-controls="profile-section"
                          onClick={() => setSection(item.id)}
                          className={`rounded-full px-3 py-1.5 text-xs cursor-pointer ${
                            section === item.id ? 'bg-white font-semibold text-black' : 'text-white/65 hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          {item.label}{count ? ` (${count})` : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div id="profile-section" role="tabpanel" aria-labelledby={`profile-tab-${section}`} className="relative min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
                  <ProfileEditor profile={active} section={section} edit={edit} />
                </div>
              </>
            )}
          </section>
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-white/10 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 flex-1 items-start gap-2 text-xs leading-relaxed text-white/55">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-300/80" aria-hidden="true" />
            <p>
              Profiles are stored unencrypted in this browser on this device and are never sent anywhere. {SSN_NOTE}
              {status.kind === 'saved' && <span className="ml-1 text-emerald-200/80">Changes saved.</span>}
            </p>
          </div>
          <button type="button" className={primaryClass} onClick={close}>Done</button>
        </footer>
      </div>
    </dialog>
  );
}
