import { describe, expect, it } from 'vitest';
import { BOILERPLATE, isBoilerplate, useBoilerplate } from '../boilerplate';

describe('boilerplate list', () => {
  const examples: Record<string, string> = {
    copyright: 'Copyright, 1902, by A. Author.',
    'printer-city': 'Acme Press, Boston',
    price: 'Price 10 cents',
    gpo: 'Government Printing Office',
    'advance-copy': 'Advance Copy',
    'library-slip': 'DATE DUE',
    'archive-notice': 'Historic, Archive Document',
    'microfilm-target': 'INTENTIONAL SECOND EXPOSURE',
    'imprint-company': 'ACME CORPORATION',
    'street-address': '17 SUMMER STREET',
    'postal-zone': 'WASHINGTON 25, D. C.',
    'library-stamp': 'THE NEW YORK PUBLIC LIBRARY',
  };
  it('every entry has an example here and a comment saying where it appears', () => {
    for (const e of BOILERPLATE) {
      expect(examples[e.id]).toBeDefined();
      expect(e.where.length).toBeGreaterThan(20);
      expect(isBoilerplate(examples[e.id])).toBe(true);
    }
  });
  it('ordinary headings that share a word are not boilerplate', () => {
    for (const t of ['PUBLISHERS NOTE', 'LIBRARY SERVICES', 'WAR STAMP AND WAR BOND SALES', 'The Press and the Public', 'CHAPTER III. COPYING METHODS']) expect(isBoilerplate(t)).toBe(false);
  });
  it('removing an entry stops it from matching (the ablation hook works)', () => {
    useBoilerplate(BOILERPLATE.filter(e => e.id !== 'advance-copy'));
    expect(isBoilerplate('Advance Copy')).toBe(false);
    useBoilerplate(BOILERPLATE);
    expect(isBoilerplate('Advance Copy')).toBe(true);
  });
});

describe('round 5 imprint entries', () => {
  it('a company name ending the line, a street address, a postal zone and a library stamp are boilerplate', () => {
    for (const t of ['HAWN CORPORATION', 'C. B. FILLEBROWN 17 SUMMER STREET, BOSTON', 'WASHINGTON 25, D. C.', 'THE NEW YORK PUBLIC LIBRARY', 'WASHINGTON PRINTING OFFICE']) expect(isBoilerplate(t)).toBe(true);
  });
  it('headings that merely mention a company or a street are not', () => {
    for (const t of ['COMPANY ORGANIZATION', 'THE CORPORATION AND ITS OFFICERS', 'STREET RAILWAYS', 'CHAPTER II. THE COMPANY OF THE GUARD']) expect(isBoilerplate(t)).toBe(false);
  });
});
