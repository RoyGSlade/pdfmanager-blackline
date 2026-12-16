// What a form box asks for, read from its name, printed label and tooltip.
// Every pattern runs on normalize()d text: lowercase words split by spaces.
import { normalize } from './text';

export type Attr =
  | 'firstName' | 'middleName' | 'middleInitial' | 'lastName' | 'fullName' | 'name' | 'otherNames'
  | 'street' | 'line2' | 'city' | 'state' | 'zip' | 'country' | 'address'
  | 'phone' | 'email' | 'dob' | 'date'
  | 'employerName' | 'supervisor' | 'jobTitle' | 'from' | 'to' | 'dates'
  | 'startingPay' | 'endingPay' | 'pay' | 'duties' | 'reasonLeaving' | 'mayContact'
  | 'relationship' | 'yearsKnown'
  | 'school' | 'degree' | 'major' | 'graduated' | 'ged' | 'gradYear'
  | 'certName' | 'certNumber' | 'issuer' | 'expires'
  | 'otherTraining' | 'skills';

export type Section = 'personal' | 'employment' | 'references' | 'education' | 'certifications' | 'other' | 'blocked';

interface Rule {
  attr: Attr;
  pattern: RegExp;
  /** How sure a match is, 0-1. The most specific rule wins. */
  score: number;
}

