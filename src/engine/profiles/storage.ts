// Profiles live in this browser's localStorage, unencrypted, and nowhere else.
// Backups are plain JSON files the person downloads and keeps themselves.
import type { SavedSignature } from '../../types';
import { generateId } from '../../utils/crypto';
import { cleanProfile, LIMITS, parseProfile, type Profile } from './schema';

export const PROFILES_KEY = 'pdfmanager_profiles_v1';
/** The signature vault's own key (owned by EditorContext). */
export const SIGNATURES_KEY = 'pdfmanager_blackline_signatures_v1';
const DAMAGED_KEY = `${PROFILES_KEY}_damaged`;

const BACKUP_KIND = 'pdfmanager-backup';
const BACKUP_VERSION = 1;
const MAX_SIGNATURES = 50;
const MAX_SIGNATURE_CHARS = 3_000_000;

export interface LoadResult {
  profiles: Profile[];
  lastUsedId: string | null;
  /** Set when something could not be read; the app keeps working without it. */
  problem?: string;
}

export type SaveResult = { ok: true } | { ok: false; error: string };

export interface BackupFile {
  kind: typeof BACKUP_KIND;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  profiles: Profile[];
  signatures?: SavedSignature[];
}

export interface ImportSummary {
  ok: boolean;
  added: number;
  replaced: number;
  skipped: number;
  signaturesAdded: number;
  signaturesReplaced: number;
  /** Plain-language notes: what was fixed, left out or failed. */
  problems: string[];
  /** One line for the UI. */
  message: string;
}

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    // Some browsers throw on access when storage is blocked.
    return undefined;
  }
}

function isQuotaError(error: unknown) {
  if (!(error instanceof Error) && !(typeof DOMException !== 'undefined' && error instanceof DOMException)) return false;
  const { name, code } = error as DOMException;
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014;
}

function saveError(error: unknown, what: string): string {
  if (isQuotaError(error)) {
    return `This browser's storage is full, so the ${what} could not be saved. Export a backup, then delete old profiles or saved signatures.`;
  }
  return `The ${what} could not be saved on this device${error instanceof Error && error.message ? ` (${error.message})` : ''}.`;
}

/** Reads every saved profile. Never throws; damaged data is set aside, not lost. */
export function loadProfiles(storage = defaultStorage()): LoadResult {
  if (!storage) return { profiles: [], lastUsedId: null, problem: 'This browser is blocking storage, so profiles cannot be saved here.' };
  let raw: string | null;
  try {
    raw = storage.getItem(PROFILES_KEY);
  } catch {
    return { profiles: [], lastUsedId: null, problem: 'This browser is blocking storage, so profiles cannot be read here.' };
  }
  if (!raw) return { profiles: [], lastUsedId: null };

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    keepDamaged(storage, raw);
    return { profiles: [], lastUsedId: null, problem: 'Saved profiles were damaged and could not be read. A copy was set aside, so saving new ones will not lose it.' };
  }
  const list = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as { profiles?: unknown }).profiles)
    ? (data as { profiles: unknown[] }).profiles : null;
  if (!list) {
    keepDamaged(storage, raw);
    return { profiles: [], lastUsedId: null, problem: 'Saved profiles were in an unknown format. A copy was set aside.' };
  }
  const profiles: Profile[] = [];
  let unreadable = 0;
  for (const item of list) {
    const { profile } = parseProfile(item);
    if (profile && !profiles.some(other => other.id === profile.id)) profiles.push(profile);
    else unreadable += 1;
  }
  if (unreadable) keepDamaged(storage, raw);
  const stored = (data as { lastUsedId?: unknown }).lastUsedId;
  const lastUsedId = typeof stored === 'string' && profiles.some(profile => profile.id === stored) ? stored : null;
  return {
    profiles,
    lastUsedId,
    problem: unreadable ? `${unreadable} saved ${unreadable === 1 ? 'profile' : 'profiles'} could not be read and ${unreadable === 1 ? 'was' : 'were'} skipped.` : undefined,
  };
}

function keepDamaged(storage: Storage, raw: string) {
  try {
    if (storage.getItem(DAMAGED_KEY) === null) storage.setItem(DAMAGED_KEY, raw);
  } catch {
    // Out of room: nothing more can be done without losing something.
  }
}

/** Replaces the saved list. Every profile is cleaned first, so nothing unsafe is stored. */
export function saveProfiles(profiles: Profile[], lastUsedId: string | null = null, storage = defaultStorage()): SaveResult {
  if (!storage) return { ok: false, error: 'This browser is blocking storage, so profiles cannot be saved here.' };
  const clean = profiles.slice(0, LIMITS.profiles).map(cleanProfile);
  try {
    storage.setItem(PROFILES_KEY, JSON.stringify({ version: 1, lastUsedId, profiles: clean }));
    return { ok: true };
  } catch (error) {
    return { ok: false, error: saveError(error, 'profile') };
  }
}

