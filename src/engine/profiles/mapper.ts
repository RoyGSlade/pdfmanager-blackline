// Auto-fill mapper: decides which profile detail belongs in which form box.
// Pure: it sees only plain field descriptions (name, tooltip, the label
// printed next to the box, position) and a profile, and returns proposals the
// person reviews before anything is written.
import type { Address, Profile, YesNo } from './schema';
import { YES_NO_QUESTIONS, turnedQuestion } from './schema';
import {
  bestAttr, headingSection, isBlocked, isForbidden, keywordSection, readAttrs,
  type Attr, type Section,
} from './rules';
import {
  baseName, blockNumber, continuationLine, flowIntoLines, hasPhrase, isGenericName, normalize, phraseLength,
  textWidth, usefulTooltip, yesNoWord,
} from './text';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MapperWidget {
  pageIndex: number;
  /** PDF points, bottom-left origin. */
  rect: Rect;
  /** Radio buttons: the option this button picks. */
  option?: string;
  /** Radio buttons: the word printed next to this button ("Yes"). */
  label?: string;
}

export interface MapperField {
  name: string;
  type: 'text' | 'checkbox' | 'radio' | 'dropdown' | 'option' | 'signature' | 'button';
  value: string | boolean;
  options?: string[];
  tooltip?: string;
  /** Printed words that name the box: left of a line, right of a tick box. */
  label?: string;
  /** Printed caption under the line, e.g. "(Last) (First) (Middle)". */
  caption?: string;
  /** Tick boxes and radios: the printed question to the left. */
  question?: string;
  /** The printed section heading above the box, e.g. "EMPLOYMENT HISTORY". */
  section?: string;
  pageIndex: number;
  rect?: Rect;
  widgets?: MapperWidget[];
  readOnly?: boolean;
  maxLength?: number;
  multiline?: boolean;
}

export type Confidence = 'high' | 'medium' | 'low';

export interface Proposal {
  fieldName: string;
  value: string | boolean;
  /** Where the value came from, e.g. "employment[1].supervisor". */
  path: string;
  confidence: Confidence;
  /** One short line on why this box got this value. */
  reason: string;
}

export interface ProposeOptions {
  /** Also propose for boxes that already have a value. */
  overwrite?: boolean;
  /** Today's date as it should be written (e.g. "12/16/2026"); date-of-application boxes get it. */
  today?: string;
}

type SourceKind = 'name' | 'label' | 'caption' | 'question' | 'tooltip';
interface Source { kind: SourceKind; raw: string; text: string; weight: number }

const SOURCE_WEIGHT: Record<SourceKind, number> = { name: 1, label: 0.95, caption: 0.85, question: 0.85, tooltip: 0.75 };
const REPEATED: Section[] = ['employment', 'references', 'certifications'];

interface Info {
  field: MapperField;
  order: number;
  page: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
  sources: Source[];
  /** Name, label, caption and question (no tooltip), normalized and joined. */
  printed: string;
  forbidden: boolean;
  blocked: boolean;
  match: { attrs: Attr[]; score: number; source: Source; matched: string } | null;
  section: Section;
  sectionHow: 'keyword' | 'heading' | 'nearby' | 'default';
  explicit: number | null;
  block: number;
  blockHow: 'number' | 'position' | 'single';
  /** Index of the box this one continues ("Skills (line 2)" continues "Skills"). */
  continues: number | null;
  lines: number[];
  phoneKind: 'home' | 'mobile' | 'work' | 'alternate' | null;
  mailing: boolean;
  highSchool: boolean;
  college: boolean;
}

interface Resolved {
  value: string;
  path: string;
  /** Multiplies the confidence score when the value is a fallback. */
  factor?: number;
  note?: string;
}

const isEmpty = (value: string | boolean | undefined) =>
  value === undefined || value === false || (typeof value === 'string' && !value.trim());

function rectOf(field: MapperField): Rect | undefined {
  return field.rect ?? field.widgets?.[0]?.rect;
}

function describe(field: MapperField, order: number): Info {
  const rect = rectOf(field) ?? { x: 0, y: 0, width: 0, height: 0 };
  const sources: Source[] = [];
  const nameText = normalize(field.name);
  if (!isGenericName(nameText)) sources.push({ kind: 'name', raw: field.name, text: nameText, weight: SOURCE_WEIGHT.name });
  const add = (kind: SourceKind, raw: string | undefined) => {
    const text = normalize(raw, false);
    if (raw && text && !sources.some(source => source.text === text)) sources.push({ kind, raw: raw.trim(), text, weight: SOURCE_WEIGHT[kind] });
  };
  add('label', field.label);
  add('caption', field.caption);
  add('question', field.question);
  add('tooltip', usefulTooltip(field.tooltip, field.name));
  const printed = sources.filter(source => source.kind !== 'tooltip').map(source => source.text).join(' | ');
  const everything = sources.map(source => source.text).join(' | ');
  const hasPrinted = sources.some(source => source.kind !== 'tooltip');
  return {
    field,
    order,
    page: field.pageIndex,
    top: rect.y + rect.height,
    bottom: rect.y,
    left: rect.x,
    right: rect.x + rect.width,
    sources,
    printed,
    forbidden: field.type === 'signature' || field.type === 'button' || isForbidden(everything),
    // Tooltips are often stale or shifted; they only block when nothing else speaks.
    blocked: isBlocked(hasPrinted ? printed : everything),
    match: null,
    section: 'personal',
    sectionHow: 'default',
    explicit: null,
    block: 0,
    blockHow: 'single',
    continues: null,
    lines: [],
    phoneKind: null,
    mailing: false,
    highSchool: false,
    college: false,
  };
}

/** Page order, then top to bottom, then left to right (boxes on one row read left first). */
function readingOrder(a: Info, b: Info) {
  if (a.page !== b.page) return a.page - b.page;
  const tolerance = Math.max(4, Math.min(a.top - a.bottom, b.top - b.bottom) * 0.6);
  if (Math.abs(a.top - b.top) <= tolerance) return a.left - b.left;
  return b.top - a.top;
}

function sameRow(a: Info, b: Info) {
  return a.page === b.page && Math.abs(a.top - b.top) <= Math.max(6, Math.min(a.top - a.bottom, b.top - b.bottom) * 0.8);
}

/** Yes/no questions that a profile detail answers, read from the printed question of a radio or tick box. */
const DETAIL_QUESTIONS: { attr: Attr; pattern: RegExp }[] = [
  { attr: 'ged', pattern: /\bged\b/ },
  { attr: 'mayContact', pattern: /\bmay (we )?contact\b|\b(can|ok to|okay to) (we )?contact\b/ },
  { attr: 'graduated', pattern: /\bdid you graduate\b|\bgraduated?\b(?! (year|date))/ },
];

