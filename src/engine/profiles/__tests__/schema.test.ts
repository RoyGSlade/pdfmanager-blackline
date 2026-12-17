import { describe, expect, it } from 'vitest';
import { emptyProfile, LIMITS, looksLikeSsn, parseProfile, YES_NO_QUESTIONS } from '../schema';
import { sampleProfile } from './fixtures';

describe('parseProfile', () => {
  it('round-trips a valid profile unchanged', () => {
    const profile = sampleProfile();
    const { profile: parsed, problems } = parseProfile(JSON.stringify(profile));
    expect(problems).toEqual([]);
    expect(parsed).toEqual(profile);
  });

  it('rejects input that is not a profile', () => {
    expect(parseProfile('{not json').profile).toBeNull();
    expect(parseProfile('{not json').problems[0]).toMatch(/could not be read as JSON/);
    expect(parseProfile('[1,2]').profile).toBeNull();
    expect(parseProfile(42).profile).toBeNull();
  });

  it('fills in missing parts with empty values', () => {
    const { profile, problems } = parseProfile({ name: 'Bare' });
    expect(problems).toEqual([]);
    expect(profile?.name).toBe('Bare');
    expect(profile?.personal.address.city).toBe('');
    expect(profile?.employment).toEqual([]);
    expect(profile?.defaults.naText).toBe('N/A');
    expect(Object.keys(profile!.defaults.answers)).toEqual(YES_NO_QUESTIONS.map(question => question.id));
  });

  it('empties values of the wrong type and says so', () => {
    const { profile, problems } = parseProfile({
      name: 'Types',
      personal: { firstName: { nested: true }, lastName: 12345, phones: 'not an object', email: ['a'] },
      employment: [{ employer: 'Ok Co', supervisor: false, mayContact: 'maybe' }],
      references: 'nope',
      defaults: { answers: { overtime: 'YES', drugTest: 7 }, fillBlanksWithNA: 'yes' },
    });
    expect(profile?.personal.firstName).toBe('');
    // Numbers become text: a ZIP or years-known typed as a number is still fine.
    expect(profile?.personal.lastName).toBe('12345');
    expect(profile?.personal.phones).toEqual({ home: '', mobile: '', work: '' });
    expect(profile?.personal.email).toBe('');
    expect(profile?.employment[0]).toMatchObject({ employer: 'Ok Co', supervisor: '', mayContact: '' });
    expect(profile?.references).toEqual([]);
    expect(profile?.defaults.answers.overtime).toBe('yes');
    expect(profile?.defaults.answers.drugTest).toBe('');
    expect(profile?.defaults.fillBlanksWithNA).toBe(false);
    expect(problems).toEqual(expect.arrayContaining([
      'First name was not text, so it was left empty.',
      'Employer 1 supervisor was not text, so it was left empty.',
      'Employer 1 may we contact should be yes or no, so it was left unanswered.',
      'Reference was not a list, so it was left empty.',
    ]));
  });

  it('drops unknown keys and anything that looks like an SSN or password', () => {
    const { profile, problems } = parseProfile({
      name: 'Extras',
      favouriteColour: 'blue',
      ssn: '123-45-6789',
      personal: { firstName: 'Ann', password: 'hunter2', otherNames: '123-45-6789', nickname: 'A' },
    });
    const text = JSON.stringify(profile);
    expect(text).not.toContain('123-45-6789');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('favouriteColour');
    expect(text).not.toContain('nickname');
    expect(profile?.personal.firstName).toBe('Ann');
    expect(problems.join(' ')).toMatch(/Social Security number or password was left out/);
    expect(problems.join(' ')).toMatch(/favouriteColour/);
  });

  it('caps text length and list sizes', () => {
    const long = 'x'.repeat(LIMITS.short + 50);
    const { profile, problems } = parseProfile({
      name: 'n'.repeat(200),
      personal: { firstName: long },
      employment: Array.from({ length: 8 }, (_, index) => ({ employer: `Co ${index}`, duties: 'd'.repeat(LIMITS.long + 10) })),
      references: Array.from({ length: 5 }, () => ({ name: 'R' })),
    });
    expect(profile?.name).toHaveLength(LIMITS.profileName);
    expect(profile?.personal.firstName).toHaveLength(LIMITS.short);
    expect(profile?.employment).toHaveLength(LIMITS.employment);
    expect(profile?.employment[0].duties).toHaveLength(LIMITS.long);
    expect(profile?.references).toHaveLength(LIMITS.references);
    expect(problems).toEqual(expect.arrayContaining([
      `Only the first ${LIMITS.employment} employer entries were kept.`,
      `First name was longer than ${LIMITS.short} characters and was cut short.`,
    ]));
  });

  it('keeps custom yes/no questions with words and drops empty ones', () => {
    const { profile } = parseProfile({
      defaults: { custom: [{ id: 'q1', question: 'relocate, move', answer: 'no' }, { question: '   ', answer: 'yes' }, 'junk'] },
    });
    expect(profile?.defaults.custom).toEqual([{ id: 'q1', question: 'relocate, move', answer: 'no' }]);
  });

  it('makes fresh ids for bad ones and keeps good ones', () => {
    expect(parseProfile({ id: 'prof_abc' }).profile?.id).toBe('prof_abc');
    expect(parseProfile({ id: '<script>' }).profile?.id).toMatch(/^prof_/);
    // Ids keep the shape the app gives them, so nothing else can be stored in one.
    const { profile } = parseProfile({ id: 'Robin-123-45-6789', defaults: { custom: [
      { id: '123-45-6789', question: 'relocate', answer: 'yes' },
      { id: 'q_123456789', question: 'travel', answer: 'yes' },
      { id: 'q_lq3x8k2a_ab12c', question: 'nights', answer: 'no' },
    ] } });
    expect(profile?.id).toMatch(/^prof_[a-z0-9]+_[a-z0-9]+$/);
    const ids = profile!.defaults.custom.map(item => item.id);
    expect(ids[0]).toMatch(/^q_[a-z0-9]+_[a-z0-9]+$/);
    expect(ids[1]).not.toBe('q_123456789');
    expect(ids[2]).toBe('q_lq3x8k2a_ab12c');
    expect(JSON.stringify(profile)).not.toMatch(/6789/);
  });

  it('never keeps an SSN in the profile name', () => {
    const { profile, problems } = parseProfile({ name: 'Robin 123-45-6789' });
    expect(profile?.name).toBe('Imported profile');
    expect(problems.join(' ')).toMatch(/Social Security number/);
    expect(parseProfile({ name: 'Robin 123456789' }).profile?.name).toBe('Imported profile');
    expect(parseProfile({ name: 'Hospital jobs 2026' }).profile?.name).toBe('Hospital jobs 2026');
  });
});

