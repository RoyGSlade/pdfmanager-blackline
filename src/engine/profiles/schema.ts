// Auto-fill profiles: the details a person types into job applications again
// and again, kept on this device only. Plain data, no secrets: there is no
// place for a Social Security number or a password, and parseProfile drops
// anything that looks like one.
import { generateId } from '../../utils/crypto';

export const PROFILE_VERSION = 1;

export const LIMITS = {
  employment: 5,
  references: 3,
  colleges: 4,
  certifications: 6,
  customAnswers: 30,
  profiles: 25,
  /** Short text: names, cities, phone numbers. */
  short: 120,
  /** Addresses and one-line answers. */
  medium: 300,
  /** Duties, skills, training. */
  long: 2000,
  profileName: 60,
} as const;

/** '' means "not answered": nothing is filled for that question. */
export type YesNo = '' | 'yes' | 'no';

export interface Address {
  street: string;
  line2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

export interface Phones {
  home: string;
  mobile: string;
  work: string;
}

export interface PersonalInfo {
  fullName: string;
  firstName: string;
  middleName: string;
  lastName: string;
  otherNames: string;
  address: Address;
  /** Leave empty when it is the same as the home address. */
  mailingAddress: Address;
  phones: Phones;
  email: string;
  /** Optional; many people prefer to leave it out. */
  dateOfBirth: string;
}

export interface HighSchool {
  name: string;
  address: string;
  city: string;
  state: string;
  graduated: YesNo;
  ged: YesNo;
  year: string;
}

export interface College {
  name: string;
  address: string;
  city: string;
  state: string;
  degree: string;
  major: string;
  from: string;
  to: string;
  graduated: YesNo;
}

export interface Certification {
  name: string;
  issuer: string;
  number: string;
  expires: string;
}

export interface Education {
  highSchool: HighSchool;
  colleges: College[];
  certifications: Certification[];
  otherTraining: string;
  skills: string;
}

export interface Employer {
  employer: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  phone: string;
  supervisor: string;
  jobTitle: string;
  from: string;
  /** "Present" for a current job. */
  to: string;
  startingPay: string;
  endingPay: string;
  duties: string;
  reasonForLeaving: string;
  mayContact: YesNo;
}

export interface Reference {
  name: string;
  relationship: string;
  phone: string;
  yearsKnown: string;
}

export interface CustomAnswer {
  id: string;
  /** Words to look for in the question, e.g. "relocate" or "work weekends, weekend shifts". */
  question: string;
  answer: YesNo;
}

export interface Defaults {
  /** Answers to the common questions in YES_NO_QUESTIONS, keyed by their id. */
  answers: Record<string, YesNo>;
  /** The person's own questions, matched by the words they typed. */
  custom: CustomAnswer[];
  /** What "Fill blanks with N/A" types. */
  naText: string;
  /** Offer to fill the remaining blanks with naText when auto-filling. */
  fillBlanksWithNA: boolean;
}

export interface Profile {
  version: typeof PROFILE_VERSION;
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  personal: PersonalInfo;
  education: Education;
  /** Most recent first. */
  employment: Employer[];
  references: Reference[];
  defaults: Defaults;
}

export interface YesNoQuestion {
  id: string;
  /** Shown in the profile editor. */
  label: string;
  /** A question matches when every word of one phrase is in it. */
  phrases: string[];
  /** A question that has any of these is a different question. */
  unless?: string[];
  /** A question that also has any of these is narrower ("...of a felony?"): a "no" still answers it, a "yes" does not. */
  onlyNo?: string[];
  /** Single tick boxes (no yes/no pair) are ticked for a "yes" answer. */
  tickBox?: boolean;
  /**
   * A question where "yes" is the answer people avoid ("Ever convicted?"). The
   * others ask about willingness or ability, so a question that turns them
   * around ("Have you ever failed...", "Do you need...") is a different one.
   */
  negative?: boolean;
}

/** Common yes/no questions on job applications. */
export const YES_NO_QUESTIONS: YesNoQuestion[] = [
  { id: 'workEligible', label: 'Legally allowed to work in the U.S.', phrases: ['eligib', 'legally work', 'legally authorized', 'lawful employment', 'authorized to work', 'work authorization', 'right to work', 'employment authorization', 'verify eligibility'], unless: ['sponsor', 'visa', 'rehire', 're hire'] },
  { id: 'over18', label: 'At least 18 (or can prove age)', phrases: ['over 18', 'at least 18', '18 years', '18 or older', 'proof of age', 'prove age', 'prove your age'], unless: ['under', 'younger', 'less than'] },
  { id: 'drugTest', label: 'Willing to take a drug test', phrases: ['drug test', 'drug testing', 'drug screen', 'drugs test', 'drugs screen', 'urine', 'substance screen', 'substance test'], unless: ['convicted', 'conviction', 'dui', 'influence', 'illegal', 'abuse', 'you use', 'you used', 'currently using', 'failed', 'refused', 'positive', 'possession'] },
  { id: 'backgroundCheck', label: 'Agree to a background check', phrases: ['background check', 'background investigation', 'background screen', 'exclusion list', 'criminal record check'], unless: ['excluded', 'debarred', 'sanctioned', 'ever been'] },
  { id: 'overtime', label: 'Can work overtime', phrases: ['overtime'] },
  { id: 'english', label: 'Speak, read and write English', phrases: ['english'], unless: ['other than', 'besides', 'second language', 'first language', 'native', 'other languages'] },
  { id: 'driversLicense', label: "Have a valid driver's license", phrases: ['driver license', 'drivers license', 'driving license', 'valid license'], unless: ['number', 'expiration', 'state of', 'suspend', 'revoke', 'violation', 'accident', 'points'] },
  { id: 'transportation', label: 'Have reliable transportation', phrases: ['transportation'] },
  { id: 'travel', label: 'Willing to travel', phrases: ['travel'] },
  { id: 'relocate', label: 'Willing to relocate', phrases: ['relocat'] },
  { id: 'convicted', label: 'Ever convicted of a crime', phrases: ['convicted', 'conviction', 'felony'], unless: ['explain', 'describe', 'date', 'charge'],
    onlyNo: ['felony', 'misdemeanor', 'dui', 'dwi', 'influence', 'years', 'within', 'last', 'past'], negative: true },
  { id: 'availableDays', label: 'Available days', phrases: ['days', 'day shift'], unless: ['how many', 'absent', 'missed', 'sick', 'notice', 'per week', 'within', 'start', 'evening', 'nights', 'weekend'], tickBox: true },
  { id: 'availableEvenings', label: 'Available evenings', phrases: ['evening'], unless: ['how many', 'per week'], tickBox: true },
  { id: 'availableNights', label: 'Available nights', phrases: ['nights', 'night shift'], unless: ['how many', 'per week'], tickBox: true },
  { id: 'availableWeekends', label: 'Available weekends', phrases: ['weekend'], unless: ['how many', 'per month'], tickBox: true },
];

const emptyAddress = (): Address => ({ street: '', line2: '', city: '', state: '', zip: '', country: '' });

export const emptyEmployer = (): Employer => ({
  employer: '', address: '', city: '', state: '', zip: '', phone: '', supervisor: '', jobTitle: '',
  from: '', to: '', startingPay: '', endingPay: '', duties: '', reasonForLeaving: '', mayContact: '',
});

export const emptyReference = (): Reference => ({ name: '', relationship: '', phone: '', yearsKnown: '' });

export const emptyCollege = (): College => ({
  name: '', address: '', city: '', state: '', degree: '', major: '', from: '', to: '', graduated: '',
});

export const emptyCertification = (): Certification => ({ name: '', issuer: '', number: '', expires: '' });

export function emptyProfile(name = 'My profile', now = Date.now()): Profile {
  return {
    version: PROFILE_VERSION,
    id: generateId('prof'),
    name,
    createdAt: now,
    updatedAt: now,
    personal: {
      fullName: '', firstName: '', middleName: '', lastName: '', otherNames: '',
      address: emptyAddress(), mailingAddress: emptyAddress(),
      phones: { home: '', mobile: '', work: '' }, email: '', dateOfBirth: '',
    },
    education: {
      highSchool: { name: '', address: '', city: '', state: '', graduated: '', ged: '', year: '' },
      colleges: [], certifications: [], otherTraining: '', skills: '',
    },
    employment: [],
    references: [],
    defaults: {
      answers: Object.fromEntries(YES_NO_QUESTIONS.map(question => [question.id, ''])),
      custom: [],
      naText: 'N/A',
      fillBlanksWithNA: false,
    },
  };
}

/**
 * Words that turn a willingness or ability question around, or ask about the
 * past: a "yes" to "Willing to take a drug test" says nothing about "Have you
 * ever failed a drug test?" or "Do you need transportation assistance?".
 */
const TURNED = /\b(ever|fail|failed|fails|failing|failure|refus\w*|rehab\w*|treatment|violat\w*|restrict\w*|need|needs|interpret\w*|assist|assistance|denied|deny|dismiss\w*|terminat\w*|fired|discharged|convict\w*|disciplin\w*|suspen\w*|revok\w*|questioned|positive|unable|cannot|object|objection|accommodat\w*|limitation\w*|problem\w*|difficult\w*|prevent\w*)\b/;
/** Questions about the past or about what someone lacks, not about what they will or can do. */
const HISTORY = /\b(have|has|had|were|was|did) (you|your|anyone)\b|\b(do|will|would) you (need|require)\b|\b(do|does) you have any\b|\b(is|are) there any\b/;

/**
 * True when a (normalized) question is not the plain "are you willing / able"
 * kind: it asks about the past, a need, a restriction or a failure. `allowed`
 * holds the words of the person's own phrase, which may use those words.
 */
export function turnedQuestion(normalized: string, allowed = '') {
  const text = normalized.replace(/\bwithout (any )?restrictions?\b/g, ' ');
  const own = new Set(allowed.split(' ').filter(Boolean));
  for (const match of text.matchAll(new RegExp(TURNED.source, 'g'))) {
    if (!own.has(match[1])) return true;
  }
  const history = HISTORY.exec(text);
  return !!history && !history[0].split(' ').every(word => own.has(word));
}

/** Folds full-width and other Unicode digits to 0-9 and every dash to "-". */
function plainDigits(text: string) {
  return text
    .normalize('NFKC')
    .replace(/\p{Nd}/gu, digit => {
      const code = digit.codePointAt(0)!;
      // Every Unicode decimal digit block runs 0-9 in order.
      for (let zero = code; zero > code - 10; zero -= 1) {
        if (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) continue;
        return String(code - zero);
      }
      return digit;
    })
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-');
}

/**
 * A Social Security number in any of the usual spellings: 123-45-6789,
 * 123 45 6789, 123.45.6789, 123 - 45 - 6789, with any dash, in full-width
 * digits, or as a bare run of nine digits.
 */
export function looksLikeSsn(text: string) {
  const plain = plainDigits(text);
  if (/(?<![\d-])\d{3}\s*[-.\s/]\s*\d{2}\s*[-.\s/]\s*\d{4}(?![\d]|-\d)/.test(plain)) return true;
  return /(?<!\d)\d{9}(?!\d)/.test(plain);
}

// ---------------------------------------------------------------------------
// Tolerant parsing. Every known key is checked; unknown keys are dropped;
// wrong types become empty values; long text is cut. Problems are reported in
// plain words so an import can say what it left out.

type Kind = 'short' | 'medium' | 'long' | 'yesno';
type Spec = { [key: string]: Kind | Spec };

const ADDRESS: Spec = { street: 'medium', line2: 'medium', city: 'short', state: 'short', zip: 'short', country: 'short' };
const PERSONAL: Spec = {
  fullName: 'short', firstName: 'short', middleName: 'short', lastName: 'short', otherNames: 'medium',
  address: ADDRESS, mailingAddress: ADDRESS,
  phones: { home: 'short', mobile: 'short', work: 'short' }, email: 'short', dateOfBirth: 'short',
};
const HIGH_SCHOOL: Spec = { name: 'medium', address: 'medium', city: 'short', state: 'short', graduated: 'yesno', ged: 'yesno', year: 'short' };
const COLLEGE: Spec = {
  name: 'medium', address: 'medium', city: 'short', state: 'short', degree: 'short', major: 'short',
  from: 'short', to: 'short', graduated: 'yesno',
};
const CERTIFICATION: Spec = { name: 'medium', issuer: 'medium', number: 'short', expires: 'short' };
const EMPLOYER: Spec = {
  employer: 'medium', address: 'medium', city: 'short', state: 'short', zip: 'short', phone: 'short',
  supervisor: 'short', jobTitle: 'short', from: 'short', to: 'short', startingPay: 'short', endingPay: 'short',
  duties: 'long', reasonForLeaving: 'medium', mayContact: 'yesno',
};
const REFERENCE: Spec = { name: 'short', relationship: 'short', phone: 'short', yearsKnown: 'short' };

const LABELS: Record<string, string> = {
  fullName: 'full name', firstName: 'first name', middleName: 'middle name', lastName: 'last name',
  otherNames: 'other names', mailingAddress: 'mailing address', dateOfBirth: 'date of birth', line2: 'address line 2',
  zip: 'ZIP code', highSchool: 'high school', ged: 'GED', jobTitle: 'job title', startingPay: 'starting pay',
  endingPay: 'ending pay', reasonForLeaving: 'reason for leaving', mayContact: 'may we contact',
  yearsKnown: 'years known', otherTraining: 'other training', naText: 'N/A text', fillBlanksWithNA: 'fill blanks with N/A',
  personal: '', phones: 'phone',
};

const SECRET_KEY = /ssn|social.?sec|soc.?sec|pass.?word|passcode|^pin$|secret/i;

export interface ParseResult {
  /** null only when the input is not a profile at all. */
  profile: Profile | null;
  /** Plain-language notes on what was fixed or left out. */
  problems: string[];
}

class Problems {
  list: string[] = [];
  unknown = new Set<string>();
  secrets = false;
  add(text: string) { if (!this.list.includes(text)) this.list.push(text); }
}

function where(path: string[]) {
  return path
    .map(part => /^\d+$/.test(part) ? String(Number(part) + 1) : LABELS[part] ?? part)
    .filter(Boolean)
    .join(' ');
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function readText(value: unknown, kind: Exclude<Kind, 'yesno'>, path: string[], problems: Problems): string {
  if (value === undefined || value === null) return '';
  let text: string;
  if (typeof value === 'string') text = value;
  else if (typeof value === 'number' && Number.isFinite(value)) text = String(value);
  else {
    problems.add(`${capitalize(where(path))} was not text, so it was left empty.`);
    return '';
  }
  // Control characters have no business in a form value.
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (kind !== 'long') text = text.replace(/[\r\n\t]+/g, ' ');
  if (looksLikeSsn(text)) {
    problems.secrets = true;
    return '';
  }
  const limit = LIMITS[kind];
  if (text.length > limit) {
    problems.add(`${capitalize(where(path))} was longer than ${limit} characters and was cut short.`);
    text = text.slice(0, limit);
  }
  return text;
}

function readYesNo(value: unknown, path: string[], problems: Problems): YesNo {
  if (value === undefined || value === null || value === '') return '';
  if (value === true) return 'yes';
  if (value === false) return 'no';
  if (typeof value === 'string') {
    const answer = value.trim().toLowerCase();
    if (answer === 'yes' || answer === 'y') return 'yes';
    if (answer === 'no' || answer === 'n') return 'no';
  }
  problems.add(`${capitalize(where(path))} should be yes or no, so it was left unanswered.`);
  return '';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readSpec(spec: Spec, value: unknown, path: string[], problems: Problems): Record<string, unknown> {
  const source = isObject(value) ? value : {};
  if (value !== undefined && value !== null && !isObject(value)) {
    problems.add(`${capitalize(where(path))} was not in the expected shape, so it was left empty.`);
  }
  noteUnknown(source, Object.keys(spec), path, problems);
  const out: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(spec)) {
    const next = [...path, key];
    if (typeof kind === 'object') out[key] = readSpec(kind, source[key], next, problems);
    else if (kind === 'yesno') out[key] = readYesNo(source[key], next, problems);
    else out[key] = readText(source[key], kind, next, problems);
  }
  return out;
}

function noteUnknown(source: Record<string, unknown>, known: string[], path: string[], problems: Problems) {
  for (const key of Object.keys(source)) {
    if (known.includes(key)) continue;
    if (SECRET_KEY.test(key)) problems.secrets = true;
    else problems.unknown.add(path.length ? `${where(path)}: ${key}` : key);
  }
}

function readList<T>(value: unknown, limit: number, path: string[], problems: Problems, read: (item: unknown, path: string[]) => T): T[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    problems.add(`${capitalize(where(path))} was not a list, so it was left empty.`);
    return [];
  }
  if (value.length > limit) problems.add(`Only the first ${limit} ${where(path)} entries were kept.`);
  return value.slice(0, limit).map((item, index) => read(item, [...path, String(index)]));
}

/** Ids keep the shape generateId gives them ("q_lq3x8k2a_ab12c"); anything else gets a fresh one. */
function readId(value: unknown, prefix: string) {
  return typeof value === 'string' && new RegExp(`^${prefix}_?[a-z0-9_]{1,48}$`).test(value) && !looksLikeSsn(value)
    ? value : generateId(prefix);
}

function readTime(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Checks a profile from storage or a backup file. Accepts a JSON string or an
 * already-parsed object. Never throws.
 */
export function parseProfile(input: unknown, now = Date.now()): ParseResult {
  const problems = new Problems();
  let value = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch {
      return { profile: null, problems: ['This is not a valid profile file (it could not be read as JSON).'] };
    }
  }
  if (!isObject(value)) return { profile: null, problems: ['This is not a profile: expected an object with the profile details.'] };

  const known = ['version', 'id', 'name', 'createdAt', 'updatedAt', 'personal', 'education', 'employment', 'references', 'defaults'];
  noteUnknown(value, known, [], problems);
  if (typeof value.version === 'number' && value.version > PROFILE_VERSION) {
    problems.add('This profile was saved by a newer version of PDFManager; details it does not know were left out.');
  }

  let name = typeof value.name === 'string' ? value.name.replace(/\s+/g, ' ').trim() : '';
  if (looksLikeSsn(name)) {
    problems.secrets = true;
    name = 'Imported profile';
  }
  if (!name) {
    if (value.name !== undefined) problems.add('The profile name was not text, so it was renamed.');
    name = 'Imported profile';
  }
  if (name.length > LIMITS.profileName) name = name.slice(0, LIMITS.profileName).trim();

  const personal = readSpec(PERSONAL, value.personal, ['personal'], problems) as unknown as PersonalInfo;

  const educationSource = isObject(value.education) ? value.education : {};
  if (value.education !== undefined && !isObject(value.education)) problems.add('Education was not in the expected shape, so it was left empty.');
  noteUnknown(educationSource, ['highSchool', 'colleges', 'certifications', 'otherTraining', 'skills'], ['education'], problems);
  const education: Education = {
    highSchool: readSpec(HIGH_SCHOOL, educationSource.highSchool, ['highSchool'], problems) as unknown as HighSchool,
    colleges: readList(educationSource.colleges, LIMITS.colleges, ['college'], problems,
      (item, path) => readSpec(COLLEGE, item, path, problems) as unknown as College),
    certifications: readList(educationSource.certifications, LIMITS.certifications, ['certification'], problems,
      (item, path) => readSpec(CERTIFICATION, item, path, problems) as unknown as Certification),
    otherTraining: readText(educationSource.otherTraining, 'long', ['otherTraining'], problems),
    skills: readText(educationSource.skills, 'long', ['skills'], problems),
  };

  const employment = readList(value.employment, LIMITS.employment, ['employer'], problems,
    (item, path) => readSpec(EMPLOYER, item, path, problems) as unknown as Employer);
  const references = readList(value.references, LIMITS.references, ['reference'], problems,
    (item, path) => readSpec(REFERENCE, item, path, problems) as unknown as Reference);

  const defaultsSource = isObject(value.defaults) ? value.defaults : {};
  if (value.defaults !== undefined && !isObject(value.defaults)) problems.add('Default answers were not in the expected shape, so they were reset.');
  noteUnknown(defaultsSource, ['answers', 'custom', 'naText', 'fillBlanksWithNA'], ['defaults'], problems);
  const answersSource = isObject(defaultsSource.answers) ? defaultsSource.answers : {};
  const answers: Record<string, YesNo> = {};
  for (const question of YES_NO_QUESTIONS) {
    answers[question.id] = readYesNo(answersSource[question.id], [question.label], problems);
  }
  for (const key of Object.keys(answersSource)) {
    if (!(key in answers)) problems.unknown.add(`default answers: ${key}`);
  }
  const custom = readList(defaultsSource.custom, LIMITS.customAnswers, ['your own question'], problems, (item, path) => {
    const source = isObject(item) ? item : {};
    noteUnknown(source, ['id', 'question', 'answer'], path, problems);
    return {
      id: readId(source.id, 'q'),
      question: readText(source.question, 'medium', [...path, 'words'], problems),
      answer: readYesNo(source.answer, path, problems),
    };
  }).filter(item => item.question.trim());
  let naText = readText(defaultsSource.naText, 'short', ['naText'], problems).trim();
  if (!naText) naText = 'N/A';
  if (naText.length > 20) {
    problems.add('The N/A text was longer than 20 characters and was cut short.');
    naText = naText.slice(0, 20);
  }
  const fillBlanksWithNA = defaultsSource.fillBlanksWithNA === true;
  if (defaultsSource.fillBlanksWithNA !== undefined && typeof defaultsSource.fillBlanksWithNA !== 'boolean') {
    problems.add('"Fill blanks with N/A" should be on or off, so it was turned off.');
  }

  if (problems.secrets) problems.add('Something that looked like a Social Security number or password was left out. Those are never saved.');
  if (problems.unknown.size) {
    const names = [...problems.unknown];
    problems.add(`Left out details this version does not use: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}.`);
  }

  const createdAt = readTime(value.createdAt, now);
  return {
    profile: {
      version: PROFILE_VERSION,
      id: readId(value.id, 'prof'),
      name,
      createdAt,
      updatedAt: readTime(value.updatedAt, createdAt),
      personal,
      education,
      employment,
      references,
      defaults: { answers, custom, naText, fillBlanksWithNA },
    },
    problems: problems.list,
  };
}

/** Runs a profile through the parser so what gets stored is always clean. */
export function cleanProfile(profile: Profile): Profile {
  return parseProfile(JSON.parse(JSON.stringify(profile))).profile ?? profile;
}