function classify(info: Info) {
  let best: Info['match'] = null;
  // A question is prose ("...before starting work?"); it answers yes/no but names no detail.
  for (const source of info.sources.filter(item => item.kind !== 'question')) {
    const found = readAttrs(source.raw, source.kind === 'name');
    if (!found) continue;
    const score = found.score * source.weight;
    if (!best || score > best.score * best.source.weight) best = { ...found, source };
  }
  // ...except "Did you graduate?" beside a radio named "Group7": that one a profile detail answers.
  const question = info.sources.find(source => source.kind === 'question');
  if (!best && question && (info.field.type === 'radio' || info.field.type === 'checkbox')) {
    const detail = DETAIL_QUESTIONS.find(item => item.pattern.test(question.text));
    if (detail) best = { attrs: [detail.attr], score: 0.85, matched: question.text, source: question };
  }
  info.match = best;
}

function modifiers(info: Info) {
  const short = info.sources.filter(source => source.kind !== 'question');
  const text = short.filter(source => source.kind !== 'tooltip').map(source => source.text).join(' ') ||
    short.map(source => source.text).join(' ');
  if (/\b(cell|mobile|cellular)\b/.test(text)) info.phoneKind = 'mobile';
  else if (/\b(home|residence|evening|house)\b/.test(text)) info.phoneKind = 'home';
  else if (/\b(work|business|office|day|daytime)\b/.test(text)) info.phoneKind = 'work';
  else if (/\b(alternate|alternative|other|secondary|second)\b/.test(text)) info.phoneKind = 'alternate';
  info.mailing = /\bmailing\b|\bmail to\b|\bpostal address\b/.test(text);
  info.highSchool = /\bhigh school\b|\bhs\b|\bsecondary\b|\bged\b/.test(text);
  info.college = /\b(college|university|vocational|trade|technical|graduate school|post ?secondary|undergraduate|other schools?)\b/.test(text);
}

// ---------------------------------------------------------------------------
// Sections and blocks.

/**
 * "Skills (line 2)" under "Skills" is the rest of the same answer. But a
 * "(line 2)" box with the same position and width as a school or employer
 * box above it is the next row of a table: the second school.
 */
function linkLines(infos: Info[]) {
  for (const info of infos) {
    const line = continuationLine(info.field.name);
    if (!line || line.line < 2) continue;
    const base = infos.find(other => other !== info && other.page === info.page &&
      other.field.name.trim().toLowerCase() === line.base.toLowerCase());
    if (!base) continue;
    const sameColumn = Math.abs(base.left - info.left) < 15 &&
      Math.abs((base.right - base.left) - (info.right - info.left)) < (base.right - base.left) * 0.2;
    const tableRow = sameColumn && base.match && REPEATED.concat('education').includes(base.section) &&
      !base.match.attrs.every(attr => attr === 'skills' || attr === 'otherTraining' || attr === 'duties');
    if (tableRow) {
      info.match = base.match;
      info.section = base.section;
      info.sectionHow = base.sectionHow;
      info.explicit = line.line;
      if (base.explicit === null) base.explicit = 1;
    } else {
      info.continues = base.order;
      base.lines.push(info.order);
    }
  }
}

function assignSections(infos: Info[]) {
  let previous: Info | null = null;
  for (const info of infos) {
    if (info.continues !== null) continue;
    const attrs = info.match?.attrs ?? [];
    const own = info.sources.filter(source => source.kind !== 'tooltip' && source.kind !== 'question');
    const words = (own.length ? own : info.sources.filter(source => source.kind !== 'question')).map(source => source.text).join(' | ');
    const keyword = keywordSection(words, attrs);
    const heading = headingSection(info.field.section);
    if (keyword) {
      info.section = keyword;
      info.sectionHow = 'keyword';
    } else if (previous && previous.page === info.page && REPEATED.concat('education').includes(previous.section) &&
      previous.sectionHow !== 'default' && previous.bottom - info.top < 40 &&
      (!heading || heading === headingSection(previous.field.section))) {
      // A plain "Address" or "Phone" right under an employer's boxes belongs to that employer,
      // even when the heading read for the page is a section that ended earlier.
      info.section = previous.section;
      info.sectionHow = 'nearby';
    } else if (heading && heading !== 'other' && heading !== 'personal') {
      info.section = heading;
      info.sectionHow = 'heading';
    } else if (heading) {
      info.section = heading;
      info.sectionHow = 'heading';
    }
    previous = info;
  }
  // "Address 2" means address line 2 only in the applicant's own details; elsewhere it is the second block's address.
  for (const info of infos) {
    if (info.match?.attrs.length === 1 && info.match.attrs[0] === 'line2' && info.section !== 'personal' &&
      info.section !== 'other' && !/\b(line|apt|apartment|unit|suite|ste)\b/.test(info.printed)) {
      info.match = { ...info.match, attrs: ['address'] };
    }
  }
}

function kindOf(info: Info) {
  return info.match ? info.match.attrs.join('+') : '';
}

/** Numbered names first ("Employer 2"); otherwise the order of repeated boxes on the page. */
function assignBlocks(infos: Info[]) {
  // "Employer 2", "Reference #3", "2nd job": the number is clearly the block.
  const strong = (info: Info) => {
    for (const source of info.sources) {
      const found = blockNumber(source.raw, false);
      if (found !== null) return found;
    }
    return null;
  };
  // "Supervisor_2", "Reason for leaving (2)", "Address 3": a trailing number on the name.
  const loose = (info: Info) => info.sources.some(source => source.kind === 'name') ? blockNumber(info.field.name, true) : null;

  for (const section of [...REPEATED, 'education'] as Section[]) {
    const members = infos.filter(info => info.section === section && info.continues === null && info.match);
    if (!members.length) continue;
    const looseMembers = new Set<Info>();
    for (const info of members) {
      if (info.explicit !== null) continue;
      info.explicit = strong(info);
      if (info.explicit === null) {
        info.explicit = loose(info);
        if (info.explicit !== null) looseMembers.add(info);
      }
    }
    // An unnumbered "Supervisor" beside "Supervisor_2" is the first one.
    const groups = new Map<string, Info[]>();
    for (const info of members) {
      const key = baseName(info.field.name);
      groups.set(key, [...(groups.get(key) ?? []), info]);
    }
    for (const group of groups.values()) {
      if (!group.some(info => info.explicit !== null && info.explicit >= 2)) continue;
      for (const info of group) {
        if (info.explicit === null) {
          info.explicit = 1;
          looseMembers.add(info);
        }
      }
    }
    // Boxes renamed after a label used elsewhere count up from 2 ("Address 2" is the first employer's).
    for (const group of groups.values()) {
      const numbered = group.filter(info => looseMembers.has(info));
      if (numbered.length !== group.length || !numbered.every(info => /[a-z)]\s+\d\s*$|[a-z]\d$/i.test(info.field.name.trim()))) continue;
      const lowest = Math.min(...numbered.map(info => info.explicit!));
      if (lowest >= 2) for (const info of numbered) info.explicit! -= lowest - 1;
    }
    // Trailing numbers only count when they follow the page order; renamed forms sometimes don't.
    const ordered = [...groups.values()].every(group => {
      const numbers = group.filter(info => looseMembers.has(info)).map(info => info.explicit!);
      return numbers.every((value, index) => index === 0 || value > numbers[index - 1]);
    });
    if (!ordered) for (const info of looseMembers) info.explicit = null;

    const zeroBased = members.some(info => info.explicit === 0);
    for (const info of members) {
      if (info.explicit !== null) {
        info.block = info.explicit - (zeroBased ? 0 : 1);
        info.blockHow = 'number';
      }
    }
    if (section === 'education') assignEducation(members);
    else walkBlocks(members);
  }
}