const RULES: Rule[] = [
  { attr: 'firstName', pattern: /\b(first|given|fore) ?name\b|\bfname\b|\bname first\b|^first$/, score: 0.95 },
  { attr: 'lastName', pattern: /\b(last|sur|family) ?name\b|\blname\b|\bname last\b|^last$/, score: 0.95 },
  { attr: 'middleInitial', pattern: /\bmiddle initial\b|\bmi\b|\bm i\b|^initial$/, score: 0.95 },
  { attr: 'middleName', pattern: /\bmiddle name\b|^middle$/, score: 0.95 },
  { attr: 'fullName', pattern: /\bfull name\b|\b(applicant|applicants|your|legal|print|printed) name\b|\bname of applicant\b|^name$/, score: 0.9 },
  { attr: 'name', pattern: /\bname\b/, score: 0.55 },
  { attr: 'otherNames', pattern: /\bother names?\b|\bmaiden\b|\b(former|previous|prior) names?\b|\balias(es)?\b|\baka\b|\balso known\b|\bnames? used\b|\bknown by\b|\bworked under\b/, score: 0.95 },

  { attr: 'street', pattern: /\bstreet\b|\baddress (line )?(1|one)\b|\baddr (line )?1\b/, score: 0.9 },
  { attr: 'line2', pattern: /\b(apt|apartment|unit|suite|ste)\b|\baddress (line )?(2|two)\b|\baddr (line )?2\b/, score: 0.92 },
  { attr: 'city', pattern: /\bcity\b|\btown\b/, score: 0.9 },
  { attr: 'state', pattern: /(?<!\b(please|briefly|and) )\bstate\b(?! (why|when|reason|the|your|how|what|if|of (license|issue)))|\bprovince\b/, score: 0.9 },
  { attr: 'zip', pattern: /\bzip\b|\bpostal( code)?\b|\bpostcode\b/, score: 0.9 },
  { attr: 'country', pattern: /\bcountry\b/, score: 0.85 },
  { attr: 'address', pattern: /\baddress\b|\baddr\b|\bresidence\b|\blocation\b/, score: 0.85 },

  { attr: 'phone', pattern: /\bphone\b|\btelephone\b|\btel\b|\bph\b|\bcell\b|\bmobile\b|\bcontact (number|no)\b/, score: 0.9 },
  { attr: 'phone', pattern: /\b(supervisor|manager|employer|company|reference)s? (phone|telephone|tel)\b/, score: 0.97 },
  { attr: 'email', pattern: /\be ?mail\b/, score: 0.95 },
  { attr: 'dob', pattern: /\bdate of birth\b|\bbirth ?date\b|\bdob\b|\bbirthday\b|\bdate born\b/, score: 0.95 },
  { attr: 'date', pattern: /^(todays |current )?date$|^date (of application|applied)$|^application date$/, score: 0.7 },

  { attr: 'employerName', pattern: /\b(employer|company|business|organization|organisation|firm) name\b|\bname of (employer|company|business|organization|organisation|firm)\b|\b(current|present|previous|former|last) employer\b|\bemployed by\b/, score: 0.95 },
  { attr: 'employerName', pattern: /\bemployer\b|\bcompany\b|\borganization\b|\borganisation\b|\bfirm\b/, score: 0.7 },
  { attr: 'supervisor', pattern: /\bsupervisor\b|\bmanager\b|\bboss\b|\breport(ed|s)? to\b/, score: 0.95 },
  { attr: 'jobTitle', pattern: /\b(job )?title\b|\bposition( held)?\b|\boccupation\b|\brole\b/, score: 0.9 },
  { attr: 'jobTitle', pattern: /\bjob\b/, score: 0.6 },
  { attr: 'from', pattern: /\bfrom\b|\bstart(ed|ing)?( date)?\b|\bhired?\b|\bdate (hired|started|of hire|employed)\b|\bbegan\b|\bbegin(ning)?\b/, score: 0.85 },
  { attr: 'to', pattern: /(^| )(to|until|till|thru|through|ended|end|left)( date)?$|\bdate (left|ended|of (leaving|separation|termination))\b|\bend date\b|\bemployed to\b/, score: 0.85 },
  { attr: 'dates', pattern: /\bdates\b|\bdates? (employed|of employment|attended|of attendance)\b|\bperiod\b/, score: 0.86 },
  { attr: 'startingPay', pattern: /\b(starting|start|beginning|begin|initial) (pay|salary|wage|wages|rate|compensation)\b/, score: 0.96 },
  { attr: 'endingPay', pattern: /\b(ending|end|final|last|current|present) (pay|salary|wage|wages|rate|compensation)\b/, score: 0.96 },
  { attr: 'pay', pattern: /\b(pay|salary|wages?|rate|compensation|earnings)\b/, score: 0.8 },
  { attr: 'duties', pattern: /\bduties\b|\bresponsibilit(y|ies)\b|\bjob description\b|\bdescription of (work|duties|job)\b|\bwork performed\b|\btasks\b/, score: 0.9 },
  { attr: 'reasonLeaving', pattern: /\breason\b|\bwhy (did you )?(leave|left)\b|\bleaving\b/, score: 0.95 },
  { attr: 'mayContact', pattern: /\bmay (we )?contact\b|\b(can|ok to|okay to) (we )?contact\b|\bcontact (this |your )?(employer|supervisor)\b/, score: 0.95 },

  { attr: 'relationship', pattern: /\brelationship\b|\brelation\b|\bhow (do you )?know\b|\bcapacity\b/, score: 0.95 },
  { attr: 'yearsKnown', pattern: /\b(years?|yrs) (known|acquainted)\b|\bhow long\b|\bknown (for )?(how long|years)\b|\b(no|number) of years\b/, score: 0.95 },

  { attr: 'school', pattern: /\b(school|college|university|institution|academy)( \d)? name\b|\bname of (high )?(school|college|university|institution)\b/, score: 0.9 },
  { attr: 'school', pattern: /\bschool\b|\bcollege\b|\buniversity\b|\binstitution\b|\bacademy\b/, score: 0.75 },
  { attr: 'degree', pattern: /\bdegree\b|\bdiploma\b|\bcertificate (received|earned)\b/, score: 0.9 },
  { attr: 'major', pattern: /\bmajor\b|\b(course|field|area) of study\b|\bcourse\b|\bstudy\b|\bspecialt(y|ies)\b|\bconcentration\b|\bsubject\b/, score: 0.9 },
  { attr: 'graduated', pattern: /\bgraduat(e|ed)\b(?! (year|date))|\bdid you graduate\b/, score: 0.9 },
  { attr: 'ged', pattern: /\bged\b|\bequivalen(cy|t)\b/, score: 0.95 },
  { attr: 'gradYear', pattern: /\b(year|date) (graduated|of graduation)\b|\bgraduation (year|date)\b|\bgrad (year|date)\b|\byear completed\b/, score: 0.95 },

  { attr: 'certName', pattern: /\b(license|licence|certification|certificate|registration|credential)s?( type| name| held)?\b/, score: 0.85 },
  { attr: 'certNumber', pattern: /\b(license|licence|certification|certificate|registration|credential|cert) (no|number|num)\b/, score: 0.95 },
  { attr: 'certNumber', pattern: /\bnumber\b/, score: 0.55 },
  { attr: 'issuer', pattern: /\bissu(er|ed by|ing (state|authority|agency|body|organization))\b|\bstate issued\b|\bgranted by\b/, score: 0.92 },
  { attr: 'expires', pattern: /\bexpir(es|ation|y)\b|\bexp date\b|\bvalid (until|through|thru)\b/, score: 0.92 },

  { attr: 'otherTraining', pattern: /\btraining\b|\bcourses\b|\bseminars?\b|\bworkshops?\b|\bcontinuing education\b|\bmilitary\b/, score: 0.9 },
  { attr: 'skills', pattern: /\bskills?\b|\blanguages?\b|\babilities\b|\bqualifications\b|\bsoftware\b|\bcomputer programs\b|\btyping\b|\bwpm\b/, score: 0.9 },
];