/** Remembers which profile was picked last, without touching the profiles. */
export function rememberLastUsed(id: string | null, storage = defaultStorage()): SaveResult {
  const { profiles, problem } = loadProfiles(storage);
  if (problem && !profiles.length) return { ok: false, error: problem };
  return saveProfiles(profiles, id, storage);
}

/** Adds or replaces a profile (matched by id), keeping the list order. */
export function upsertProfile(profiles: Profile[], profile: Profile): Profile[] {
  const index = profiles.findIndex(item => item.id === profile.id);
  if (index < 0) return [...profiles, profile];
  const next = [...profiles];
  next[index] = profile;
  return next;
}

/** "Work profile" -> "Work profile (2)" when the name is taken. */
export function uniqueProfileName(name: string, profiles: Profile[], ignoreId?: string) {
  const taken = new Set(profiles.filter(profile => profile.id !== ignoreId).map(profile => profile.name.toLowerCase()));
  const base = name.trim().replace(/\s+\(\d+\)$/, '') || 'My profile';
  if (!taken.has(name.trim().toLowerCase()) && name.trim()) return name.trim();
  for (let n = 2; ; n += 1) {
    const candidate = `${base} (${n})`.slice(0, LIMITS.profileName);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export function duplicateProfile(profile: Profile, profiles: Profile[], now = Date.now()): Profile {
  const copy = JSON.parse(JSON.stringify(profile)) as Profile;
  return {
    ...copy,
    id: generateId('prof'),
    name: uniqueProfileName(`${profile.name} (copy)`, profiles),
    createdAt: now,
    updatedAt: now,
    defaults: { ...copy.defaults, custom: copy.defaults.custom.map(item => ({ ...item, id: generateId('q') })) },
  };
}

// ---------------------------------------------------------------------------
// Signatures (read-only here, except when a backup brings some back).

function parseSignature(value: unknown): SavedSignature | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== 'string' || !/^[\w-]{1,64}$/.test(item.id)) return null;
  if (typeof item.dataUrl !== 'string' || item.dataUrl.length > MAX_SIGNATURE_CHARS) return null;
  // Raster images only: an SVG can carry scripts.
  if (!/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(item.dataUrl)) return null;
  const type = item.type === 'drawn' || item.type === 'typed' || item.type === 'imported' ? item.type : 'imported';
  return {
    id: item.id,
    title: typeof item.title === 'string' ? item.title.slice(0, 80) : 'Signature',
    dataUrl: item.dataUrl,
    type,
    createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
  };
}