/**
 * Side-by-side columns: the same kinds of box repeated across one row, each
 * kind on one row only. A kind stacked down the page means blocks follow each
 * other downward, even if one row happens to hold two boxes of a kind.
 */
function columnPagesOf(members: Info[]) {
  const pages = new Set<number>();
  for (const page of new Set(members.map(info => info.page))) {
    const onPage = members.filter(info => info.page === page && info.blockHow !== 'number');
    let across = 0;
    let down = 0;
    for (const kind of new Set(onPage.map(kindOf))) {
      const boxes = onPage.filter(info => kindOf(info) === kind);
      const rows: Info[][] = [];
      for (const info of boxes) {
        const row = rows.find(list => sameRow(list[0], info));
        if (row) row.push(info);
        else rows.push([info]);
      }
      const widest = Math.max(...rows.map(row => row.length));
      if (widest >= 2 && rows.length <= widest) across += 1;
      else if (rows.length >= 2) down += 1;
    }
    if (across > down) pages.add(page);
  }
  return pages;
}

function walkBlocks(members: Info[]) {
  const columnPages = columnPagesOf(members);

  let current = -1;
  let highest = -1;
  let seen = new Map<string, Info>();
  const seenBy = new Map<number, Map<string, Info>>();
  for (const info of members) {
    const kind = kindOf(info);
    if (info.blockHow === 'number') {
      if (info.block !== current) {
        current = info.block;
        seen = seenBy.get(current) ?? new Map();
      }
    } else if (columnPages.has(info.page)) {
      continue;
    } else {
      if (current < 0) current = 0;
      else if (seen.has(kind) && !sameRow(seen.get(kind)!, info)) {
        // A kind seen again further down starts the next block; two on one row are one block's.
        current = Math.max(highest, current) + 1;
        seen = seenBy.get(current) ?? new Map();
      }
      info.block = current;
      info.blockHow = 'position';
    }
    if (!seen.has(kind)) seen.set(kind, info);
    seenBy.set(current, seen);
    highest = Math.max(highest, current);
  }

  for (const page of columnPages) {
    const onPage = members.filter(info => info.page === page && info.blockHow !== 'number');
    const kindCounts = new Map<string, Info[]>();
    for (const info of onPage) kindCounts.set(kindOf(info), [...(kindCounts.get(kindOf(info)) ?? []), info]);
    const anchorRow = [...kindCounts.values()]
      .map(list => list.filter(info => list.some(other => other !== info && sameRow(other, info))))
      .sort((a, b) => b.length - a.length)[0] ?? [];
    const centers = anchorRow.map(info => (info.left + info.right) / 2).sort((a, b) => a - b);
    const offset = Math.max(-1, ...members.filter(info => info.page < page).map(info => info.block)) + 1;
    for (const info of onPage) {
      const center = (info.left + info.right) / 2;
      let column = 0;
      centers.forEach((value, index) => {
        if (Math.abs(value - center) < Math.abs(centers[column] - center)) column = index;
      });
      info.block = offset + column;
      info.blockHow = 'position';
    }
  }
}

/**
 * Education: high-school boxes say so or sit with the high-school name;
 * other schools are numbered or follow each other down the page.
 */
function assignEducation(members: Info[]) {
  const isAnchor = (info: Info) => info.match!.attrs.some(attr => attr === 'school' || attr === 'name' || attr === 'fullName');
  const hasHighSchoolBox = members.some(info => isAnchor(info) && info.highSchool);
  let nextCollege = Math.max(-1, ...members.filter(info => info.blockHow === 'number' && !info.highSchool).map(info => info.block)) + 1;
  let firstSchool = true;
  for (const info of members) {
    if (info.match!.attrs.every(attr => attr === 'skills' || attr === 'otherTraining')) {
      // The applicant's own training and skills, not one school's.
      info.blockHow = 'single';
      info.block = 0;
    } else if (info.highSchool || info.match!.attrs.includes('ged')) {
      info.block = -1;
      info.blockHow = 'single';
    } else if (info.blockHow === 'number') {
      // Already numbered: a college or other school.
    } else if (isAnchor(info)) {
      if (!hasHighSchoolBox && firstSchool && !info.college) {
        info.block = -1;
        info.highSchool = true;
      } else {
        info.block = nextCollege;
        nextCollege += 1;
      }
      info.blockHow = 'position';
    }
    if (isAnchor(info)) firstSchool = false;
  }
  const anchors = members.filter(isAnchor);
  for (const info of members) {
    if (isAnchor(info) || info.highSchool || info.blockHow !== 'position' && info.blockHow !== 'single' || info.match!.attrs.includes('ged')) continue;
    if (info.match!.attrs.every(attr => attr === 'skills' || attr === 'otherTraining')) continue;
    // The school this box sits beside or under.
    const owner = anchors
      .filter(anchor => anchor.page === info.page && anchor.top >= info.top - 8 && anchor.top - info.top < 60)
      .sort((a, b) => (a.top - info.top) - (b.top - info.top) || Math.abs(a.left - info.left) - Math.abs(b.left - info.left))[0];
    if (owner) {
      info.block = owner.block;
      info.highSchool = owner.highSchool;
    } else {
      info.block = 0;
    }
    info.blockHow = 'position';
  }
}

// ---------------------------------------------------------------------------
// Values.

const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

function place(city: string, state: string, zip: string) {
  const left = [city.trim(), state.trim()].filter(Boolean).join(', ');
  return [left, zip.trim()].filter(Boolean).join(' ');
}

function oneLine(address: Address) {
  return [address.street, address.line2, place(address.city, address.state, address.zip)]
    .map(part => part.trim()).filter(Boolean).join(', ');
}

function nameParts(profile: Profile) {
  const { firstName, middleName, lastName, fullName } = profile.personal;
  if (firstName.trim() || lastName.trim()) return { first: firstName.trim(), middle: middleName.trim(), last: lastName.trim(), derived: false };
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return { first: words[0] ?? '', middle: '', last: '', derived: true };
  return { first: words[0], middle: words.slice(1, -1).join(' '), last: words[words.length - 1], derived: true };
}

function initial(name: string) {
  return name ? `${name.charAt(0).toUpperCase()}.` : '';
}

function fullName(profile: Profile, order: ReturnType<typeof readOrder>): Resolved | null {
  const parts = nameParts(profile);
  if (!order) {
    const value = profile.personal.fullName.trim() || [parts.first, parts.middle, parts.last].filter(Boolean).join(' ');
    return value ? { value, path: profile.personal.fullName.trim() ? 'personal.fullName' : 'personal.firstName+lastName' } : null;
  }
  if (!parts.first || !parts.last) return null;
  const words = order.map(part => part === 'first' ? parts.first : part === 'last' ? parts.last
    : part === 'middle' ? parts.middle : initial(parts.middle)).filter(Boolean);
  const value = order[0] === 'last' ? `${words[0]}, ${words.slice(1).join(' ')}`.trim() : words.join(' ');
  return { value, path: 'personal.lastName+firstName+middleName', factor: parts.derived ? 0.9 : 1, note: order[0] === 'last' ? 'last name first' : undefined };
}