/** Never filled from a profile, whatever else the box says. */
const FORBIDDEN = /\bssn\b|\bsocial security\b|\bsoc sec\b|\bsocial sec\b|\bss (no|num|number)\b|\bsin\b|\bsocial insurance\b|\btaxpayer\b|\btin\b|\bitin\b|\bpass ?word\b|\bpasscode\b|\bpin\b|\bsecurity (code|question|answer)\b|\bmaiden name of mother\b|\bmothers maiden\b|\bcvv\b|\bcard number\b|\bcredit card\b|\b(account|routing) (no|number)\b|\bsignature\b|\bsign\b|\bsigned\b|\bsig\b|\binitials\b|\binitial here\b/;

/** Questions about someone or something else: the profile's answers don't belong here. */
const BLOCKERS = /\b(emergency|spouse|husband|wife|parents?|mother|father|guardian|relatives?|kin|referr(ed|al)|recruiter|physician|doctor|beneficiary|landlord|child|children|dependents?|convict(ed|ion|ions)?|charged|arrest(ed)?|offen[cs]es?|dui|dwi|court|jurisdiction|disposition|probation|parole|terminated|discharged|fired|resign(ed)?|interviewer|witness|notary|desired|applying|apply|applied|expected|available|availability|vehicle|insurance|place of birth|birthplace|citizenship|gender|sex|race|ethnicity|veteran|disability|religion|marital|age|drivers license|driving license|driver license|fax)\b|\b(office|official|hr|company) use\b|\b(approved|reviewed|received) by\b|\bunder what name\b|\bname at the time\b|\b(previous|prior|former) address\b|\bif (yes|so|no|not)\b|\bwhen employed\b/;

export interface AttrMatch {
  attrs: Attr[];
  score: number;
  /** The words that matched, for the reason line. */
  matched: string;
}

export function isForbidden(normalized: string) {
  return FORBIDDEN.test(normalized);
}

export function isBlocked(normalized: string) {
  return BLOCKERS.test(normalized);
}

/** The single best attribute for one piece of text. */
export function bestAttr(normalized: string): { attr: Attr; score: number; matched: string } | null {
  let best: { attr: Attr; score: number; matched: string } | null = null;
  for (const rule of RULES) {
    const match = rule.pattern.exec(normalized);
    if (!match) continue;
    if (!best || rule.score > best.score || (rule.score === best.score && match[0].length > best.matched.length)) {
      best = { attr: rule.attr, score: rule.score, matched: match[0].trim() };
    }
  }
  return best;
}

const NAME_PARTS: Record<string, 'first' | 'middle' | 'initial' | 'last'> = {
  first: 'first', given: 'first', middle: 'middle', 'middle initial': 'initial', mi: 'initial', 'm i': 'initial',
  initial: 'initial', last: 'last', surname: 'last', family: 'last',
};

/**
 * "Full name (last, first, middle)" -> ['last', 'first', 'middle']. Null
 * unless both first and last are mentioned.
 */
