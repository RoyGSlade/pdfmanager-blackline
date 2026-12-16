import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CoverageReport } from '../../../engine/rebuild/coverage';
import type { SourceLine } from '../../../engine/rebuild/extract';
import { CoverageBanner } from '../CoverageBanner';

afterEach(cleanup);

const line = (id: string, text: string): SourceLine => ({
  id, page: 0, row: 0, col: 0, cols: 1, y: 600, x: 72, right: 300, size: 10, text, items: [],
}) as SourceLine;

const report = (changed: SourceLine[], total = 4): CoverageReport => ({
  ok: changed.length === 0, total, missing: [], duplicated: [], changed, omitted: [], missingFields: [],
});

describe('CoverageBanner', () => {
  it('does not blame the person for lines the reader itself could not keep', () => {
    const shift = line('p1-2', 'Shift: Days Nights Weekends');
    const title = line('p1-1', 'Sample intake sheet');
    render(<CoverageBanner report={report([shift])} readerChanged={new Set(['p1-2'])} onRestore={() => {}} />);
    expect(screen.queryByText(/You edited/)).toBeNull();
    expect(screen.getByText(/The reader could not keep every word of 1 line in place/)).toBeTruthy();

    cleanup();
    render(<CoverageBanner report={report([shift, title])} readerChanged={new Set(['p1-2'])} onRestore={() => {}} />);
    expect(screen.getByText(/You edited the words of 1 line\./)).toBeTruthy();
    expect(screen.getByText(/The reader could not keep every word of 1 line/)).toBeTruthy();
  });

  it('says no text was read, instead of "All 0 lines", and offers the page images', () => {
    const readImages = vi.fn();
    render(<CoverageBanner report={report([], 0)} onRestore={() => {}} onReadImages={readImages} />);
    expect(screen.queryByText(/All 0 lines/)).toBeNull();
    expect(screen.getByText(/No text was read from this PDF/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'read the page images' }));
    expect(readImages).toHaveBeenCalledTimes(1);

    cleanup();
    render(<CoverageBanner report={report([], 0)} onRestore={() => {}} />);
    expect(screen.getByText(/The page images were read too and gave no words/)).toBeTruthy();
  });
});
