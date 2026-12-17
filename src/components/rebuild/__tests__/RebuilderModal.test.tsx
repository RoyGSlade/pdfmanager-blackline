import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LONG_1, LONG_2, page, run } from '../../../engine/rebuild/__tests__/helpers';
import { RebuilderModal } from '../RebuilderModal';

const source = { sourceId: 's1', fileName: 'sample.pdf', fileSize: 1, sha256: '', bytes: new Uint8Array(), pageCount: 1, encrypted: false, uploadedAt: 0 };
const editor = {
  state: { sources: [source], formValues: {}, projectName: 'Sample' },
  inspections: new Map([['s1', { formFields: [] }]]),
};

vi.mock('../../../context/EditorContext', () => ({ useEditor: () => editor }));
vi.mock('../../../engine/formDoctor/reader', () => ({
  readPageLayouts: async () => [page([run('SAMPLE FORM', 72, 740, 16), run(LONG_1, 72, 700), run(LONG_2, 72, 688)])],
}));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RebuilderModal', () => {
  it('keeps changes made while the local AI works: its answer is one Undo away from them', async () => {
    let reply: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { reply = resolve; })));
    render(<RebuilderModal onClose={() => {}} />);
    await screen.findByTitle('Undo the last change');

    fireEvent.click(screen.getByText('Local AI (optional)'));
    fireEvent.click(screen.getByRole('checkbox', { name: /Use a local AI model/ }));
    fireEvent.click(screen.getByRole('button', { name: /Restructure with local AI/ }));
    await screen.findByText(/Waiting for the local AI/);

    // While the model works, name the first section.
    fireEvent.change(screen.getByLabelText('Section 1 name'), { target: { value: 'Named while waiting' } });
    expect(screen.getByLabelText('Section 1 name')).toHaveValue('Named while waiting');

    const answer = {
      title: 'SAMPLE FORM',
      sections: [{ blocks: [
        { type: 'heading', text: 'SAMPLE FORM', level: 1, sourceIds: [] },
        { type: 'paragraph', text: `${LONG_1} ${LONG_2}`, sourceIds: [] },
      ] }],
    };
    await act(async () => {
      reply(new Response(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify(answer) } }), { status: 200 }));
    });
    await screen.findByText(/Applied\./);
    expect(screen.getByLabelText('Section 1 name')).toHaveValue('');

    fireEvent.click(screen.getByTitle('Undo the last change'));
    expect(screen.getByLabelText('Section 1 name')).toHaveValue('Named while waiting');
    fireEvent.click(screen.getByTitle('Undo the last change'));
    expect(screen.getByLabelText('Section 1 name')).toHaveValue('');
    expect(screen.getByTitle('Undo the last change')).toBeDisabled();
  });
});