export function nameOrder(normalized: string): ('first' | 'middle' | 'initial' | 'last')[] | null {
  const order: ('first' | 'middle' | 'initial' | 'last')[] = [];
  for (const match of normalized.matchAll(/\b(middle initial|m i|mi|first|given|middle|initial|last|surname|family)\b/g)) {
    const part = NAME_PARTS[match[1]];
    if (part === 'initial' && order.includes('middle')) {
      order[order.indexOf('middle')] = 'initial';
      continue;
    }
    if (!order.includes(part) && !(part === 'middle' && order.includes('initial'))) order.push(part);
  }
  return order.includes('first') && order.includes('last') ? order : null;
}

/**
 * Reads one text: a single attribute, a combined box ("City, State, Zip",
 * "Name and address"), or a name with its order. Null when nothing matches.
 */
export function readAttrs(raw: string, splitCamel = true): AttrMatch | null {
  const normalized = normalize(raw, splitCamel);
  if (!normalized) return null;
  if (nameOrder(normalized) && /\bname\b/.test(normalized)) {
    return { attrs: ['fullName'], score: 0.95, matched: normalized };
  }
  // "or" offers a choice ("Employer or school"), so it does not split a box into parts.
  const parts = raw.split(/\s*(?:,|&|\/|\+|;|\band\b)\s*/i).map(part => normalize(part, splitCamel)).filter(Boolean);
  if (parts.length > 1) {
    const found: { attr: Attr; score: number; matched: string }[] = [];
    for (const part of parts) {
      const hit = bestAttr(part);
      if (hit && !found.some(item => item.attr === hit.attr)) found.push(hit);
    }
    if (found.length > 1) {
      const attrs = found.map(item => item.attr);
      // "Dates employed from / to" is one date range.
      if (attrs.every(attr => attr === 'from' || attr === 'to' || attr === 'dates')) {
        return { attrs: ['dates'], score: 0.88, matched: normalized };
      }
      if (attrs.includes('startingPay') || attrs.includes('endingPay') || attrs.every(attr => attr === 'pay')) {
        // "Starting / ending pay".
        if (attrs.every(attr => attr === 'pay' || attr === 'startingPay' || attr === 'endingPay')) {
          return { attrs: ['startingPay', 'endingPay'], score: 0.9, matched: normalized };
        }
      }
      return { attrs, score: Math.min(...found.map(item => item.score)), matched: found.map(item => item.matched).join(', ') };
    }
  }
  // "Starting/ending pay" written without a separator the split catches.
  if (/\bstart(ing)?\b/.test(normalized) && /\b(ending|end|final)\b/.test(normalized) && /\b(pay|salary|wages?|rate)\b/.test(normalized)) {
    return { attrs: ['startingPay', 'endingPay'], score: 0.9, matched: normalized };
  }
  const several = severalAttrs(normalized);
  if (several) return several;
  const hit = bestAttr(normalized);
  return hit ? { attrs: [hit.attr], score: hit.score, matched: hit.matched } : null;
}

/** Parts that can share one box when written without separators ("City State Zip", "Dates attended from to major"). */
const COMBINABLE = new Set<Attr>(['city', 'state', 'zip', 'dates', 'from', 'to', 'major', 'degree', 'school', 'address', 'street', 'phone', 'email']);

function severalAttrs(normalized: string): AttrMatch | null {
  const hits: { attr: Attr; score: number; start: number; end: number }[] = [];
  for (const rule of RULES) {
    if (rule.score < 0.84 || !COMBINABLE.has(rule.attr)) continue;
    const match = rule.pattern.exec(normalized);
    if (!match) continue;
    const start = match.index + (match[0].length - match[0].trimStart().length);
    hits.push({ attr: rule.attr, score: rule.score, start, end: match.index + match[0].length });
  }
  hits.sort((a, b) => a.start - b.start || b.score - a.score);
  const kept: typeof hits = [];
  for (const hit of hits) {
    const clash = kept.find(other => hit.start < other.end && other.start < hit.end);
    if (!clash) kept.push(hit);
    else if (hit.score > clash.score) kept.splice(kept.indexOf(clash), 1, hit);
  }
  let attrs = kept.map(hit => (hit.attr === 'from' || hit.attr === 'to' ? 'dates' : hit.attr) as Attr)
    .filter((attr, index, list) => list.indexOf(attr) === index);
  if (attrs.includes('street') && attrs.includes('address')) attrs = attrs.filter(attr => attr !== 'address');
  if (attrs.length < 2) return null;
  return { attrs, score: Math.min(...kept.map(hit => hit.score)), matched: normalized };
}