describe('looksLikeSsn', () => {
  it('spots the usual SSN shapes and leaves phones and ZIP codes alone', () => {
    expect(looksLikeSsn('123-45-6789')).toBe(true);
    expect(looksLikeSsn('my number 123 45 6789')).toBe(true);
    expect(looksLikeSsn('555-123-4567')).toBe(false);
    expect(looksLikeSsn('48178-1234')).toBe(false);
    expect(looksLikeSsn('1-800-555-1234')).toBe(false);
  });

  it('spots the other ways people write one', () => {
    for (const text of ['123456789', 'SSN:123456789', '123.45.6789', '123\u201345\u20136789', '123 - 45 - 6789', '123\u221245\u22126789',
      '\uFF11\uFF12\uFF13-\uFF14\uFF15-\uFF16\uFF17\uFF18\uFF19', '\u0661\u0662\u0663-\u0664\u0665-\u0666\u0667\u0668\u0669', '123-45-6789x']) {
      expect(looksLikeSsn(text), text).toBe(true);
    }
    for (const text of ['5551234567', '(555) 123-4567', '555.123.4567', '48178', '12/31/2026', 'xxx-xx-6789', '+1 555 123 4567']) {
      expect(looksLikeSsn(text), text).toBe(false);
    }
  });

  it('an empty profile has nothing in it', () => {
    const profile = emptyProfile('Blank', 1);
    expect(profile.createdAt).toBe(1);
    expect(profile.defaults.naText).toBe('N/A');
  });
});
