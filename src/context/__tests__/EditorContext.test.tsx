// History, source swaps and page turns in the editor state (review findings 3, 5, 6, 11, 13).
import React, { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { EditorProvider, useEditor } from '../EditorContext';
import { unlinkAll, unlinkField } from '../../engine/forms/unlink';
import { linkedForm, radioLikeForm } from '../../engine/forms/__tests__/fixtures';

vi.mock('../../engine/pdfRenderer', () => ({
  clearPdfJsCache: vi.fn(),
  extractPageText: vi.fn(async () => ''),
}));

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <StrictMode>
    <EditorProvider>{children}</EditorProvider>
  </StrictMode>
);

async function textForm(name: string, value = '') {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const field = doc.getForm().createTextField(name);
  field.addToPage(page, { x: 20, y: 200, width: 120, height: 18 });
  if (value) field.setText(value);
  return doc.save();
}

/** jsdom's File has no arrayBuffer(); the editor only needs name, size and bytes. */
function fileOf(bytes: Uint8Array, name: string) {
  const copy = new Uint8Array(bytes);
  return { name, size: copy.byteLength, type: 'application/pdf', arrayBuffer: async () => copy.buffer } as unknown as File;
}

async function setup(bytes: Uint8Array, fileName = 'form.pdf') {
  const hook = renderHook(() => useEditor(), { wrapper });
  await act(async () => {
    await hook.result.current.openDocumentFromBytes(fileName, bytes);
  });
  return hook;
}

beforeEach(() => {
  vi.spyOn(window, 'alert').mockImplementation(() => {});
});

describe('history', () => {
  it('records one step per edit under StrictMode', async () => {
    const { result } = await setup(await textForm('Name'));
    act(() => result.current.setFormFieldValue('Name', 'A'));
    act(() => result.current.setFormFieldValue('Name', 'AB'));
    expect(result.current.state.formValues.Name).toBe('AB');
    act(() => result.current.undo());
    expect(result.current.state.formValues.Name).toBe('A');
    act(() => result.current.undo());
    expect(result.current.state.formValues.Name).toBe('');
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.redo());
    expect(result.current.state.formValues.Name).toBe('A');
    expect(result.current.canRedo).toBe(true);
  });

  it('undoing an unlink brings the linked boxes back, and redo splits them again', async () => {
    const original = await linkedForm();
    const { result } = await setup(original);
    const sourceId = result.current.state.sources[0].sourceId;
    const split = await unlinkField(result.current.state.sources[0].bytes, 'Date');
    await act(async () => {
      await result.current.replaceSourceBytes(sourceId, split.bytes, { description: 'Unlinked Date', renamed: split.renamed });
    });
    const names = () => result.current.inspections.get(sourceId)!.formFields.map(field => field.name);
    expect(names()).toContain('Date (3)');
    expect(result.current.state.formValues['Date (3)']).toBe('12/16/2026');

    act(() => result.current.undo());
    expect(names()).not.toContain('Date (3)');
    expect(result.current.inspections.get(sourceId)!.formFields.find(field => field.name === 'Date')?.linked).toBe(true);
    expect(result.current.state.sources[0].bytes).toEqual(original);
    expect(result.current.state.sources[0].sha256).toBe(result.current.state.sources[0].originalSha256);
    expect(result.current.state.sources[0].boxFixes ?? 0).toBe(0);

    act(() => result.current.redo());
    expect(names()).toContain('Date (3)');
    expect(result.current.state.sources[0].boxFixes).toBe(2);
  });

  it('keeps every step when the user types while an unlink is being read', async () => {
    const { result } = await setup(await linkedForm());
    const sourceId = result.current.state.sources[0].sourceId;
    const split = await unlinkField(result.current.state.sources[0].bytes, 'Date');
    await act(async () => {
      const pending = result.current.replaceSourceBytes(sourceId, split.bytes, { description: 'Unlinked Date', renamed: split.renamed });
      result.current.setFormFieldValue('Date (2)', 'typed meanwhile');
      await pending;
    });
    expect(result.current.state.formValues['Date (2)']).toBe('typed meanwhile');
    expect(result.current.inspections.get(sourceId)!.formFields.some(field => field.name === 'Date (3)')).toBe(true);
    // Undo the unlink, then the typing: two steps, each taken back once.
    act(() => result.current.undo());
    expect(result.current.inspections.get(sourceId)!.formFields.some(field => field.name === 'Date (3)')).toBe(false);
    expect(result.current.state.formValues['Date (2)']).toBe('typed meanwhile');
    act(() => result.current.undo());
    expect(result.current.state.formValues['Date (2)']).toBe('');
    expect(result.current.canUndo).toBe(false);
  });

  it('unlinking two documents one after the other leaves history in range', async () => {
    const { result } = await setup(await linkedForm());
    const second = fileOf(await radioLikeForm(), 'second.pdf');
    await act(async () => {
      await result.current.insertExternalPdf(second);
    });
    const sources = result.current.state.sources;
    expect(sources).toHaveLength(2);
    for (const source of sources) {
      const split = await unlinkAll(source.bytes);
      await act(async () => {
        await result.current.replaceSourceBytes(source.sourceId, split.bytes, { description: 'Unlinked all shared boxes', renamed: split.renamed });
      });
    }
    const fixes = () => result.current.state.sources.map(source => source.boxFixes ?? 0);
    // Date's three boxes give two new fields, OK's two boxes one; Total and Sex one each.
    expect(fixes()).toEqual([3, 2]);
    act(() => result.current.undo());
    expect(fixes()).toEqual([3, 0]);
    act(() => result.current.undo());
    expect(fixes()).toEqual([0, 0]);
    act(() => result.current.undo());
    expect(result.current.state.sources).toHaveLength(1);
    expect(result.current.canUndo).toBe(false);
  });
});

