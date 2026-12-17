import { describe, expect, it } from 'vitest';
import { hasMathSymbols, hasUnmappedGlyphs, mathDensity, toLatex, toUnicodeScript } from '../math';

describe('math text helpers', () => {
  it('turns Greek and operators into LaTeX', () => {
    expect(toLatex('α ≤ β + γ')).toBe('\\alpha \\le \\beta + \\gamma');
    expect(toLatex('Σ x ± ∞')).toBe('\\Sigma x \\pm \\infty');
    expect(toLatex('100%')).toBe('100\\%');
  });
  it('knows what counts as math', () => {
    expect(hasMathSymbols('angle α')).toBe(true);
    expect(hasMathSymbols('plain words')).toBe(false);
    expect(mathDensity('x = a + b')).toBeGreaterThan(0.3);
    expect(mathDensity('the quick brown fox')).toBe(0);
  });
  it('detects private-use glyphs from unmapped symbol fonts', () => {
    expect(hasUnmappedGlyphs('x  y')).toBe(true);
    expect(hasUnmappedGlyphs('x ≤ y')).toBe(false);
  });
  it('maps scripts to Unicode only when every character exists', () => {
    expect(toUnicodeScript('12', 'sub')).toBe('₁₂');
    expect(toUnicodeScript('n+1', 'sup')).toBe('ⁿ⁺¹');
    expect(toUnicodeScript('q', 'sub')).toBeUndefined();
  });
});