function readOrder(info: Info) {
  for (const source of info.sources) {
    const order = source.text.match(/\b(first|given|last|surname|family|middle|mi|m i|initial)\b/g);
    if (!order) continue;
    const parts: ('first' | 'middle' | 'initial' | 'last')[] = [];
    for (const word of order) {
      const part = word === 'first' || word === 'given' ? 'first' : word === 'last' || word === 'surname' || word === 'family' ? 'last'
        : word === 'middle' ? 'middle' : 'initial';
      if (part === 'initial' && parts.includes('middle')) parts[parts.indexOf('middle')] = 'initial';
      else if (!parts.includes(part) && !(part === 'middle' && parts.includes('initial'))) parts.push(part);
    }
    if (parts.includes('first') && parts.includes('last')) return parts;
  }
  return null;
}

interface Context {
  profile: Profile;
  infos: Info[];
  /** Groups that have their own city/ZIP box, so an address box takes the street only. */
  placeBoxes: Set<string>;
  line2Boxes: Set<string>;
  phoneBoxes: Set<string>;
}

function groupKey(info: Info) {
  if (info.section === 'personal' || info.section === 'other') return info.mailing ? 'mailing' : 'home';
  if (info.section === 'education') return info.highSchool ? 'edu:hs' : `edu:${info.block}`;
  return `${info.section}:${info.block}`;
}

function phoneValue(profile: Profile, info: Info, ctx: Context): Resolved | null {
  const phones = profile.personal.phones;
  const order: ('mobile' | 'home' | 'work')[] = ['mobile', 'home', 'work'];
  const pick = (kind: 'mobile' | 'home' | 'work', factor = 1, note?: string): Resolved | null =>
    phones[kind].trim() ? { value: phones[kind].trim(), path: `personal.phones.${kind}`, factor, note } : null;
  if (info.phoneKind === 'home' || info.phoneKind === 'mobile') {
    const own = pick(info.phoneKind);
    if (own) return own;
    // Most people only have a cell phone; a form with only a "home" box still needs a number.
    const other = info.phoneKind === 'home' ? 'mobile' : 'home';
    return ctx.phoneBoxes.has(other) ? null : pick(other, 0.85, `no ${info.phoneKind} number saved`);
  }
  if (info.phoneKind === 'work') return pick('work');
  const filled = order.filter(kind => phones[kind].trim());
  if (info.phoneKind === 'alternate') return filled[1] ? pick(filled[1]) : null;
  return filled[0] ? pick(filled[0], 0.95) : null;
}

function personalValue(attr: Attr, info: Info, ctx: Context, streetOnly = false): Resolved | null {
  const { profile } = ctx;
  const p = profile.personal;
  const address = info.mailing ? p.mailingAddress : p.address;
  const base = info.mailing ? 'personal.mailingAddress' : 'personal.address';
  const key = groupKey(info);
  const parts = nameParts(profile);
  const derived = parts.derived ? 0.9 : 1;
  switch (attr) {
    case 'firstName': return parts.first ? { value: parts.first, path: 'personal.firstName', factor: derived } : null;
    case 'lastName': return parts.last ? { value: parts.last, path: 'personal.lastName', factor: derived } : null;
    case 'middleName': return parts.middle ? { value: parts.middle, path: 'personal.middleName', factor: derived } : null;
    case 'middleInitial': return parts.middle ? { value: initial(parts.middle).replace('.', ''), path: 'personal.middleName' } : null;
    case 'fullName': return fullName(profile, readOrder(info));
    case 'name': {
      const resolved = fullName(profile, readOrder(info));
      return resolved && { ...resolved, factor: (resolved.factor ?? 1) * 0.85 };
    }
    case 'otherNames': return { value: p.otherNames, path: 'personal.otherNames' };
    case 'street': {
      const line2 = ctx.line2Boxes.has(key) ? '' : address.line2;
      return { value: [address.street, line2].map(part => part.trim()).filter(Boolean).join(', '), path: `${base}.street` };
    }
    case 'line2': return { value: address.line2, path: `${base}.line2` };
    case 'city': return { value: address.city, path: `${base}.city` };
    case 'state': return { value: address.state, path: `${base}.state` };
    case 'zip': return { value: address.zip, path: `${base}.zip` };
    case 'country': return { value: address.country, path: `${base}.country` };
    case 'address':
      return streetOnly || ctx.placeBoxes.has(key)
        ? personalValue('street', info, ctx)
        : { value: oneLine(address), path: base, note: 'street, city, state and ZIP in one box' };
    case 'phone': return phoneValue(profile, info, ctx);
    case 'email': return { value: p.email, path: 'personal.email' };
    case 'dob': return { value: p.dateOfBirth, path: 'personal.dateOfBirth' };
    case 'skills': return { value: profile.education.skills, path: 'education.skills' };
    case 'otherTraining': return { value: profile.education.otherTraining, path: 'education.otherTraining' };
    default: return null;
  }
}

function employmentValue(attr: Attr, info: Info, ctx: Context, streetOnly = false): Resolved | null {
  const job = ctx.profile.employment[info.block];
  if (!job) return null;
  const base = `employment[${info.block}]`;
  const field = (key: keyof typeof job): Resolved => ({ value: String(job[key] ?? ''), path: `${base}.${key}` });
  switch (attr) {
    case 'employerName': case 'name': case 'fullName': return field('employer');
    case 'address': case 'street':
      return streetOnly || ctx.placeBoxes.has(groupKey(info))
        ? field('address')
        : { value: [job.address.trim(), place(job.city, job.state, job.zip)].filter(Boolean).join(', '), path: `${base}.address` };
    case 'city': return field('city');
    case 'state': return field('state');
    case 'zip': return field('zip');
    case 'phone': return field('phone');
    case 'supervisor': return field('supervisor');
    case 'jobTitle': return field('jobTitle');
    case 'from': return field('from');
    case 'to': return field('to');
    case 'dates': return { value: [job.from.trim(), job.to.trim()].filter(Boolean).join(' to '), path: `${base}.from+to` };
    case 'startingPay': return field('startingPay');
    case 'endingPay': return field('endingPay');
    case 'pay': return job.endingPay.trim() ? field('endingPay') : field('startingPay');
    case 'duties': return field('duties');
    case 'reasonLeaving': return field('reasonForLeaving');
    case 'mayContact': return job.mayContact ? { value: job.mayContact === 'yes' ? 'Yes' : 'No', path: `${base}.mayContact` } : null;
    default: return null;
  }
}

