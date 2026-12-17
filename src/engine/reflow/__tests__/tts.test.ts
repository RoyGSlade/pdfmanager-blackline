// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ReflowDocument } from '../model';
import { buildTts, chunkText, lintTts, numberToOrdinal, numberToWords, romanToInt, speakRomanNumerals, splitSentences, stripOrphanSymbols, toSsml } from '../tts';

function doc(elements: ReflowDocument['elements']): ReflowDocument {
  return { elements, stats: { pages: 1, runningLinesDropped: 0, pageNumbersDropped: 0, runningHeads: [], paragraphsJoinedAcrossBreaks: 0, hyphensJoined: 0, hyphensKept: 0, stepsFound: 0, stepSequenceIssues: [], callouts: 0 } };
}
const para = (text: string) => ({ kind: 'paragraph' as const, text, page: 1, blockType: 'body' as const });

describe('roman numerals', () => {
  it('converts', () => {
    expect(romanToInt('XIV')).toBe(14);
    expect(romanToInt('mcmxii')).toBe(1912);
    expect(romanToInt('iiii')).toBe(0);
    expect(numberToWords(42)).toBe('forty-two');
    expect(numberToOrdinal(8)).toBe('eighth');
    expect(numberToOrdinal(21)).toBe('twenty-first');
  });
  it('speaks references sanely', () => {
    expect(speakRomanNumerals('See Chapter IV and Vol. II.')).toBe('See Chapter four and Volume two.');
    expect(speakRomanNumerals('under Henry VIII and Louis XIV')).toBe('under Henry the eighth and Louis the fourteenth');
    expect(speakRomanNumerals('(see p. xii, and pp. iii-v)')).toBe('(see page twelve, and pages three to five)');
    expect(speakRomanNumerals('I went to Paris')).toBe('I went to Paris');
  });
});

describe('sentences and chunks', () => {
  it('does not split after abbreviations or initials', () => {
    expect(splitSentences('Mr. Smith met Dr. Jones. They spoke. J. S. Mill agreed.')).toEqual(['Mr. Smith met Dr. Jones.', 'They spoke.', 'J. S. Mill agreed.']);
  });
  it('cuts chunks on sentence boundaries under the limit', () => {
    const text = Array.from({ length: 40 }, (_, i) => `This is sentence number ${i + 1} of the test.`).join(' ');
    const chunks = chunkText(text, 200);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(200);
      expect(c).toMatch(/\.$/);
    }
    expect(chunks.join(' ')).toBe(text);
  });
  it('splits an over-long sentence at clause marks', () => {
    const long = 'word, '.repeat(100).trim().replace(/,$/, '.');
    for (const c of chunkText(long, 120)) expect(c.length).toBeLessThanOrEqual(121);
  });
});

describe('speech stream', () => {
  it('drops symbols, note marks, captions and figures; moves notes to the chapter end', () => {
    const d = doc([
      { kind: 'heading', level: 1, text: 'CHAPTER I', page: 1 },
      para('It was a bright day* in May. ~ ~ ~ “Come here,” she said.'),
      { kind: 'footnote', text: '* A note about the day.', page: 1 },
      { kind: 'caption', text: 'Fig. 3. A tree', page: 1 },
      { kind: 'figure', page: 1 },
      para('Then the king, Henry VIII, arrived. See p. xii.'),
      { kind: 'heading', level: 1, text: 'CHAPTER II', page: 2 },
      para('The next chapter begins.'),
    ]);
    const t = buildTts(d);
    expect(t.text).toContain('Chapter One.');
    expect(t.text).toContain('Henry the eighth');
    expect(t.text).toContain('page twelve');
    expect(t.text).not.toMatch(/\*|~|Fig\./);
    const notesAt = t.text.indexOf('Notes.');
    expect(notesAt).toBeGreaterThan(t.text.indexOf('page twelve'));
    expect(notesAt).toBeLessThan(t.text.indexOf('Chapter Two'));
    expect(t.notesMoved).toBe(1);
    expect(t.skipped).toMatchObject({ captions: 1, figures: 1 });
    expect(lintTts(t)).toEqual([]);
    expect(t.chunks.every(c => /[.?!:;]["”]?$/.test(c.text))).toBe(true);
  });
  it('lint finds orphan symbols, stray numerals and unclosed quotes', () => {
    const issues = lintTts({ text: 'a good line.\n\n42\n\nbad ^ symbol here.\n\n“unclosed quote.\n', chunks: [] }).map(i => i.rule);
    expect(issues).toEqual(expect.arrayContaining(['stray-numeral', 'orphan-symbol', 'unclosed-quote']));
  });
  it('strips ornament runs and lone symbols but keeps punctuation', () => {
    expect(stripOrphanSymbols('One. * * * Two, three; "four"? Yes! ^ done')).toBe('One. Two, three; "four"? Yes! done');
  });
  it('writes SSML', () => {
    const s = toSsml({ text: 'One. Two.\n\nThree & four.\n' });
    expect(s).toContain('<p><s>One.</s><s>Two.</s></p>');
    expect(s).toContain('Three &amp; four.');
  });
});

describe('front matter, lists and debris are not read', () => {
  it('skips imprint lines and a list of illustrations', () => {
    const d = doc([
      para('Entered according to Act of Congress, in the year 1881, by LEE AND SHEPARD.'),
      para('1881, By LEE AND SHEPARD.'),
      { kind: 'heading', level: 1, text: 'List of Illustrations.', page: 1 },
      para('"The great house crowded full of guests" Frontispiece.'),
      para('"At her old home" 7'),
      para('Designed by S. G. McCutcheon.'),
      { kind: 'heading', level: 1, text: 'Hannah Jane', page: 2 },
      para('She sat by the window and watched the long road, and the evening came down slowly over the hills.'),
    ]);
    const t = buildTts(d).text;
    expect(t).not.toMatch(/Lee and Shepard|LEE AND SHEPARD|Frontispiece|old home|McCutcheon/);
    expect(t).toContain('She sat by the window');
  });
  it('drops scan debris and dot-leader rows', () => {
    const t = buildTts(doc([para('Ro eee oe se ee ee.'), para('At her old home in Piketon ........ 7'), para('The evening came down over the quiet hills.')])).text;
    expect(t).not.toMatch(/eee|Piketon/);
    expect(t).toContain('quiet hills');
  });
});

describe('stray marks', () => {
  it('drops a scrap of ornament with a stray number, keeps "Chapter 4" and real short lines', () => {
    const t = buildTts(doc([para('J! 4 erst.'), para('Chapter 4'), para('Oh, no!'), para('The evening came down over the quiet hills.')])).text;
    expect(t).not.toMatch(/erst/);
    expect(t).toContain('Chapter 4');
    expect(t).toContain('Oh, no!');
  });
});
