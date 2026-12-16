// "Fill blanks with N/A" on boxes named Text1, Text2... whose printed words
// say what they are. The page, its words and the boxes are made up.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FormFieldInfo, SourceDocument } from '../../../types';
import type { TextRun } from '../../../engine/formDoctor/layout';
import { measureText } from '../../../engine/formDoctor/measure';

const run = (text: string, x: number, y: number, size = 10): TextRun => ({ text, x, y, size, width: measureText(text, size) });
const box = (name: string, y: number): FormFieldInfo => ({
  name, type: 'text', value: '', pageIndex: 0,
  rect: { x: 200, y, width: 200, height: 14 }, widgets: [{ pageIndex: 0, rect: { x: 200, y, width: 200, height: 14 } }],
});

const editor = vi.hoisted(() => ({
  setFormValues: vi.fn(),
  setFieldMarks: vi.fn(),
  current: null as unknown,
}));

vi.mock('../../../context/EditorContext', () => ({ useEditor: () => editor.current }));
vi.mock('../../../engine/pdfRenderer', () => ({
  extractTextRuns: vi.fn(async () => [
    run('Applicant signature', 72, 600), run('Social Security No.', 72, 570), run('Date', 72, 540), run('Middle name', 72, 510),
  ]),
}));

import { AutoFillTab } from '../AutoFillTab';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

describe('AutoFillTab "Fill blanks with N/A"', () => {
  it('reads the printed words, so signature, SSN and date boxes named "TextN" are left alone', async () => {
    const source = { sourceId: 'src1', fileName: 'made-up.pdf', bytes: new Uint8Array([1, 2, 3]) } as SourceDocument;
    const fields = [box('Text1', 597), box('Text2', 567), box('Text3', 537), box('Text4', 507)];
    editor.current = {
      state: { sources: [source], formValues: {} },
      inspections: new Map([['src1', { formFields: fields }]]),
      setFormValues: editor.setFormValues,
      fieldMarks: {},
      setFieldMarks: editor.setFieldMarks,
      focusedField: null,
      setFocusedField: vi.fn(),
      reloadSavedSignatures: vi.fn(),
    };
    render(<AutoFillTab />);
    expect(screen.getByText(/except boxes whose name or printed words mention a signature, a date or a Social Security number/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: /Fill blanks with N\/A/ }));
    await waitFor(() => expect(editor.setFormValues).toHaveBeenCalled());
    expect(editor.setFormValues).toHaveBeenCalledWith({ Text4: 'N/A' }, 'Filled blanks with N/A');
    expect(screen.getByRole('status')).toHaveTextContent(/Put N\/A in 1 empty box\. Boxes whose name or printed words mention/);
  });
});