function referenceValue(attr: Attr, info: Info, ctx: Context): Resolved | null {
  const reference = ctx.profile.references[info.block];
  if (!reference) return null;
  const base = `references[${info.block}]`;
  switch (attr) {
    case 'name': case 'fullName': return { value: reference.name, path: `${base}.name` };
    case 'phone': return { value: reference.phone, path: `${base}.phone` };
    case 'relationship': return { value: reference.relationship, path: `${base}.relationship` };
    case 'yearsKnown': return { value: reference.yearsKnown, path: `${base}.yearsKnown` };
    default: return null;
  }
}

function educationValue(attr: Attr, info: Info, ctx: Context, streetOnly = false): Resolved | null {
  const { education } = ctx.profile;
  if (attr === 'skills') return { value: education.skills, path: 'education.skills' };
  if (attr === 'otherTraining') return { value: education.otherTraining, path: 'education.otherTraining' };
  if (info.highSchool || attr === 'ged') {
    const school = education.highSchool;
    const base = 'education.highSchool';
    switch (attr) {
      case 'school': case 'name': return { value: school.name, path: `${base}.name` };
      case 'address': case 'street':
        return streetOnly || ctx.placeBoxes.has(groupKey(info))
          ? { value: school.address, path: `${base}.address` }
          : { value: [school.address.trim(), place(school.city, school.state, '')].filter(Boolean).join(', '), path: `${base}.address` };
      case 'city': return { value: school.city, path: `${base}.city` };
      case 'state': return { value: school.state, path: `${base}.state` };
      case 'gradYear': case 'to': case 'dates': return { value: school.year, path: `${base}.year` };
      case 'graduated': return school.graduated ? { value: school.graduated === 'yes' ? 'Yes' : 'No', path: `${base}.graduated` } : null;
      case 'ged': return school.ged ? { value: school.ged === 'yes' ? 'Yes' : 'No', path: `${base}.ged` } : null;
      case 'degree': return { value: school.graduated === 'yes' ? 'Diploma' : '', path: `${base}.graduated` };
      default: return null;
    }
  }
  const college = education.colleges[info.block];
  if (!college) return null;
  const base = `education.colleges[${info.block}]`;
  switch (attr) {
    case 'school': case 'name': return { value: college.name, path: `${base}.name` };
    case 'address': case 'street':
      return streetOnly || ctx.placeBoxes.has(groupKey(info))
        ? { value: college.address, path: `${base}.address` }
        : { value: [college.address.trim(), place(college.city, college.state, '')].filter(Boolean).join(', '), path: `${base}.address` };
    case 'city': return { value: college.city, path: `${base}.city` };
    case 'state': return { value: college.state, path: `${base}.state` };
    case 'degree': return { value: college.degree, path: `${base}.degree` };
    case 'major': return { value: college.major, path: `${base}.major` };
    case 'from': return { value: college.from, path: `${base}.from` };
    case 'to': case 'gradYear': return { value: college.to, path: `${base}.to` };
    case 'dates': return { value: [college.from.trim(), college.to.trim()].filter(Boolean).join(' to '), path: `${base}.from+to` };
    case 'graduated': return college.graduated ? { value: college.graduated === 'yes' ? 'Yes' : 'No', path: `${base}.graduated` } : null;
    default: return null;
  }
}

function certificationValue(attr: Attr, info: Info, ctx: Context): Resolved | null {
  const cert = ctx.profile.education.certifications[info.block];
  if (!cert) return null;
  const base = `education.certifications[${info.block}]`;
  switch (attr) {
    case 'certName': case 'name': return { value: cert.name, path: `${base}.name` };
    case 'certNumber': return { value: cert.number, path: `${base}.number` };
    case 'issuer': case 'state': return { value: cert.issuer, path: `${base}.issuer` };
    case 'expires': case 'to': return { value: cert.expires, path: `${base}.expires` };
    default: return null;
  }
}

function resolveAttr(attr: Attr, info: Info, ctx: Context, streetOnly = false): Resolved | null {
  if (attr === 'fullName' && info.section !== 'personal' && info.section !== 'other') attr = 'name';
  switch (info.section) {
    case 'personal': case 'other': return personalValue(attr, info, ctx, streetOnly);
    case 'employment': return employmentValue(attr, info, ctx, streetOnly);
    case 'references': return referenceValue(attr, info, ctx);
    case 'education': return educationValue(attr, info, ctx, streetOnly);
    case 'certifications': return certificationValue(attr, info, ctx);
    default: return null;
  }
}

/** One value for a box, joining the parts of a combined box ("City, State, Zip"). */
function resolve(info: Info, ctx: Context): Resolved | null {
  const attrs = info.match!.attrs;
  if (attrs.length === 1) {
    const one = resolveAttr(attrs[0], info, ctx);
    return one && one.value.trim() ? one : null;
  }
  const isPlace = (attr: Attr): attr is 'city' | 'state' | 'zip' => attr === 'city' || attr === 'state' || attr === 'zip';
  // A combined box that holds the city: its address part is just the street.
  const hasPlace = attrs.some(attr => attr === 'city' || attr === 'zip');
  const payRange = attrs.includes('startingPay') && attrs.includes('endingPay');
  const pieces: { value: string; path: string; factor: number }[] = [];
  let placeAt = -1;
  const placeParts: Partial<Record<'city' | 'state' | 'zip', Resolved>> = {};
  for (const attr of attrs) {
    if (hasPlace && isPlace(attr)) {
      const part = resolveAttr(attr, info, ctx);
      if (part) placeParts[attr] = part;
      if (placeAt < 0) placeAt = pieces.push({ value: '', path: '', factor: 1 }) - 1;
      continue;
    }
    const part = resolveAttr(attr, info, ctx, hasPlace);
    if (part && part.value.trim()) pieces.push({ value: part.value.trim(), path: part.path, factor: part.factor ?? 1 });
  }
  if (placeAt >= 0) {
    const value = place(placeParts.city?.value ?? '', placeParts.state?.value ?? '', placeParts.zip?.value ?? '');
    const paths = [placeParts.city, placeParts.state, placeParts.zip].filter((part): part is Resolved => !!part && !!part.value.trim()).map(part => part.path);
    pieces[placeAt] = { value, path: paths.join(' + '), factor: 1 };
  }
  const used = pieces.filter(piece => piece.value);
  if (!used.length) return null;
  return {
    value: used.map(piece => piece.value).join(payRange ? ' / ' : ', '),
    path: used.map(piece => piece.path).join(' + '),
    factor: Math.min(...used.map(piece => piece.factor)),
  };
}

// ---------------------------------------------------------------------------
// Yes / no answers.

interface QuestionMatch { answer: 'yes' | 'no'; path: string; label: string }

const CONSENT = /\b(certify|attest|acknowledge|agree|authorize|authorise|consent|understand|i have read)\b/;

/** A question one text names, and whether the profile can answer it there. */
interface QuestionHit {
  /** '' when the question is not answered, or this wording is a different question ("ever failed..."). */
  answer: YesNo;
  path: string;
  label: string;
}

/**
 * Every known question a text names, answered or not. A wording that turns a
 * willingness question around ("Have you ever failed a background check?",
 * "Do you need an interpreter?") or that the question rules out still names
 * it, but gets no answer: the box is left for the person.
 */