describe('replaceSourceBytes', () => {
  it("keeps answers typed into other open documents", async () => {
    const { result } = await setup(await linkedForm());
    await act(async () => {
      await result.current.insertExternalPdf(fileOf(await textForm('Employer'), 'other.pdf'));
    });
    act(() => result.current.setFormFieldValue('Employer', 'ACME'));
    const first = result.current.state.sources[0];
    const split = await unlinkField(first.bytes, 'Date');
    await act(async () => {
      await result.current.replaceSourceBytes(first.sourceId, split.bytes, { description: 'Unlinked Date', renamed: split.renamed });
    });
    expect(result.current.state.formValues.Employer).toBe('ACME');
    expect(result.current.state.formValues['Date (3)']).toBe('12/16/2026');
  });

  it('changes nothing when the document was closed and another opened meanwhile', async () => {
    const { result } = await setup(await linkedForm());
    const first = result.current.state.sources[0];
    const split = await unlinkField(first.bytes, 'Date');
    await act(async () => {
      const pending = result.current.replaceSourceBytes(first.sourceId, split.bytes, { description: 'Unlinked Date', renamed: split.renamed });
      await result.current.openDocumentFromBytes('next.pdf', await textForm('Employer', 'Initech'));
      await pending;
    });
    expect(result.current.state.projectName).toBe('next');
    expect(result.current.state.formValues).toEqual({ Employer: 'Initech' });
    expect(result.current.canUndo).toBe(false);
  });

  it('keeps each checkbox state when a radio-like pair is unlinked', async () => {
    const { result } = await setup(await radioLikeForm());
    const source = result.current.state.sources[0];
    // pdf-lib reads the pair as unticked (the first box's on state isn't the value).
    expect(result.current.state.formValues.Sex).toBe(false);
    const split = await unlinkField(source.bytes, 'Sex');
    await act(async () => {
      await result.current.replaceSourceBytes(source.sourceId, split.bytes, { description: 'Unlinked Sex', renamed: split.renamed });
    });
    expect(result.current.state.formValues.Sex).toBe(false);
    expect(result.current.state.formValues['Sex (2)']).toBe(true);
  });

  it('copies a value the user set to every split checkbox', async () => {
    const { result } = await setup(await linkedForm());
    act(() => result.current.setFormFieldValue('OK', false));
    const source = result.current.state.sources[0];
    const split = await unlinkField(source.bytes, 'OK');
    await act(async () => {
      await result.current.replaceSourceBytes(source.sourceId, split.bytes, { description: 'Unlinked OK', renamed: split.renamed });
    });
    expect(result.current.state.formValues.OK).toBe(false);
    expect(result.current.state.formValues['OK (2)']).toBe(false);
  });

  it('remembers the opened file and counts the box fixes', async () => {
    const { result } = await setup(await linkedForm());
    const opened = result.current.state.sources[0];
    expect(opened.originalSha256).toBe(opened.sha256);
    const split = await unlinkAll(opened.bytes);
    await act(async () => {
      await result.current.replaceSourceBytes(opened.sourceId, split.bytes, { description: 'Unlinked all', renamed: split.renamed });
    });
    const swapped = result.current.state.sources[0];
    expect(swapped.originalSha256).toBe(opened.sha256);
    expect(swapped.sha256).not.toBe(opened.sha256);
    expect(swapped.boxFixes).toBe(split.split);
  });
});

describe('turning pages', () => {
  it('moves overlays with the page content, and undo puts them back', async () => {
    const { result } = await setup(await textForm('Name'));
    const pageId = result.current.state.pages[0].pageId;
    act(() => {
      result.current.addObject({ pageId, type: 'checkmark', x: 20, y: 30, width: 14, height: 14 });
    });
    act(() => result.current.rotatePage(pageId, 90));
    // A 300 x 300 page: the tick's centre (27, 37) goes to (300 - 37, 27).
    expect(result.current.state.objects[0]).toMatchObject({ x: 263 - 7, y: 20, width: 14, height: 14 });
    act(() => result.current.rotateAllPages(270));
    expect(result.current.state.objects[0]).toMatchObject({ x: 20, y: 30 });
    act(() => result.current.undo());
    expect(result.current.state.objects[0]).toMatchObject({ x: 256, y: 20 });
    act(() => result.current.undo());
    expect(result.current.state.objects[0]).toMatchObject({ x: 20, y: 30 });
  });
});
