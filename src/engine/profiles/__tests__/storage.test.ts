import { beforeEach, describe, expect, it } from 'vitest';
import {
  backupFileName, createBackup, duplicateProfile, importBackup, loadProfiles, mergeProfiles, parseBackup,
  PROFILES_KEY, readSignatures, saveProfiles, SIGNATURES_KEY, uniqueProfileName,
} from '../storage';
import { emptyProfile } from '../schema';
import { sampleProfile } from './fixtures';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

class FullStorage implements Storage {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem() {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  }
}

describe('profile storage', () => {
  beforeEach(() => localStorage.clear());

  it('saves and loads profiles in localStorage', () => {
    const profile = sampleProfile();
    expect(saveProfiles([profile], profile.id)).toEqual({ ok: true });
    const loaded = loadProfiles();
    expect(loaded.problem).toBeUndefined();
    expect(loaded.profiles).toEqual([profile]);
    expect(loaded.lastUsedId).toBe(profile.id);
    expect(JSON.parse(localStorage.getItem(PROFILES_KEY)!).version).toBe(1);
  });

  it('starts empty when nothing is saved', () => {
    expect(loadProfiles()).toEqual({ profiles: [], lastUsedId: null });
  });

  it('survives corrupted storage and keeps a copy of it', () => {
    localStorage.setItem(PROFILES_KEY, '{"profiles": [ broken');
    const loaded = loadProfiles();
    expect(loaded.profiles).toEqual([]);
    expect(loaded.problem).toMatch(/damaged/);
    expect(localStorage.getItem(`${PROFILES_KEY}_damaged`)).toBe('{"profiles": [ broken');
    // Saving afterwards works and the damaged copy stays.
    expect(saveProfiles([sampleProfile()]).ok).toBe(true);
    expect(localStorage.getItem(`${PROFILES_KEY}_damaged`)).toBe('{"profiles": [ broken');
  });

  it('skips one unreadable entry and keeps the rest', () => {
    const good = sampleProfile();
    localStorage.setItem(PROFILES_KEY, JSON.stringify({ version: 1, profiles: [good, 'garbage', null] }));
    const loaded = loadProfiles();
    expect(loaded.profiles.map(profile => profile.id)).toEqual([good.id]);
    expect(loaded.problem).toMatch(/2 saved profiles could not be read/);
  });

  it('reports a full storage instead of throwing', () => {
    const result = saveProfiles([sampleProfile()], null, new FullStorage());
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toMatch(/storage is full/);
  });

  it('never stores an SSN typed into a profile', () => {
    const profile = sampleProfile();
    profile.personal.otherNames = '123-45-6789';
    saveProfiles([profile]);
    expect(localStorage.getItem(PROFILES_KEY)).not.toContain('123-45-6789');
  });

  it('names copies so they do not clash', () => {
    const profile = sampleProfile();
    const copy = duplicateProfile(profile, [profile]);
    expect(copy.id).not.toBe(profile.id);
    expect(copy.name).toBe('Test applicant (copy)');
    expect(copy.employment).toEqual(profile.employment);
    expect(uniqueProfileName('Test applicant', [profile])).toBe('Test applicant (2)');
  });
});

describe('backups', () => {
  beforeEach(() => localStorage.clear());

  it('exports profiles, and signatures only when asked', () => {
    const profile = sampleProfile();
    const plain = createBackup([profile], null, new Date('2026-12-16T10:00:00Z'));
    expect(plain).toEqual({ kind: 'pdfmanager-backup', version: 1, exportedAt: '2026-12-16T10:00:00.000Z', profiles: [profile] });
    const signature = { id: 'sig_1', title: 'Me', dataUrl: PNG, type: 'drawn' as const, createdAt: 5 };
    const withSignatures = createBackup([profile], [signature]);
    expect(withSignatures.signatures).toEqual([signature]);
    expect(backupFileName(new Date(2026, 11, 6))).toBe('pdfmanager-profiles-2026-12-06.json');
  });

  it('merges an import: same id replaces, new ids are added', () => {
    const kept = sampleProfile();
    const changed = { ...emptyProfile('Old name'), id: 'prof_shared' };
    saveProfiles([kept, changed]);
    const incoming = { ...emptyProfile('New name'), id: 'prof_shared' };
    const added = { ...emptyProfile('Brand new'), id: 'prof_new' };
    const summary = importBackup(JSON.stringify(createBackup([incoming, added])));
    expect(summary).toMatchObject({ ok: true, added: 1, replaced: 1, skipped: 0 });
    expect(summary.message).toBe('Imported: added 1 profile, updated 1 profile.');
    const names = loadProfiles().profiles.map(profile => profile.name);
    expect(names).toEqual(['Test applicant', 'New name', 'Brand new']);
  });

  it('restores signatures into the vault key, merging by id', () => {
    localStorage.setItem(SIGNATURES_KEY, JSON.stringify([{ id: 'sig_a', title: 'Old', dataUrl: PNG, type: 'typed', createdAt: 1 }]));
    const backup = createBackup([], [
      { id: 'sig_a', title: 'New', dataUrl: PNG, type: 'typed', createdAt: 2 },
      { id: 'sig_b', title: 'Other', dataUrl: PNG, type: 'drawn', createdAt: 3 },
    ]);
    const summary = importBackup(JSON.stringify(backup));
    expect(summary).toMatchObject({ ok: true, signaturesAdded: 1, signaturesReplaced: 1 });
    expect(readSignatures().map(signature => signature.title)).toEqual(['New', 'Other']);
  });

  it('refuses files that are not backups and drops unsafe signatures', () => {
    expect(importBackup('not json')).toMatchObject({ ok: false });
    expect(importBackup('{"hello": 1}').message).toMatch(/not a PDFManager backup/);
    const parsed = parseBackup(JSON.stringify({
      kind: 'pdfmanager-backup', version: 1, profiles: [{ name: 'X', ssn: '123-45-6789' }],
      signatures: [{ id: 'sig_x', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }],
    }));
    expect(parsed.ok).toBe(true);
    expect(parsed.signatures).toEqual([]);
    expect(JSON.stringify(parsed.profiles)).not.toContain('123-45-6789');
    expect(parsed.problems.join(' ')).toMatch(/signature could not be read/);
  });

  it('accepts a single profile file', () => {
    const summary = importBackup(JSON.stringify(sampleProfile()));
    expect(summary).toMatchObject({ ok: true, added: 1 });
  });

  it('stops at the profile limit', () => {
    const many = Array.from({ length: 30 }, (_, index) => ({ ...emptyProfile(`P${index}`), id: `prof_${index}` }));
    const merged = mergeProfiles([], many);
    expect(merged.added).toBe(25);
    expect(merged.skipped).toBe(5);
  });
});
