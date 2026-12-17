import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProfileManagerModal } from '../ProfileManagerModal';
import { emptyProfile } from '../../../engine/profiles/schema';
import { createBackup, loadProfiles, PROFILES_KEY, saveProfiles } from '../../../engine/profiles/storage';

function read(blob: Blob) {
  return new Promise<string>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}

function stored() {
  return loadProfiles().profiles;
}

describe('ProfileManagerModal', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('creates a profile, saves edits as you type, and never saves an SSN', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ProfileManagerModal startWithNew onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Manage profiles' });
    expect(stored()).toHaveLength(1);
    expect(within(dialog).getAllByText(/stored unencrypted/).length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText(/Social Security number is never saved/).length).toBeGreaterThan(0);

    await user.clear(within(dialog).getByLabelText('Profile name'));
    await user.type(within(dialog).getByLabelText('Profile name'), 'Hospital jobs');
    await user.type(within(dialog).getByLabelText('First name'), 'Robin');
    await user.type(within(dialog).getByLabelText('Other names used (maiden name, nicknames)'), '123-45-6789');
    expect(within(dialog).getByText(/looks like a Social Security number/)).toBeInTheDocument();

    const [profile] = stored();
    expect(profile).toMatchObject({ name: 'Hospital jobs', personal: { firstName: 'Robin', otherNames: '' } });
    expect(localStorage.getItem(PROFILES_KEY)).not.toContain('6789');

    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledWith(profile.id);
  });

  it('warns when the profile name looks like an SSN, and never saves it', async () => {
    const user = userEvent.setup();
    render(<ProfileManagerModal startWithNew onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Manage profiles' });
    await user.clear(within(dialog).getByLabelText('Profile name'));
    await user.type(within(dialog).getByLabelText('Profile name'), 'Robin 123456789');
    expect(within(dialog).getByText(/looks like a Social Security number/)).toBeInTheDocument();
    expect(JSON.stringify(stored())).not.toContain('123456789');
  });

  it('adds, reorders and removes jobs', async () => {
    const user = userEvent.setup();
    render(<ProfileManagerModal startWithNew onClose={() => {}} />);
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('tab', { name: 'Employment' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add a job' }));
    await user.type(within(dialog).getByLabelText('Employer'), 'First Co');
    await user.click(within(dialog).getByRole('button', { name: 'Add another job' }));
    await user.type(within(dialog).getAllByLabelText('Employer')[1], 'Second Co');
    await user.click(within(dialog).getByRole('button', { name: 'Move job 2 up' }));
    expect(stored()[0].employment.map(job => job.employer)).toEqual(['Second Co', 'First Co']);
    await user.click(within(dialog).getByRole('button', { name: 'Remove job 1' }));
    expect(stored()[0].employment.map(job => job.employer)).toEqual(['First Co']);
  });

  it('duplicates, and deletes only after confirming', async () => {
    const user = userEvent.setup();
    const original = emptyProfile('Work');
    saveProfiles([original]);
    render(<ProfileManagerModal selectedId={original.id} onClose={() => {}} />);
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }));
    expect(stored().map(profile => profile.name)).toEqual(['Work', 'Work (copy)']);

    await user.click(within(dialog).getByRole('button', { name: 'Delete Work (copy)' }));
    expect(stored()).toHaveLength(2);
    await user.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    expect(stored()).toHaveLength(2);
    await user.click(within(dialog).getByRole('button', { name: 'Delete Work (copy)' }));
    await user.click(within(dialog).getByRole('button', { name: 'Delete profile' }));
    expect(stored().map(profile => profile.name)).toEqual(['Work']);
  });

  it('exports a backup without signatures unless asked, and imports one with a summary', async () => {
    const user = userEvent.setup();
    const blobs: Blob[] = [];
    const created = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:backup'; });
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    localStorage.setItem('pdfmanager_blackline_signatures_v1', JSON.stringify([
      { id: 'sig_1', title: 'Mine', type: 'drawn', createdAt: 1, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
    ]));
    const mine = emptyProfile('Mine');
    saveProfiles([mine]);
    render(<ProfileManagerModal onClose={() => {}} />);
    const dialog = screen.getByRole('dialog');

    await user.click(within(dialog).getByRole('button', { name: 'Export backup' }));
    const plain = JSON.parse(await read(blobs[0]));
    expect(plain).toMatchObject({ kind: 'pdfmanager-backup', version: 1, profiles: [{ name: 'Mine' }] });
    expect(plain).not.toHaveProperty('signatures');
    await user.click(within(dialog).getByLabelText('Include saved signatures'));
    await user.click(within(dialog).getByRole('button', { name: 'Export backup' }));
    expect(JSON.parse(await read(blobs[1])).signatures).toHaveLength(1);

    const other = emptyProfile('From the old laptop');
    const file = new File([JSON.stringify(createBackup([other]))], 'backup.json', { type: 'application/json' });
    await user.upload(within(dialog).getByLabelText('Backup file to import'), file);
    expect(await within(dialog).findByText('Imported: added 1 profile.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'From the old laptop' })).toBeInTheDocument();
    expect(stored().map(profile => profile.name)).toEqual(['Mine', 'From the old laptop']);

    await user.upload(within(dialog).getByLabelText('Backup file to import'), new File(['{"hello":1}'], 'nope.json', { type: 'application/json' }));
    expect(await within(dialog).findByText('This file is not a PDFManager backup.')).toBeInTheDocument();
    expect(stored()).toHaveLength(2);
  });
});
