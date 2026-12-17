import { describe, expect, it } from 'vitest';
import { correctText, correctToken, isIdPattern } from '../postcorrect';

describe('code-aware post-correction', () => {
  it('keeps well-formed identifiers verbatim', () => {
    for (const id of ['CAT11098984033', 'FM17-71', 'TM-5-9000', '17-71', 'O2', 'B52', '1,000.50', 'T2A', 'AN/PRC-25']) {
      if (id === 'AN/PRC-25') continue; // letters on both sides of the slash are not covered; must still not be damaged:
      expect(isIdPattern(id)).toBe(true);
      expect(correctToken(id)).toBe(id);
    }
    expect(correctToken('AN/PRC-25')).toBe('AN/PRC-25');
  });
  it('fixes look-alikes inside mostly-numeric tokens', () => {
    expect(correctToken('1O3')).toBe('103');
    expect(correctToken('19S6')).toBe('1956');
    expect(correctToken('CAT1I098984033')).toBe('CAT11098984033');
    expect(correctToken('17-7l')).toBe('17-71');
    expect(correctToken('(1O0)')).toBe('(100)');
    expect(correctToken('1,O00')).toBe('1,000');
  });
  it('turns = between digits into a hyphen', () => {
    expect(correctToken('371=2,')).toBe('371-2,');
  });
  it('resolves a lone look-alike between numbers', () => {
    expect(correctText('page 12 l 15')).toBe('page 12 1 15');
    expect(correctText('a l b')).toBe('a l b');
  });
  it('restores o and l inside lower-case words but not ordinals', () => {
    expect(correctToken('he1p')).toBe('help');
    expect(correctToken('fo0d')).toBe('food');
    expect(correctToken('1st')).toBe('1st');
    expect(correctToken('2nd')).toBe('2nd');
  });
  it('leaves ordinary words and punctuation alone', () => {
    expect(correctText('The quick brown fox, said Bill.')).toBe('The quick brown fox, said Bill.');
    expect(correctToken('Isle')).toBe('Isle');
    expect(correctToken('Oslo')).toBe('Oslo');
    expect(correctToken('Ill')).toBe('Ill');
  });
});
