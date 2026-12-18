// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { decideHyphen, dehyphenateLines, measureOov, countLineEndHyphens } from '../hyphen';
import { isKnownWord, isRoman, lexicon } from '../lexicon';
import { balanceQuotes, curlyQuotes, normalizeChars, repairOcrLine, repairOcrWord } from '../normalize';

describe('word list', () => {
  it('is bundled and knows ordinary words', () => {
    expect(lexicon().size).toBeGreaterThan(60000);
    for (const w of ['continued', 'government', 'honour', 'colour', 'the', 'a', 'I']) expect(isKnownWord(w), w).toBe(true);
    for (const w of ['continu', 'govern-ment', 'tbe', 'qzxv']) expect(isKnownWord(w), w).toBe(false);
  });
  it('knows possessives and plurals of known words, and roman numerals', () => {
    expect(isKnownWord("farmer's")).toBe(true);
    expect(isRoman('XIV')).toBe(true);
    expect(isRoman('hello')).toBe(false);
  });
});

describe('de-hyphenation', () => {
  it('joins a split word when the whole is a word', () => {
    expect(decideHyphen('con', 'tinued')).toBe('join');
    const r = dehyphenateLines(['it was con-', 'tinued until night.']);
    expect(r.lines).toEqual(['it was continued', 'until night.']);
    expect(r.joined).toBe(1);
  });
  it('keeps a real compound', () => {
    expect(decideHyphen('well', 'known')).toBe('keep');
    const r = dehyphenateLines(['a well-', 'known fact about']);
    expect(r.lines[0]).toBe('a well-known');
    expect(r.kept).toBe(1);
  });
  it('keeps a hyphen before a capital (Anglo-Saxon) and between years', () => {
    expect(decideHyphen('Anglo', 'Saxon')).toBe('keep');
    expect(dehyphenateLines(['in 1914-', '1918 the war']).joined).toBe(0);
  });
  it('joins when neither side is a word (a split name or a rare word)', () => {
    expect(decideHyphen('Tren', 'ton')).toBe('join');
  });
  it('does nothing to a line that does not end in a hyphen', () => {
    expect(dehyphenateLines(['one line', 'two lines']).lines).toEqual(['one line', 'two lines']);
  });
});

describe('character normalisation', () => {
  it('expands ligatures and long s, drops soft hyphens', () => {
    expect(normalizeChars('ﬁnal ﬂow oﬃce ſome­')).toBe('final flow office some');
  });
  it('repairs dashes and double-apostrophe quotes', () => {
    expect(normalizeChars("he said--and left")).toBe('he said—and left');
    expect(normalizeChars("``Yes,'' he said")).toBe('“Yes,” he said');
  });
  it('makes straight quotes curly by position', () => {
    expect(curlyQuotes('"Hello," she said. It\'s "fine".')).toBe('“Hello,” she said. It’s “fine”.');
  });
  it('balances quotes for speech', () => {
    expect(balanceQuotes('“I went home.')).toBe('I went home.');
    expect(balanceQuotes('He said “hello” to me.')).toBe('He said “hello” to me.');
    expect(balanceQuotes('and then home.”')).toBe('and then home.');
  });
});

describe('OCR word repair', () => {
  it('fixes look-alike letters when exactly one dictionary word results', () => {
    expect(repairOcrWord('tbe')).toBe('the');
    expect(repairOcrWord('fome')).toBe('some');
    expect(repairOcrWord('rnoney')).toBe('money');
    expect(repairOcrLine('fo tbe rnoney')).toContain('the money');
  });
  it('leaves good words, names and short tokens alone', () => {
    for (const w of ['the', 'Hannah', 'Trenton', 'NASA', 'ok', '1914']) expect(repairOcrWord(w)).toBe(w);
  });
  it('keeps punctuation around a repaired word', () => {
    expect(repairOcrWord('(tbe,')).toBe('(the,');
  });
});

describe('out-of-vocabulary measure', () => {
  it('drops after clean-up of broken words', () => {
    const raw = 'The govern-\nment con-\ntinued to ſpeak of the ﬁne tbe rnatter.';
    const cleaned = dehyphenateLines(raw.split('\n')).lines.join(' ');
    const fixed = repairOcrLine(normalizeChars(cleaned));
    const before = measureOov(raw);
    const after = measureOov(fixed);
    expect(after.rate).toBeLessThan(before.rate);
    expect(after.oov).toBe(0);
    expect(countLineEndHyphens(raw)).toBe(2);
  });
});

describe('verse and elision repairs', () => {
  it('restores the apostrophe of an elision', async () => {
    const { repairOcrLine } = await import('../normalize');
    expect(repairOcrLine('far than mine—Twas to make')).toBe("far than mine—'Twas to make");
    expect(repairOcrLine('"Twas the night')).toBe("'Twas the night");
    expect(repairOcrLine('Tis done')).toBe("'Tis done");
  });
  it('drops a stop after a word that cannot end a sentence', async () => {
    const { repairOcrLine } = await import('../normalize');
    expect(repairOcrLine('Has never with. Ophelia wept')).toBe('Has never with Ophelia wept');
    expect(repairOcrLine('He went home. Ophelia wept')).toBe('He went home. Ophelia wept');
  });
  it('reads guillemets in English text as quotes', async () => {
    const { normalizeChars } = await import('../normalize');
    expect(normalizeChars('on « Hell,”')).toBe('on “ Hell,”');
  });
});
