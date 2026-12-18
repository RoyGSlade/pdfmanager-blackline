import { describe, expect, it } from 'vitest';
import { wordsFromRows } from '../../tables/__tests__/testWords';
import { buildFormSchema } from '../formSchema';
import { SCHEMAS, csvField, toCsv } from '../outputs';
import { extractReportMetadata } from '../reportMeta';
import { validateJson } from '../validate';

const page = (rows: Array<Array<[string, number]>>, opts: { y0?: number; pitch?: number; h?: number; pageNumber?: number } = {}) => ({
  pageNumber: opts.pageNumber ?? 1,
  width: 612,
  height: 792,
  words: wordsFromRows(rows, { y0: opts.y0 ?? 60, pitch: opts.pitch ?? 14, h: opts.h ?? 10 }),
});

describe('report metadata', () => {
  it('reads a born-digital report cover and its abstract page', () => {
    const cover = page(
      [
        [['NASA/TM—20250006213', 72]],
        [['Hover Validation and Acoustic Baseline', 72]],
        [['Rotor Blade C81 Table Generation', 72]],
        [['Dr. Jason K. Cornelius', 72]],
        [['Ames Research Center, Moffett Field, California', 72]],
        [['June 2025', 72]],
      ],
      { y0: 100, pitch: 28 },
    );
    cover.words.forEach(w => { if (w.box.y > 120 && w.box.y < 170) w.box.h = 20; });
    const abs = page(
      [
        [['Abstract', 72]],
        ...Array.from({ length: 8 }, (_, i) => [['This report presents airfoil lookup tables for the rotor with many measured values ' + i, 72] as [string, number]]),
        [['1 Introduction', 72]],
        [['Figure 1. Rotor in the wind tunnel', 72]],
        [['Table 2. Blade planform', 72]],
      ],
      { pageNumber: 2 },
    );
    const m = extractReportMetadata([cover, abs]);
    expect(m.title).toBe('Hover Validation and Acoustic Baseline Rotor Blade C81 Table Generation');
    expect(m.authors).toEqual(['Dr. Jason K. Cornelius']);
    expect(m.reportId).toBe('NASA-TM-20250006213');
    expect(m.date).toBe('2025-06');
    expect(m.abstract.startsWith('This report presents')).toBe(true);
    expect(m.abstract).not.toContain('Introduction');
    expect(m.figures[0]).toMatchObject({ id: '1', title: 'Rotor in the wind tunnel', page: 2, from: 'caption' });
    expect(m.tables[0]).toMatchObject({ id: '2', from: 'caption' });
  });

  it('reads a NACA wartime scan with "By" authors and a noisy report number', () => {
    const p = page(
      [
        [['NATIONAL ADVISORY COMMITTEE FOR AERONAUTICS', 100]],
        [['Advance Restricted Report L5H11a', 100]],
        [['COMPARISON OF WIND-TUNNEL AND FLIGHT MEASUREMENTS', 90]],
        [['OF STABILITY AND CONTROL CHARACTERISTICS', 90]],
        [['By Gerald G. Kayten end William Koven', 90]],
        [['Langley Memorial Aeronautical Laboratory', 90]],
        [['March 1946', 90]],
      ],
      { y0: 80, pitch: 40 },
    );
    p.words.forEach(w => { w.source = 'ocr'; if (w.box.y > 190 && w.box.y < 290) w.box.h = 16; });
    const m = extractReportMetadata([p]);
    expect(m.title).toBe('Comparison of Wind-Tunnel and Flight Measurements of Stability and Control Characteristics');
    expect(m.authors).toEqual(['Gerald G. Kayten', 'William Koven']);
    expect(m.reportId).toBe('NACA-ARR-L5H11a'.replace('ARR', 'ARR'));
    expect(m.date).toBe('1946-03');
  });

  it('parses a list of figures with leaders and page numbers', () => {
    const p = page([
      [['List of Figures', 72]],
      [['Figure 1. HVAB Rotor Test in the NFAC .......... 2', 72]],
      [['Figure 2. Airfoil Look-up Table Discretization ..... 7', 72]],
      [['Table 1. Blade Characteristics .......... 2', 72]],
    ]);
    const m = extractReportMetadata([p, p].map((x, i) => ({ ...x, pageNumber: i + 1 })).slice(0, 1));
    expect(m.figures).toEqual([
      { id: '1', title: 'HVAB Rotor Test in the NFAC', page: 2, from: 'list' },
      { id: '2', title: 'Airfoil Look-up Table Discretization', page: 7, from: 'list' },
    ]);
    expect(m.tables[0]).toMatchObject({ id: '1', page: 2, from: 'list' });
  });
});