function questionHits(question: string, profile: Profile): QuestionHit[] {
  const hits: QuestionHit[] = [];
  const turned = turnedQuestion(question);
  for (const item of YES_NO_QUESTIONS) {
    if (!item.phrases.some(phrase => hasPhrase(question, phrase))) continue;
    const saved = profile.defaults.answers[item.id];
    let answer: YesNo = saved === 'yes' || saved === 'no' ? saved : '';
    if (item.unless?.some(phrase => hasPhrase(question, phrase))) answer = '';
    if (!item.negative && turned) answer = '';
    // "No" to "ever convicted of a crime" also means no DUI; "yes" says nothing about one.
    if (answer === 'yes' && item.onlyNo?.some(phrase => hasPhrase(question, phrase))) answer = '';
    hits.push({ answer, path: `defaults.answers.${item.id}`, label: item.label });
  }
  profile.defaults.custom.forEach((item, index) => {
    const phrases = item.question.split(/[,;]/).filter(phrase => normalize(phrase) && hasPhrase(question, phrase));
    if (!phrases.length) return;
    // The person's own words may say "ever" or "need"; other turning words make it another question.
    const own = phrases.map(phrase => normalize(phrase)).join(' ');
    const answer: YesNo = (item.answer === 'yes' || item.answer === 'no') && !turnedQuestion(question, own) ? item.answer : '';
    hits.push({ answer, path: `defaults.custom[${index}]`, label: item.question.trim() });
  });
  return hits;
}

/** The texts that may hold the question, best first: names, printed labels and questions, tooltips. */
function questionTexts(infos: Info[]) {
  const rank: Record<SourceKind, number> = { name: 0, label: 1, question: 2, caption: 3, tooltip: 4 };
  return infos
    .flatMap(info => info.sources
      // "No - explain below" beside a box says which answer the box is, not what is asked.
      .filter(source => source.kind !== 'label' || !leadingAnswer(source.text))
      .map(source => ({
        rank: rank[source.kind],
        text: source.kind === 'name' ? source.text.replace(/^(yes|no) |\b(yes|no|y|n)$/g, '').trim() : source.text,
      })))
    .filter(item => item.text && !yesNoWord(item.text))
    .sort((a, b) => a.rank - b.rank)
    .map(item => item.text);
}

