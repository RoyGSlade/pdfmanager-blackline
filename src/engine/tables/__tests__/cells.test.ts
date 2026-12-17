import { describe, expect, it } from 'vitest';
import { describeCell, makeCell, normaliseSigns, parseFraction, parseNumber, parseQuantity, repairDecimals, repairDigits, stripLeaders } from '../cells';

describe('cell values', () => {
  it('keeps signs: typographic minus becomes a sign, dashes between words stay', () => {
    expect(normaliseSigns('−0.70')).toBe('-0.70');
    expect(normaliseSigns('–12')).toBe('-12');
    expect(normaliseSigns('Mach 0.2 – 0.3')).toBe('Mach 0.2 – 0.3');
    expect(parseNumber('−1.911')).toBe(-1.911);
  });

  it('reads exponents in several spellings', () => {
    expect(parseNumber('1.5E-03')).toBeCloseTo(0.0015);
    expect(parseNumber('3.24 x 10 6')).toBeCloseTo(3240000);
    expect(parseNumber('2.5×10-3')).toBeCloseTo(0.0025);
    expect(parseNumber('1,181,245')).toBe(1181245);
    expect(parseNumber('(1,234)')).toBe(-1234);
    expect(parseNumber('(13)')).toBeUndefined(); // equation number, not a value
  });

  it('reads fractions and units', () => {
    expect(parseFraction('3 1/2')).toBe(3.5);
    expect(parseFraction('3-1/4')).toBe(3.25);
    expect(parseFraction('½')).toBe(0.5);
    expect(parseQuantity('12.5 lb')).toEqual({ value: 12.5, unit: 'lb' });
    expect(parseQuantity('2122.00794 lb ⁄ ft 2')?.value).toBeCloseTo(2122.00794);
    expect(parseQuantity('3.726* 10 -7 lbf ∗ s ⁄ ft 2')?.value).toBeCloseTo(3.726e-7);
    expect(describeCell('56.9 ℉').kind).toBe('quantity');
    expect(describeCell('15-30%').kind).toBe('range');
    expect(describeCell('0.1, 0.2, 0.3').kind).toBe('list');
    expect(describeCell('Airfoil 1').kind).toBe('text');
    expect(describeCell('2.').kind).toBe('text'); // list marker
  });

  it('repairs OCR digit slips only in numeric columns and keeps the raw text', () => {
    expect(repairDigits('1O5')).toBe('105');
    expect(repairDigits('l,419')).toBe('1,419');
    expect(repairDigits('Brooksville')).toBeUndefined();
    const c = makeCell('3O5', true);
    expect(c.text).toBe('305');
    expect(c.raw).toBe('3O5');
    expect(makeCell('3O5', false).text).toBe('3O5');
  });

  it('puts back a lost decimal point only when the whole column agrees', () => {
    expect(repairDecimals(['5.45', '5.45', '545', '5.45', '3.27'])).toEqual(['5.45', '5.45', '5.45', '5.45', '3.27']);
    expect(repairDecimals(['10', '20', '545'])).toEqual(['10', '20', '545']);
  });

  it('strips dotted leaders', () => {
    expect(stripLeaders('Brooksville ........ 1,419')).toEqual({ text: 'Brooksville 1,419', hadLeader: true });
    expect(stripLeaders('Plain text. Fine.').hadLeader).toBe(false);
  });
});