export function readSignatures(storage = defaultStorage()): SavedSignature[] {
  try {
    const raw = storage?.getItem(SIGNATURES_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.map(parseSignature).filter((item): item is SavedSignature => !!item) : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Backups.

export function createBackup(profiles: Profile[], signatures?: SavedSignature[] | null, now = new Date()): BackupFile {
  const backup: BackupFile = {
    kind: BACKUP_KIND,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    profiles: profiles.map(cleanProfile),
  };
  if (signatures) backup.signatures = signatures.map(parseSignature).filter((item): item is SavedSignature => !!item);
  return backup;
}

export function backupFileName(now = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `pdfmanager-profiles-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

export interface ParsedBackup {
  profiles: Profile[];
  signatures: SavedSignature[];
  problems: string[];
  /** False when the file is not a backup or profile at all. */
  ok: boolean;
}

/** Reads a backup file. A single exported profile, or a list of them, is accepted too. */
export function parseBackup(text: string): ParsedBackup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { profiles: [], signatures: [], problems: ['This file is not a PDFManager backup (it could not be read as JSON).'], ok: false };
  }
  const problems: string[] = [];
  let items: unknown[];
  let signatureItems: unknown[] = [];
  if (Array.isArray(data)) {
    items = data;
  } else if (data && typeof data === 'object' && (data as { kind?: unknown }).kind === BACKUP_KIND) {
    const backup = data as Record<string, unknown>;
    if (typeof backup.version === 'number' && backup.version > BACKUP_VERSION) {
      problems.push('This backup was made by a newer version of PDFManager; details it does not know were left out.');
    }
    items = Array.isArray(backup.profiles) ? backup.profiles : [];
    if (!Array.isArray(backup.profiles)) problems.push('The backup has no list of profiles.');
    if (backup.signatures !== undefined) {
      if (Array.isArray(backup.signatures)) signatureItems = backup.signatures;
      else problems.push('The saved signatures in this backup could not be read.');
    }
  } else if (data && typeof data === 'object' && ('personal' in data || 'employment' in data)) {
    items = [data];
  } else {
    return { profiles: [], signatures: [], problems: ['This file is not a PDFManager backup.'], ok: false };
  }

  const profiles: Profile[] = [];
  items.forEach((item, index) => {
    const { profile, problems: notes } = parseProfile(item);
    const label = profile?.name ? `"${profile.name}"` : `Profile ${index + 1}`;
    if (!profile) {
      problems.push(`${label} could not be read and was skipped.`);
      return;
    }
    for (const note of notes) problems.push(`${label}: ${note}`);
    const existing = profiles.findIndex(other => other.id === profile.id);
    if (existing >= 0) profiles[existing] = profile;
    else profiles.push(profile);
  });

  const signatures: SavedSignature[] = [];
  let badSignatures = 0;
  for (const item of signatureItems.slice(0, MAX_SIGNATURES)) {
    const signature = parseSignature(item);
    if (signature) signatures.push(signature);
    else badSignatures += 1;
  }
  if (signatureItems.length > MAX_SIGNATURES) badSignatures += signatureItems.length - MAX_SIGNATURES;
  if (badSignatures) problems.push(`${badSignatures} saved ${badSignatures === 1 ? 'signature' : 'signatures'} could not be read and ${badSignatures === 1 ? 'was' : 'were'} skipped.`);
  return { profiles, signatures, problems, ok: true };
}

/** Same id replaces, new ids are added at the end. */
export function mergeProfiles(existing: Profile[], incoming: Profile[]) {
  let profiles = [...existing];
  let added = 0;
  let replaced = 0;
  let skipped = 0;
  for (const profile of incoming) {
    const index = profiles.findIndex(item => item.id === profile.id);
    if (index >= 0) {
      profiles = upsertProfile(profiles, profile);
      replaced += 1;
    } else if (profiles.length < LIMITS.profiles) {
      profiles.push(profile);
      added += 1;
    } else {
      skipped += 1;
    }
  }
  return { profiles, added, replaced, skipped };
}

/** Reads a backup and merges it into what is saved on this device. */
export function importBackup(text: string, storage = defaultStorage()): ImportSummary {
  const parsed = parseBackup(text);
  const summary: ImportSummary = {
    ok: false, added: 0, replaced: 0, skipped: 0, signaturesAdded: 0, signaturesReplaced: 0,
    problems: [...parsed.problems], message: '',
  };
  if (!parsed.ok) {
    summary.message = parsed.problems[0] ?? 'This file could not be imported.';
    return summary;
  }
  if (!parsed.profiles.length && !parsed.signatures.length) {
    summary.message = 'The backup has no profiles or signatures to import.';
    return summary;
  }

  const current = loadProfiles(storage);
  const merged = mergeProfiles(current.profiles, parsed.profiles);
  Object.assign(summary, { added: merged.added, replaced: merged.replaced, skipped: merged.skipped });
  if (merged.skipped) summary.problems.push(`${merged.skipped} ${merged.skipped === 1 ? 'profile was' : 'profiles were'} skipped: this device holds at most ${LIMITS.profiles}.`);
  if (parsed.profiles.length) {
    const saved = saveProfiles(merged.profiles, current.lastUsedId, storage);
    if (saved.ok === false) {
      summary.problems.push(saved.error);
      summary.message = saved.error;
      summary.added = summary.replaced = 0;
      return summary;
    }
  }

  if (parsed.signatures.length && storage) {
    let existing: unknown[] = [];
    try {
      const raw = storage.getItem(SIGNATURES_KEY);
      const list = raw ? JSON.parse(raw) : [];
      existing = Array.isArray(list) ? list : [];
    } catch {
      existing = [];
    }
    const next = [...existing];
    for (const signature of parsed.signatures) {
      const index = next.findIndex(item => !!item && typeof item === 'object' && (item as { id?: unknown }).id === signature.id);
      if (index >= 0) {
        next[index] = signature;
        summary.signaturesReplaced += 1;
      } else {
        next.push(signature);
        summary.signaturesAdded += 1;
      }
    }
    try {
      storage.setItem(SIGNATURES_KEY, JSON.stringify(next));
    } catch (error) {
      summary.problems.push(saveError(error, 'signatures'));
      summary.signaturesAdded = summary.signaturesReplaced = 0;
    }
  }

  summary.ok = true;
  const parts: string[] = [];
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (summary.added) parts.push(`added ${count(summary.added, 'profile', 'profiles')}`);
  if (summary.replaced) parts.push(`updated ${count(summary.replaced, 'profile', 'profiles')}`);
  const signatureCount = summary.signaturesAdded + summary.signaturesReplaced;
  if (signatureCount) parts.push(`restored ${count(signatureCount, 'signature', 'signatures')} (reload the page before you sign anything)`);
  summary.message = parts.length ? `Imported: ${parts.join(', ')}.` : 'Nothing new was imported.';
  return summary;
}