/** The answer the profile gives for a yes/no box: from a detail (graduated, may we contact) or the default answers. */
function yesNoAnswer(infos: Info[], ctx: Context): { answer: 'yes' | 'no'; path: string; reason: string; score: number } | null {
  const main = infos[0];
  const attr = main.match?.attrs.find(item => item === 'mayContact' || item === 'graduated' || item === 'ged');
  if (attr && !main.blocked) {
    const resolved = resolveAttr(attr, main, ctx);
    if (resolved && resolved.value) {
      const answer: YesNo = resolved.value === 'Yes' ? 'yes' : 'no';
      return { answer, path: resolved.path, reason: `${describeSource(main)}${describeBlock(main)}`, score: scoreOf(main) };
    }
    return null;
  }
  // The first text that names a known question decides, answered or not: a box
  // named "Available evenings" left on "Not set" is never filled from the
  // "Available days" answer its neighbouring words mention.
  for (const text of questionTexts(infos)) {
    const all = questionHits(text, ctx.profile);
    if (!all.length) continue;
    // The person's own questions win over the built-in ones.
    const own = all.filter(hit => hit.path.startsWith('defaults.custom'));
    const hits = own.length ? own : all;
    const first = hits[0];
    // Two questions in one text must agree, and every one must be answered.
    if (hits.some(hit => !hit.answer || hit.answer !== first.answer)) return null;
    const found: QuestionMatch = { answer: first.answer as 'yes' | 'no', path: first.path, label: first.label };
    return { answer: found.answer, path: found.path, reason: `Your answer to "${found.label}"`, score: 0.8 };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Reasons and scores.

function describeSource(info: Info) {
  const match = info.match;
  if (!match) return '';
  const quote = (text: string) => `"${text.length > 40 ? `${text.slice(0, 37)}...` : text}"`;
  switch (match.source.kind) {
    case 'name': return `Box name ${quote(match.source.raw)}`;
    case 'label': return `Printed label ${quote(match.source.raw)}`;
    case 'caption': return `Caption ${quote(match.source.raw)}`;
    case 'question': return `Question ${quote(match.source.raw)}`;
    default: return `Tooltip ${quote(match.source.raw)}`;
  }
}

function describeBlock(info: Info) {
  if (info.blockHow === 'single') return '';
  const noun = info.section === 'employment' ? 'employer' : info.section === 'references' ? 'reference'
    : info.section === 'certifications' ? 'license' : info.highSchool ? '' : 'school';
  if (!noun) return '';
  return ` · ${noun} ${info.block + 1} ${info.blockHow === 'number' ? '(numbered)' : '(by position)'}`;
}

function scoreOf(info: Info) {
  if (!info.match) return 0;
  // The applicant's own skills and training mean the same wherever the box sits.
  if (info.match.attrs.every(attr => attr === 'skills' || attr === 'otherTraining')) return info.match.score * info.match.source.weight;
  const section = info.sectionHow === 'keyword' ? 1 : info.sectionHow === 'heading' ? 0.97 : info.sectionHow === 'nearby' ? 0.9 : 0.95;
  const block = info.blockHow === 'position' ? 0.9 : 1;
  const other = info.section === 'other' ? 0.9 : 1;
  // "Employer", "School" and "Name" are weak words on their own, but plain enough inside their own section.
  const [attr] = info.match.attrs;
  const natural = info.match.attrs.length === 1 && (
    (attr === 'employerName' && info.section === 'employment') ||
    (attr === 'school' && info.section === 'education') ||
    (attr === 'name' && info.section !== 'personal' && info.section !== 'other'));
  const score = natural ? Math.max(info.match.score, 0.9) : info.match.score;
  return score * info.match.source.weight * section * block * other;
}

function confidence(score: number): Confidence {
  return score >= 0.85 ? 'high' : score >= 0.66 ? 'medium' : 'low';
}

// ---------------------------------------------------------------------------
// Writing values into boxes.

function fitText(value: string, field: MapperField): string | null {
  const text = value.trim();
  if (!text) return null;
  if (field.maxLength && field.maxLength > 0 && text.length > field.maxLength) {
    // Comb boxes for phone numbers and ZIP codes often want digits only.
    const digits = text.replace(/\D/g, '');
    return digits && digits.length <= field.maxLength && /^[\d\s().+-]+$/.test(text) ? digits : null;
  }
  return text;
}

function pickOption(value: string, options: string[] | undefined): string | null {
  if (!options?.length) return null;
  const wanted = value.trim().toLowerCase();
  const exact = options.find(option => option.trim().toLowerCase() === wanted);
  if (exact) return exact;
  const state = Object.entries(STATES).find(([code, name]) => code.toLowerCase() === wanted || name.toLowerCase() === wanted);
  if (state) {
    const option = options.find(item => [state[0].toLowerCase(), state[1].toLowerCase()].includes(item.trim().toLowerCase()));
    if (option) return option;
  }
  const answer = yesNoWord(value);
  if (answer) return options.find(option => yesNoWord(option) === answer) ?? null;
  return null;
}

/** Which option of a radio group means yes and which means no (by option name, or the word printed beside it). */
function yesNoOptions(field: MapperField): { yes?: string; no?: string } {
  const out: { yes?: string; no?: string } = {};
  for (const option of field.options ?? []) {
    const word = yesNoWord(option);
    if (word && !out[word]) out[word] = option;
  }
  for (const widget of field.widgets ?? []) {
    if (!widget.option) continue;
    const word = yesNoWord(widget.label);
    if (word && !out[word]) out[word] = widget.option;
  }
  return out;
}

/** "No - explain below", "Yes, I agree": the answer word a label starts with. */
function leadingAnswer(normalized: string): 'yes' | 'no' | null {
  const first = normalized.split(' ')[0];
  return first === 'yes' || first === 'no' ? first : null;
}

/**
 * Which answer a tick box stands for. `sure` is a plain "Yes" / "No" beside
 * the box or at the end of its name; `any` also counts labels that start with
 * the word ("No - explain below") and names that start with it. A box whose
 * words say both is neither.
 */
function polarity(info: Info): { sure: 'yes' | 'no' | null; any: Set<'yes' | 'no'> } {
  const label = normalize(info.field.label, false);
  const name = normalize(info.field.name).split(' ').filter(Boolean);
  const any = new Set<'yes' | 'no'>();
  let sure = yesNoWord(info.field.label);
  if (!sure && name.length >= 2 && (name[name.length - 1] === 'yes' || name[name.length - 1] === 'no')) sure = name[name.length - 1] as 'yes' | 'no';
  if (sure) any.add(sure);
  const leading = label ? leadingAnswer(label) : null;
  if (leading) any.add(leading);
  if (name.length >= 2 && (name[0] === 'yes' || name[0] === 'no')) any.add(name[0]);
  if (any.size > 1) return { sure: null, any };
  return { sure, any };
}

/** The one answer a box stands for, or null when it says none or both. */
function boxWord(info: Info): 'yes' | 'no' | null {
  const { any } = polarity(info);
  return any.size === 1 ? [...any][0] : null;
}

/**
 * Yes/no tick-box pairs: "[ ] Yes [ ] No" on one row, or stacked in one
 * column about a line apart. No other tick box may sit between the two.
 */
function checkboxPairs(infos: Info[]) {
  const all = infos.filter(info => info.field.type === 'checkbox');
  const boxes = all.map(info => ({ info, word: boxWord(info) }));
  const middle = (info: Info) => (info.top + info.bottom) / 2;
  const height = (info: Info) => Math.max(info.top - info.bottom, 8);
  const between = (a: Info, b: Info, row: boolean) => all.some(other => other !== a && other !== b && other.page === a.page && (row
    ? sameRow(other, a) && other.left > Math.min(a.left, b.left) && other.left < Math.max(a.left, b.left)
    : Math.abs(other.left - a.left) < Math.max(12, a.right - a.left) && middle(other) < Math.max(middle(a), middle(b)) &&
      middle(other) > Math.min(middle(a), middle(b))));
  const onRow = (a: Info, b: Info) => Math.abs(middle(a) - middle(b)) < Math.max(height(a), height(b)) * 0.9;
  const inColumn = (a: Info, b: Info) => Math.abs(a.left - b.left) < Math.max(12, (a.right - a.left) * 1.5) &&
    Math.abs(middle(a) - middle(b)) <= Math.max(30, Math.max(height(a), height(b)) * 2.6);
  const pairs: { yes: Info; no: Info }[] = [];
  const taken = new Set<Info>();
  for (const pass of ['row', 'column'] as const) {
    for (const yes of boxes.filter(box => box.word === 'yes' && !taken.has(box.info))) {
      const partner = boxes
        .filter(box => box.word === 'no' && !taken.has(box.info) && box.info.page === yes.info.page && (pass === 'row'
          ? onRow(box.info, yes.info) && (Math.abs(box.info.left - yes.info.left) < 240 || !between(yes.info, box.info, true))
          : !onRow(box.info, yes.info) && inColumn(box.info, yes.info) && !between(yes.info, box.info, false)))
        .sort((a, b) => (pass === 'row'
          ? Math.abs(a.info.left - yes.info.left) - Math.abs(b.info.left - yes.info.left)
          : Math.abs(middle(a.info) - middle(yes.info)) - Math.abs(middle(b.info) - middle(yes.info))))[0];
      if (!partner) continue;
      taken.add(yes.info);
      taken.add(partner.info);
      pairs.push({ yes: yes.info, no: partner.info });
    }
  }
  return pairs;
}

// ---------------------------------------------------------------------------

/**
 * Proposes values for the form's boxes from a profile. Only empty boxes get
 * proposals unless `overwrite` is set. Never proposes for signature, SSN,
 * password or read-only boxes.
 */
export function proposeFill(fields: MapperField[], profile: Profile, options: ProposeOptions = {}): Proposal[] {
  const infos = fields.map(describe).sort(readingOrder);
  infos.forEach((info, index) => { info.order = index; });

  for (const info of infos) {
    classify(info);
    modifiers(info);
  }
  assignSections(infos);
  linkLines(infos);
  assignBlocks(infos);

  const ctx: Context = { profile, infos, placeBoxes: new Set(), line2Boxes: new Set(), phoneBoxes: new Set() };
  for (const info of infos) {
    // Boxes never filled from the profile ("Location of conviction: city, county, state") don't shape the others.
    if (info.blocked || info.forbidden || info.continues !== null) continue;
    const attrs = info.match?.attrs ?? [];
    if (attrs.includes('city') || attrs.includes('zip')) ctx.placeBoxes.add(groupKey(info));
    if (attrs.length === 1 && attrs[0] === 'line2') ctx.line2Boxes.add(groupKey(info));
    if (attrs.includes('phone') && (info.section === 'personal' || info.section === 'other') && info.phoneKind) ctx.phoneBoxes.add(info.phoneKind);
  }

  const proposals: Proposal[] = [];
  const add = (info: Info, value: string | boolean, path: string, score: number, reason: string) => {
    proposals.push({ fieldName: info.field.name, value, path, confidence: confidence(score), reason });
  };
  const usable = (info: Info) => !info.forbidden && !info.field.readOnly && (options.overwrite || isEmpty(info.field.value));

  // Tick-box pairs answer one question together.
  const pairs = checkboxPairs(infos);
  const paired = new Set(pairs.flatMap(pair => [pair.yes, pair.no]));
  for (const pair of pairs) {
    if (pair.yes.forbidden || pair.no.forbidden || pair.yes.field.readOnly || pair.no.field.readOnly) continue;
    if (!options.overwrite && (pair.yes.field.value === true || pair.no.field.value === true)) continue;
    const [first, second] = readingOrder(pair.yes, pair.no) <= 0 ? [pair.yes, pair.no] : [pair.no, pair.yes];
    const answer = yesNoAnswer([first, second], ctx);
    if (!answer) continue;
    const tick = answer.answer === 'yes' ? pair.yes : pair.no;
    const clear = tick === pair.yes ? pair.no : pair.yes;
    add(tick, true, answer.path, answer.score, `${answer.reason} (${answer.answer})`);
    if (clear.field.value === true) add(clear, false, answer.path, answer.score, `${answer.reason} (${answer.answer})`);
  }

  for (const info of infos) {
    const { field } = info;
    if (info.continues !== null || paired.has(info) || !usable(info)) continue;

    if (field.type === 'radio') {
      const choices = yesNoOptions(field);
      if (!choices.yes || !choices.no) continue;
      const answer = yesNoAnswer([info], ctx);
      if (!answer) continue;
      add(info, answer.answer === 'yes' ? choices.yes : choices.no, answer.path, answer.score, `${answer.reason} (${answer.answer})`);
      continue;
    }

    if (field.type === 'checkbox') {
      if (CONSENT.test(info.printed)) continue;
      const answer = yesNoAnswer([info], ctx);
      if (!answer) continue;
      // A lone box is ticked only when it stands for the answer given: never a
      // "No" box (or "No - explain below") for a yes, never a "Yes" box for a no.
      const { sure, any } = polarity(info);
      if (answer.answer === 'yes' && !any.has('no')) add(info, true, answer.path, answer.score, answer.reason);
      else if (answer.answer === 'no' && sure === 'no' && !any.has('yes')) add(info, true, answer.path, answer.score, `${answer.reason} (no)`);
      continue;
    }

    if (field.type === 'text' && info.match === null) {
      if (info.blocked) continue;
      // A small box after a yes/no question: "Are you 18 or older? (Y/N) ____".
      const small = (field.maxLength ?? 99) <= 3 || info.right - info.left < 50 || /\b(y n|yes no|yes or no)\b/.test(info.printed);
      if (small) {
        const answer = yesNoAnswer([info], ctx);
        if (answer) add(info, answer.answer === 'yes' ? 'Yes' : 'No', answer.path, answer.score, `${answer.reason} (${answer.answer})`);
      }
      continue;
    }

    if (!info.match || info.blocked) continue;
    if (info.section === 'blocked') continue;

    // Today's date for "Date" / "Date of application", but not next to a signature.
    if (info.match.attrs.length === 1 && info.match.attrs[0] === 'date') {
      const explicitDate = /\b(application|applied|today|todays|current)\b/.test(info.printed);
      if (!options.today || field.type !== 'text' || nearSignature(info, infos) || (info.page > 0 && !explicitDate)) continue;
      add(info, options.today, 'today', 0.7, `${describeSource(info)} · today's date`);
      continue;
    }

    const resolved = resolve(info, ctx);
    if (!resolved) continue;
    const score = scoreOf(info) * (resolved.factor ?? 1);
    const reason = `${describeSource(info)}${describeBlock(info)}${resolved.note ? ` · ${resolved.note}` : ''}`;

    if (field.type === 'dropdown' || field.type === 'option') {
      const option = pickOption(resolved.value, field.options);
      if (option) add(info, option, resolved.path, score, reason);
      continue;
    }
    if (field.type !== 'text') continue;

    // Continuation lines take what does not fit on the first line.
    const lines = info.lines.map(index => infos[index]).filter(line => !line.forbidden && !line.field.readOnly &&
      (options.overwrite || isEmpty(line.field.value)));
    const text = fitText(resolved.value, field);
    if (!text) continue;
    if (lines.length && !field.multiline) {
      const size = (target: Info) => Math.max(6, Math.min(10, (target.top - target.bottom) * 0.75));
      if (textWidth(text, size(info)) > info.right - info.left - 4) {
        const targets = [info, ...lines];
        const pieces = flowIntoLines(text, targets.map(target => target.right - target.left - 4), size(info));
        pieces.forEach((piece, index) => {
          const fitted = fitText(piece, targets[index].field);
          if (fitted) add(targets[index], fitted, resolved.path, score, index === 0 ? reason : 'Continued from the line above');
        });
        continue;
      }
    }
    add(info, text, resolved.path, score, reason);
  }

  const order = new Map(infos.map(info => [info.field.name, info.order]));
  return proposals.sort((a, b) => (order.get(a.fieldName) ?? 0) - (order.get(b.fieldName) ?? 0));
}

/** A date box on the same row as (or just right of) a signature box is the signing date. */
function nearSignature(info: Info, infos: Info[]) {
  if (/\b(sign|signed|signature)\b/.test(info.sources.map(source => source.text).join(' '))) return true;
  return infos.some(other => other !== info && other.page === info.page && other.forbidden &&
    /\b(signature|sign|signed|sig)\b/.test(other.sources.map(source => source.text).join(' ') + (other.field.type === 'signature' ? ' signature' : '')) &&
    Math.abs((other.top + other.bottom) / 2 - (info.top + info.bottom) / 2) < 30);
}

/** A date, a birth date or a date pattern in a box's name, label, caption or tooltip. */
const DATE_WORDS = /\b(dates?|dated|dob|birth ?date|birthday|mm dd( yy| yyyy)?|yyyy)\b/;

/**
 * For strict forms that reject blanks: the filler for every empty, editable
 * text box, except boxes whose name, tooltip or printed words mention a
 * signature, a date, a Social Security number or a password, and tiny boxes
 * (maxLength under 2). Returns field name -> filler.
 */
export function fillBlanks(fields: MapperField[], values: Record<string, string | boolean>, filler = 'N/A'): Record<string, string> {
  const text = filler.trim() || 'N/A';
  const infos = fields.map(describe);
  const names = new Set(fields.map(field => field.name.trim().toLowerCase()));
  const out: Record<string, string> = {};
  for (const info of infos) {
    const { field } = info;
    if (field.type !== 'text' || field.readOnly || info.forbidden) continue;
    // The second line of an answer stays blank; N/A there reads oddly.
    const line = continuationLine(field.name);
    if (line && line.line >= 2 && names.has(line.base.toLowerCase())) continue;
    const current = field.name in values ? values[field.name] : field.value;
    if (!isEmpty(current)) continue;
    if (field.maxLength !== undefined && field.maxLength > 0 && field.maxLength < 2) continue;
    const rect = rectOf(field);
    if (rect && rect.width > 0 && rect.width < 12) continue;
    // Dates are never "not applicable": the signing date, the application date,
    // a start date or a date of arrest are written by hand or left blank.
    const attr = info.sources.map(source => bestAttr(source.text)?.attr).find(Boolean);
    if (attr === 'date' || attr === 'dob' || info.sources.some(source => DATE_WORDS.test(source.text))) continue;
    let value = text;
    if (field.maxLength && field.maxLength > 0 && value.length > field.maxLength) {
      const compact = value.replace(/[^A-Za-z0-9]/g, '');
      if (!compact || compact.length > field.maxLength) continue;
      value = compact;
    }
    out[field.name] = value;
  }
  return out;
}