describe('form schema', () => {
  it('pairs line numbers (with sub-letters) with labels, drops leaders, keeps part headings and box numbers', () => {
    const dots = (n: number, x0: number): Array<[string, number]> => Array.from({ length: n }, (_, i) => ['.', x0 + i * 12] as [string, number]);
    const rows: Array<Array<[string, number]>> = [
      [['Part I', 45], ['Additional Income', 85]],
      [['1', 45], ['Taxable refunds, credits, or offsets', 65], ...dots(5, 300), ['1', 491]],
      [['2', 45], ['a', 50], ['Alimony received', 65], ...dots(8, 160), ['2a', 488]],
      [['2', 45], ['b', 50], ['Date of original divorce (see instructions):', 65]],
      [['3', 45], ['Business income or (loss). Attach', 65], ...dots(4, 300), ['3', 491]],
      [['Schedule C', 65]],
    ];
    const s = buildFormSchema([{ pageNumber: 1, width: 612, height: 792, words: wordsFromRows(rows, { y0: 200, pitch: 12 }) }]);
    expect(s.parts).toEqual([{ part: 'Part I', title: 'Additional Income', page: 1 }]);
    expect(s.fields.map(f => [f.line, f.label, f.boxRef])).toEqual([
      ['1', 'Taxable refunds, credits, or offsets', '1'],
      ['2a', 'Alimony received', '2a'],
      ['2b', 'Date of original divorce (see instructions)', undefined],
      ['3', 'Business income or (loss). Attach Schedule C', '3'],
    ]);
    expect(s.fields[0].part).toBe('Part I');
  });
});

describe('outputs', () => {
  it('quotes CSV fields only when needed', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(toCsv(['a', 'b'], [['1', 'x,y']])).toBe('a,b\n1,"x,y"\n');
  });

  it('validates documents against the published schemas', () => {
    const good = { recordType: 'pdfmanager.form-schema', schemaVersion: 1, file: 'f.pdf', title: 'T', parts: [], fields: [{ line: '1', label: 'x', page: 1, hasEntryBox: true }] };
    expect(validateJson(SCHEMAS['pdfmanager.form-schema'], good)).toEqual([]);
    const bad = { ...good, fields: [{ line: 1, label: 'x', page: 1 }] };
    const errors = validateJson(SCHEMAS['pdfmanager.form-schema'], bad);
    expect(errors.join(' ')).toMatch(/line: expected string/);
    expect(errors.join(' ')).toMatch(/missing "hasEntryBox"/);
  });
});

describe('report metadata: scan noise (round 3)', () => {
  it('prints a repaired NACA number and prefers the spelling with no confusable characters', () => {
    const cover = page([[['NACA ARR No. L5Hlla', 72]], [['ADVANCE RESTRICTED REPORT', 72]], [['Advance Restricted Report L5H11a', 72]]], { y0: 80, pitch: 30 });
    const m = extractReportMetadata([cover]);
    expect(m.reportNumber).toContain('L5H11a');
    expect(m.reportId).toBe('NACA-ARR-L5H11a');
  });

  it('ends an untitled summary at the next first-line indent', () => {
    const body = (n: number) => 'sentence words continue across the measured tunnel section ' + n;
    const rows: Array<Array<[string, number]>> = [
      [['SUMMARY', 250]],
      ...Array.from({ length: 5 }, (_, i) => [[body(i), i === 0 ? 108 : 72] as [string, number]]),
      ...Array.from({ length: 4 }, (_, i) => [['second paragraph ' + body(i), i === 0 ? 108 : 72] as [string, number]]),
    ];
    const gap = page(rows, { y0: 120, pitch: 14 });
    const m = extractReportMetadata([page([[['Cover Title Here', 72]]]), gap]);
    expect(m.abstract).toContain('sentence words');
    expect(m.abstract).not.toContain('second paragraph');
  });
});