/** Section words written into the box's own name or label. */
export function keywordSection(normalized: string, attrs: Attr[] = []): Section | null {
  // "Employed or attended school from": could be either, so neither.
  if (/\bemploy\w*\b/.test(normalized) && /\b(school|college|university)\b/.test(normalized)) return 'blocked';
  if (/\b(employer|employers|employment|emp|company|supervisor|job title|reason for leaving|leaving|duties)\b/.test(normalized) && !/\bemployment (desired|wanted)\b/.test(normalized)) {
    return 'employment';
  }
  if (/\b(applicant|applicants|your|my)\b/.test(normalized) && attrs.some(attr => ['fullName', 'name', 'firstName', 'lastName', 'email', 'dob', 'address', 'phone'].includes(attr))) {
    return 'personal';
  }
  if (/\b(references?|ref)\b/.test(normalized)) return 'references';
  if (/\b(school|college|university|education|degree|major|diploma|ged|graduated?|gpa)\b/.test(normalized)) return 'education';
  if (/\b(license|licence|certification|certificate|registration|credential)s?\b/.test(normalized) && !/\bdrivers? license\b/.test(normalized)) {
    return 'certifications';
  }
  const employmentAttrs: Attr[] = ['employerName', 'supervisor', 'reasonLeaving', 'mayContact', 'duties', 'startingPay', 'endingPay'];
  if (attrs.some(attr => employmentAttrs.includes(attr))) return 'employment';
  if (attrs.some(attr => attr === 'relationship' || attr === 'yearsKnown')) return 'references';
  if (attrs.some(attr => attr === 'school' || attr === 'degree' || attr === 'major' || attr === 'ged' || attr === 'gradYear')) return 'education';
  if (attrs.some(attr => attr === 'certNumber' || attr === 'issuer' || attr === 'expires' || attr === 'certName')) return 'certifications';
  return null;
}

/** A printed heading like "EMPLOYMENT HISTORY" -> 'employment'. */
export function headingSection(heading: string | undefined): Section | null {
  const text = normalize(heading);
  if (!text) return null;
  if (/\bemergency\b/.test(text)) return 'blocked';
  if (/\b(employment|position|job) (desired|wanted|sought)\b|\bposition\b|\bavailability\b/.test(text)) return 'other';
  if (/\b(employment|work) (history|record|experience|background)\b|^(employment|experience|work experience|previous employment|prior employment|professional experience|employers?)\b/.test(text)) {
    return 'employment';
  }
  if (/\breferences?\b/.test(text)) return 'references';
  if (/\b(licen[cs]es?|certifications?|credentials)\b/.test(text)) return 'certifications';
  if (/\b(education|educational|schooling|schools?|training)\b/.test(text)) return 'education';
  if (/\b(personal|applicant|contact) (data|information|info|details)\b|^personal\b|^applicant\b/.test(text)) return 'personal';
  if (/\b(signature|certification|agreement|affidavit|authorization|acknowledg|attest|release|statement|disclosure|voluntary|self identification|equal opportunity|military|veteran)\b/.test(text)) {
    return 'blocked';
  }
  return 'other';
}

/** Is this printed line a section heading? Short, no blanks, a known heading word. */
export function looksLikeHeading(text: string) {
  if (/_{2,}|\.{4,}|:\s*$/.test(text)) return false;
  // "WORK HISTORY (LIST YOUR LAST FIVE JOBS)": the words in brackets are a note.
  const words = normalize(text.replace(/\([^)]*\)?/g, ' ')).split(' ').filter(Boolean);
  if (!words.length || words.length > 6) return false;
  if (/\bapplication\b/.test(words.join(' '))) return false;
  return /^(employment|work|previous|prior|professional|experience|employers?|education|educational|schooling|schools?|training|references?|personal|professional|applicant|contact information|emergency|signature|certification|certifications|licenses?|agreement|affidavit|authorization|acknowledg|applicant s|general|position|availability|military|skills|veteran|voluntary)/.test(words.join(' '));
}
