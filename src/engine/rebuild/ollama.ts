// Optional local AI (Ollama) that proposes a better structure. Off by
// default; only ever talks to this computer (localhost / 127.0.0.1), only
// when the user asks, and its answer is only used if it keeps every line of
// the original text word for word, in order, once, with its boxes.
import type { FormFieldInfo } from '../../types';
import { classify } from './classify';
import { BlockWords, tokensOf, wordsOf } from './coverage';
import type { SlotItem, SourceLine, TickItem } from './extract';
import {
  BLOCK_TYPES, FIELD_KINDS, allBlocks, blockFieldNames, blockTexts, normalizeText, type Block, type ChoiceOption, type FieldKind,
  type KvRow, type RebuiltForm, type Section, type TableCell,
} from './model';

export const OLLAMA_STORAGE_KEY = 'pdfmanager_ollama_v1';

export interface OllamaSettings {
  enabled: boolean;
  endpoint: string;
  model: string;
}

export const DEFAULT_OLLAMA_SETTINGS: OllamaSettings = {
  enabled: false,
  endpoint: 'http://localhost:11434',
  model: 'llama3.1',
};

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStore(): Store | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function loadOllamaSettings(store: Store | undefined = defaultStore()): OllamaSettings {
  try {
    const raw = store?.getItem(OLLAMA_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_OLLAMA_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<OllamaSettings>;
    return {
      enabled: parsed.enabled === true,
      endpoint: typeof parsed.endpoint === 'string' && parsed.endpoint ? parsed.endpoint : DEFAULT_OLLAMA_SETTINGS.endpoint,
      model: typeof parsed.model === 'string' && parsed.model ? parsed.model : DEFAULT_OLLAMA_SETTINGS.model,
    };
  } catch {
    return { ...DEFAULT_OLLAMA_SETTINGS };
  }
}

export function saveOllamaSettings(settings: OllamaSettings, store: Store | undefined = defaultStore()) {
  try {
    store?.setItem(OLLAMA_STORAGE_KEY, JSON.stringify({
      enabled: settings.enabled, endpoint: settings.endpoint.trim(), model: settings.model.trim(),
    }));
  } catch {
    // Private browsing or a full store: settings last for this visit only.
  }
}

export type EndpointCheck = { ok: true; base: string } | { ok: false; reason: string };

/** Accepts only an http(s) address on this computer: localhost or 127.0.0.1. */
export function checkEndpoint(endpoint: string): EndpointCheck {
  let url: URL;
  try {
    url = new URL(endpoint.trim());
  } catch {
    return { ok: false, reason: 'That is not a web address. Try http://localhost:11434.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: 'Use an address that starts with http:// or https://.' };
  }
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    return { ok: false, reason: 'Only an AI on this computer is allowed: use localhost or 127.0.0.1.' };
  }
  if (url.username || url.password || url.search || url.hash) {
    return { ok: false, reason: 'Leave out names, passwords, ? and # parts.' };
  }
  return { ok: true, base: `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}` };
}

export const SYSTEM_PROMPT = [
  'You turn the text of an old paper form into a clean structure, as JSON.',
  'Strict rules:',
  '1. Copy the text of every input line exactly as given, character for character. Never fix spelling, never reword, shorten, summarize or translate, never drop a line.',
  '2. Every line goes into exactly one block. List its id in that block\'s sourceIds. Keep the original order of the lines.',
  '3. Use only field names from the given field list, each at most once, and put each one with the words of the line it is listed on (the line\'s "fields"). Never invent field names. Leave fieldName out when no field fits.',
  '4. Do not add any words that are not in the input lines, and never repeat a line. Headings and section headings must be copied from input lines.',
  '5. In a choice of round buttons, each option\'s value is one of that field\'s options: the one printed beside that option.',
  '6. Block types: heading (short title line), paragraph (instructions and legal text), field (one label and one answer),',
  'kvTable (several label/answer rows; columns 2 when pairs share a line), choice (a question with options; multiple true when any number may be ticked),',
  'signature (signature line with its date), table (column headers and rows of cells; a cell is printed text, a place to write, or tick true for a box to tick).',
  'A line\'s "fields" are the form fields printed on it, "boxes" counts its tick boxes, "blanks" its places to write that have no field.',
  '7. Output JSON only, matching the schema. No commentary.',
].join('\n');

const KV_ROW_SCHEMA = {
  type: 'object',
  properties: { label: { type: 'string' }, fieldName: { type: 'string' }, kind: { type: 'string', enum: FIELD_KINDS } },
  required: ['label'],
};

/** JSON schema of RebuiltForm, passed to Ollama as `format`. */
export const REBUILT_FORM_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    sections: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          heading: { type: 'string' },
          blocks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: BLOCK_TYPES },
                sourceIds: { type: 'array', items: { type: 'string' } },
                text: { type: 'string' },
                level: { type: 'integer', enum: [1, 2, 3] },
                label: { type: 'string' },
                fieldName: { type: 'string' },
                kind: { type: 'string', enum: FIELD_KINDS },
                columns: { type: 'integer', enum: [1, 2] },
                rows: {
                  type: 'array',
                  items: {
                    anyOf: [
                      KV_ROW_SCHEMA,
                      {
                        type: 'array',
                        items: { type: 'object', properties: { text: { type: 'string' }, fieldName: { type: 'string' }, tick: { type: 'boolean' } } },
                      },
                    ],
                  },
                },
                question: { type: 'string' },
                options: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { label: { type: 'string' }, fieldName: { type: 'string' }, value: { type: 'string' } },
                    required: ['label'],
                  },
                },
                multiple: { type: 'boolean' },
                details: { type: 'array', items: KV_ROW_SCHEMA },
                dateLabel: { type: 'string' },
                dateFieldName: { type: 'string' },
                headers: { type: 'array', items: { type: 'string' } },
              },
              required: ['type', 'sourceIds'],
            },
          },
        },
        required: ['blocks'],
      },
    },
  },
  required: ['title', 'sections'],
} as const;

export interface ChatRequest {
  url: string;
  body: {
    model: string;
    stream: false;
    format: typeof REBUILT_FORM_SCHEMA;
    /** num_ctx: room for the lines sent and the whole form coming back, so neither is cut off. */
    options: { temperature: 0; num_ctx: number };
    messages: { role: 'system' | 'user'; content: string }[];
  };
}

/**
 * The lines the AI sees: printed text, which fields sit on each line, and how
 * many tick boxes and unnamed blanks it has. Nothing else.
 */
export function aiLines(lines: SourceLine[]) {
  return lines.filter(line => !line.repeat).flatMap(line => {
    const fields = [...new Set(line.items.flatMap(item => (item.kind !== 'text' && item.fieldName ? [item.fieldName] : [])))];
    const boxes = line.items.filter(item => item.kind === 'tick' && !item.fieldName).length;
    const blanks = line.items.filter(item => item.kind === 'slot' && !item.fieldName).length;
    if (!line.text && !fields.length && !blanks) return [];
    return [{
      id: line.id, page: line.page + 1, text: line.text,
      ...(fields.length ? { fields } : {}), ...(boxes ? { boxes } : {}), ...(blanks ? { blanks } : {}),
    }];
  });
}

export function buildChatRequest(lines: SourceLine[], fields: FormFieldInfo[], settings: OllamaSettings): ChatRequest {
  const check = checkEndpoint(settings.endpoint);
  if (check.ok === false) throw new Error(check.reason);
  const fieldList = fields.filter(field => field.type !== 'button').map(field => ({
    name: field.name,
    type: field.type,
    ...(field.options?.length ? { options: field.options } : {}),
  }));
  const content = JSON.stringify({ lines: aiLines(lines), fields: fieldList });
  return {
    url: `${check.base}/api/chat`,
    body: {
      model: settings.model.trim() || DEFAULT_OLLAMA_SETTINGS.model,
      stream: false,
      format: REBUILT_FORM_SCHEMA,
      options: { temperature: 0, num_ctx: contextSize(SYSTEM_PROMPT.length + content.length) },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content },
      ],
    },
  };
}

/**
 * Tokens to ask for: about one per three characters sent, and twice that again
 * for the form that comes back (it repeats every line with its structure).
 * Ollama's default window is far smaller and would silently cut the form off.
 */
export function contextSize(characters: number) {
  const sent = Math.ceil(characters / 3);
  const needed = sent * 3 + 1024;
  return Math.min(65_536, Math.max(8192, Math.ceil(needed / 2048) * 2048));
}

export interface VerbatimReport {
  ok: boolean;
  /** Original lines the result no longer holds word for word. */
  dropped: SourceLine[];
  /** Original lines the result holds, but out of reading order. */
  moved: SourceLine[];
  /** Text in the result that is not in the original. */
  added: string[];
  /** Text the original has, but the result prints again or where no line of it belongs. */
  repeated: string[];
  /** Boxes moved away from their printed words, used as another kind, or given another option's value. */
  fields: string[];
  /** Field names that were not in the original form (removed from the result). */
  unknownFields: string[];
}

export type AiOutcome =
  | { ok: true; form: RebuiltForm; report: VerbatimReport }
  | { ok: false; reason: string; report?: VerbatimReport };

export async function restructureWithOllama(
  lines: SourceLine[],
  fields: FormFieldInfo[],
  settings: OllamaSettings,
  options: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<AiOutcome> {
  const check = checkEndpoint(settings.endpoint);
  if (check.ok === false) return { ok: false, reason: check.reason };
  const request = buildChatRequest(lines, fields, settings);
  const controller = new AbortController();
  // A whole form takes a while to write out, more so without a graphics card.
  const timeoutMs = options.timeoutMs ?? 600_000;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forward = () => controller.abort();
  options.signal?.addEventListener('abort', forward, { once: true });
  if (options.signal?.aborted) controller.abort();
  const doFetch = options.fetchImpl ?? fetch;
  try {
    let response: Response;
    try {
      response = await doFetch(request.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request.body),
        signal: controller.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        // A redirect would carry the form's text to another address: never follow one.
        redirect: 'error',
      });
    } catch (error) {
      if (timedOut) return { ok: false, reason: `The local AI did not answer within ${Math.round(timeoutMs / 1000)} seconds.` };
      if (options.signal?.aborted) return { ok: false, reason: 'Stopped.' };
      void error;
      return { ok: false, reason: `Could not reach a local AI at ${check.base}, or it tried to send the request elsewhere. Check that Ollama is running and that OLLAMA_ORIGINS allows this page.` };
    }
    if (response.redirected || !sameAddress(response.url, request.url)) {
      return { ok: false, reason: `The answer did not come from ${check.base}, so it was not used.` };
    }
    if (!response.ok) {
      const hint = response.status === 403 ? ' Ollama refused this page: set OLLAMA_ORIGINS to allow it.'
        : response.status === 404 ? ` Is the model "${request.body.model}" installed?` : '';
      return { ok: false, reason: `The local AI answered with an error (${response.status}).${hint}` };
    }
    let content: unknown;
    try {
      const data = await response.json() as { message?: { content?: string } };
      content = JSON.parse(data.message?.content ?? '');
    } catch {
      return { ok: false, reason: 'The local AI did not answer with valid JSON.' };
    }
    const known = new Set(fields.map(field => field.name));
    const parsed = parseRebuiltForm(content, known);
    if (!parsed) return { ok: false, reason: 'The local AI\'s answer does not describe a form.' };
    const { report, owned } = inspect(parsed.form, lines, fields);
    for (const [block, held] of owned) block.sourceIds = held.map(line => line.id);
    report.unknownFields = parsed.unknownFields;
    if (!report.ok) return { ok: false, reason: 'The local AI dropped, changed, moved or repeated text, or moved boxes, so its version was not used.', report };
    return { ok: true, form: parsed.form, report };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', forward);
  }
}

/** Whether an answer came from the address it was asked at (test doubles leave `url` empty). */
function sameAddress(answered: string, asked: string) {
  if (!answered) return true;
  try {
    return new URL(answered).href === new URL(asked).href;
  } catch {
    return false;
  }
}

const str = (value: unknown) => (typeof value === 'string' ? value : '');
const kindOf = (value: unknown): FieldKind => (FIELD_KINDS.includes(value as FieldKind) ? value as FieldKind : 'text');

/**
 * Validates the AI's JSON into the model. Unknown block types are skipped,
 * field names that are not in the original form are removed (and reported).
 */
export function parseRebuiltForm(json: unknown, knownFields: Set<string>): { form: RebuiltForm; unknownFields: string[] } | undefined {
  if (!json || typeof json !== 'object') return undefined;
  const root = json as { title?: unknown; sections?: unknown };
  if (!Array.isArray(root.sections)) return undefined;
  const unknown = new Set<string>();
  const used = new Set<string>();
  const field = (value: unknown) => {
    const name = str(value);
    if (!name) return undefined;
    if (!knownFields.has(name)) {
      unknown.add(name);
      return undefined;
    }
    if (used.has(name)) return undefined;
    used.add(name);
    return name;
  };
  const kvRows = (value: unknown): KvRow[] => (Array.isArray(value) ? value : [])
    .filter(row => row && typeof row === 'object' && !Array.isArray(row))
    .map(row => ({ label: str(row.label), fieldName: field(row.fieldName), kind: kindOf(row.kind) }));
  let count = 0;
  const sections: Section[] = root.sections.flatMap((rawSection, sectionIndex) => {
    if (!rawSection || typeof rawSection !== 'object') return [];
    const section = rawSection as { heading?: unknown; blocks?: unknown };
    const blocks: Block[] = (Array.isArray(section.blocks) ? section.blocks : []).flatMap((raw): Block[] => {
      if (!raw || typeof raw !== 'object') return [];
      const item = raw as Record<string, unknown>;
      const id = `ai${(count += 1)}`;
      const sourceIds = Array.isArray(item.sourceIds) ? item.sourceIds.filter((value): value is string => typeof value === 'string') : [];
      switch (item.type) {
        case 'heading': {
          const level = item.level === 1 || item.level === 3 ? item.level : 2;
          return [{ type: 'heading', id, text: str(item.text), level, sourceIds }];
        }
        case 'paragraph':
          return [{ type: 'paragraph', id, text: str(item.text), sourceIds }];
        case 'field':
          return [{ type: 'field', id, label: str(item.label), fieldName: field(item.fieldName), kind: kindOf(item.kind), sourceIds }];
        case 'kvTable':
          return [{ type: 'kvTable', id, columns: item.columns === 2 ? 2 : 1, rows: kvRows(item.rows), sourceIds }];
        case 'choice': {
          const multiple = item.multiple === true;
          const options: ChoiceOption[] = (Array.isArray(item.options) ? item.options : [])
            .filter(option => option && typeof option === 'object')
            .map(option => ({
              label: str(option.label),
              fieldName: multiple ? field(option.fieldName) : undefined,
              value: multiple ? undefined : str(option.value) || str(option.label),
            }));
          const details = kvRows(item.details);
          return [{
            type: 'choice', id, question: str(item.question), options, multiple,
            fieldName: multiple ? undefined : field(item.fieldName), sourceIds, ...(details.length ? { details } : {}),
          }];
        }
        case 'signature':
          return [{
            type: 'signature', id, label: str(item.label), dateLabel: str(item.dateLabel),
            fieldName: field(item.fieldName), dateFieldName: field(item.dateFieldName), sourceIds,
          }];
        case 'table': {
          const headers = (Array.isArray(item.headers) ? item.headers : []).map(str);
          const rows: TableCell[][] = (Array.isArray(item.rows) ? item.rows : []).filter(Array.isArray).map(row => row
            .filter((cell: unknown) => cell && typeof cell === 'object')
            .map((cell: Record<string, unknown>): TableCell => (typeof cell.text === 'string' && cell.text
              ? { text: cell.text }
              : cell.tick === true ? { fieldName: field(cell.fieldName), tick: true }
                : { fieldName: field(cell.fieldName), kind: 'text' })));
          return [{ type: 'table', id, headers, rows, sourceIds }];
        }
        default:
          return [];
      }
    });
    // A section name is printed text as well: it becomes a heading, checked like every other block.
    const heading = str(section.heading);
    const first = blocks[0];
    if (normalizeText(heading) && !(first?.type === 'heading' && normalizeText(first.text) === normalizeText(heading))) {
      blocks.unshift({ type: 'heading', id: `ai${(count += 1)}`, text: heading, level: 2, sourceIds: [] });
    }
    return [{ id: `ais${sectionIndex + 1}`, blocks }];
  });
  return { form: { title: str(root.title), sections }, unknownFields: [...unknown] };
}

/** A box a block uses: the piece of text (see blockTexts) that names it, or -1 for the block as a whole. */
interface FieldUse {
  fieldName: string;
  piece: number;
  kind: BoxKind;
  label: string;
}

type BoxKind = 'slot' | 'radio' | 'checkbox';

function fieldUses(block: Block): FieldUse[] {
  const use = (fieldName: string | undefined, piece: number, kind: BoxKind, label: string): FieldUse[] =>
    (fieldName ? [{ fieldName, piece, kind, label }] : []);
  switch (block.type) {
    case 'heading':
    case 'paragraph':
      return [];
    case 'field':
      return use(block.fieldName, 0, 'slot', block.label);
    case 'kvTable':
      return block.rows.flatMap((row, index) => use(row.fieldName, index, 'slot', row.label));
    case 'choice':
      return [
        ...(block.multiple ? [] : use(block.fieldName, -1, 'radio', block.question)),
        ...block.options.flatMap((option, index) => (block.multiple ? use(option.fieldName, 1 + index, 'checkbox', option.label) : [])),
        ...(block.details ?? []).flatMap((row, index) => use(row.fieldName, 1 + block.options.length + index, 'slot', row.label)),
      ];
    case 'signature':
      return [...use(block.fieldName, 0, 'slot', block.label), ...use(block.dateFieldName, 1, 'slot', block.dateLabel)];
    case 'table':
      return block.rows.flatMap(row => row.flatMap(cell => (cell.text === undefined ? use(cell.fieldName, -1, cell.tick ? 'checkbox' : 'slot', '') : [])));
  }
}

const boxKind = (item: SlotItem | TickItem): BoxKind | undefined =>
  (item.kind === 'slot' ? 'slot' : item.group === 'printed' ? undefined : item.group);
const BOX_WORDS: Record<BoxKind, string> = { slot: 'a place to write', radio: 'a round pick-one button', checkbox: 'a tick box' };

interface Alignment {
  /** The lines each block holds, in reading order. */
  owned: Map<Block, SourceLine[]>;
  words: Map<Block, BlockWords>;
  /** Lines no block holds whole. */
  dropped: SourceLine[];
  /** Lines held by a block that comes after the blocks of later lines. */
  moved: SourceLine[];
}

/**
 * Lines and blocks, both in reading order: each block takes the next lines
 * whose words it holds, each line as one unbroken run of words used by no
 * other line. Lines a block had to skip to find its own are dropped, unless
 * a later block holds them (then they are out of order). Words that only an
 * unprinted option name explains (`optional`) do not make a block reach for
 * lines further on.
 */
function align(blocks: Block[], lines: SourceLine[], optional: (block: Block, piece: number) => boolean): Alignment {
  const kept = lines.filter(line => !line.repeat && line.text.trim());
  const tokens = kept.map(line => tokensOf(line.text));
  const taken = kept.map(() => false);
  const skipped = new Set<number>();
  const moved: SourceLine[] = [];
  const owned = new Map(blocks.map(block => [block, [] as SourceLine[]]));
  const words = new Map(blocks.map(block => [block, new BlockWords(blockTexts(block))]));
  const take = (block: Block, index: number) => {
    words.get(block)!.place(kept[index].id, tokens[index]);
    taken[index] = true;
    owned.get(block)!.push(kept[index]);
  };
  let cursor = 0;
  let previous: Block | undefined;
  for (const block of blocks) {
    const mine = words.get(block)!;
    const extra = (piece: number) => optional(block, piece);
    while (cursor < kept.length && mine.unused()) {
      const needs = mine.unused(extra);
      let next = -1;
      for (let index = cursor; index < kept.length && (needs || index === cursor); index += 1) {
        if (mine.find(tokens[index]) >= 0) {
          next = index;
          break;
        }
      }
      if (next < 0) break;
      for (let index = cursor; index < next; index += 1) skipped.add(index);
      take(block, next);
      cursor = next + 1;
    }
    for (const index of [...skipped].sort((a, b) => a - b)) {
      if (!mine.unused(extra)) break;
      if (mine.find(tokens[index]) < 0) continue;
      skipped.delete(index);
      take(block, index);
      // Cells of one printed row may be grouped in another order ("Signature  Title  Date":
      // the date goes with the signature, "Title" after it). Anything else is out of order.
      const line = kept[index];
      const row = (other: SourceLine) => other.page === line.page && other.row === line.row && !moved.includes(other) && other !== line;
      if (!(owned.get(block)!.some(row) || (previous && owned.get(previous)!.some(row)))) moved.push(line);
    }
    if (owned.get(block)!.length) previous = block;
  }
  const order = new Map(kept.map((line, index) => [line, index]));
  for (const held of owned.values()) held.sort((a, b) => order.get(a)! - order.get(b)!);
  return { owned, words, dropped: kept.filter((_, index) => !taken[index]), moved };
}

/** Option names a choice may show although the page never prints them: the boxes' own option values. */
function optionNames(lines: SourceLine[], fields: FormFieldInfo[]) {
  const names = new Set<string>();
  for (const field of fields) for (const option of field.options ?? []) names.add(normalizeText(option));
  for (const line of lines) for (const item of line.items) if (item.kind === 'tick' && item.option) names.add(normalizeText(item.option));
  return names;
}

/**
 * Checks the AI's result against the original lines and boxes. Every line has
 * to be in exactly one block, word for word and in reading order; blocks may
 * not add or repeat words (an unprinted option name, as the box itself calls
 * that option, is the one exception); every box has to stay with the printed
 * words beside it, and a pick-one option has to keep the value its button has.
 */
function inspect(form: RebuiltForm, lines: SourceLine[], fields: FormFieldInfo[]): { report: VerbatimReport; owned: Map<Block, SourceLine[]> } {
  const blocks = allBlocks(form);
  const names = optionNames(lines, fields);
  const optional = (block: Block, piece: number) => block.type === 'choice' && piece >= 1 && piece <= block.options.length &&
    names.has(normalizeText(block.options[piece - 1].label));
  const { owned, words, dropped, moved } = align(blocks, lines, optional);

  // Text no line accounts for: words of its own (added), or words the page has
  // elsewhere, printed again or where no line of them belongs (repeated).
  const sourceTexts = lines.filter(line => line.text.trim()).map(line => normalizeText(line.text));
  const wholes = new Set([...sourceTexts, ...names]);
  const joined = ` ${sourceTexts.join(' ')} `;
  const hyphenJoined = joined.replace(/(\p{L})- (?=\p{Ll})/gu, '$1-');
  const found = (phrase: string) => joined.includes(` ${phrase} `) || hyphenJoined.includes(` ${phrase} `);
  /** Words of a text that are not part of a run of three or more words, or a whole line, found in the original. */
  const strays = (words: string[]) => {
    const out = new Set<number>();
    let i = 0;
    while (i < words.length) {
      let j = i;
      while (j < words.length && found(words.slice(i, j + 1).join(' '))) j += 1;
      if (j > i && (j - i >= 3 || wholes.has(words.slice(i, j).join(' ')))) {
        i = j;
      } else {
        out.add(i);
        i += 1;
      }
    }
    return out;
  };
  const added: string[] = [];
  const repeated: string[] = [];
  for (const block of blocks) {
    const mine = words.get(block)!;
    const texts = blockTexts(block);
    for (const run of mine.leftovers()) {
      if (run.whole && optional(block, run.piece)) continue;
      if (wholes.has(run.text) || found(run.text)) {
        repeated.push(run.text);
        continue;
      }
      // Report only the words that are new, as found in the whole piece ("correct" in a reworded sentence).
      const pieceWords = wordsOf(texts[run.piece]);
      const stray = strays(pieceWords);
      const own = [...new Set(mine.word.slice(run.start, run.end))].filter(index => stray.has(index));
      if (!own.length) {
        repeated.push(run.text);
        continue;
      }
      let phrase: number[] = [];
      own.forEach((index, k) => {
        if (k && index !== own[k - 1] + 1) {
          added.push(phrase.map(at => pieceWords[at]).join(' '));
          phrase = [];
        }
        phrase.push(index);
      });
      added.push(phrase.map(at => pieceWords[at]).join(' '));
    }
  }
  // A section name would be printed too, but stands for no line.
  for (const section of form.sections) {
    const name = normalizeText(section.heading ?? '');
    if (!name) continue;
    const stray = strays(name.split(' '));
    if (stray.size) added.push(name);
    else repeated.push(name);
  }

  const report: VerbatimReport = {
    ok: false, dropped, moved, added, repeated, fields: boxProblems(blocks, owned, words, lines, fields), unknownFields: [],
  };
  report.ok = !dropped.length && !moved.length && !added.length && !repeated.length && !report.fields.length;
  return { report, owned };
}

/** Boxes the AI moved away from their printed words, used as the wrong kind, or given another option's value. */
function boxProblems(blocks: Block[], owned: Map<Block, SourceLine[]>, words: Map<Block, BlockWords>, lines: SourceLine[], fields: FormFieldInfo[]) {
  const problems: string[] = [];
  const spots = new Map<string, { line: SourceLine; item: SlotItem | TickItem }[]>();
  for (const line of lines) {
    for (const item of line.items) {
      if (item.kind !== 'text' && item.fieldName) spots.set(item.fieldName, [...(spots.get(item.fieldName) ?? []), { line, item }]);
    }
  }
  const position = new Map(lines.map((line, index) => [line.id, index]));
  /** The lines, and lines with no printed words right next to them (a second writing line). */
  const near = (ids: Iterable<string>) => {
    const out = new Set(ids);
    for (const id of [...out]) {
      for (const step of [-1, 1]) {
        for (let index = position.get(id)! + step; lines[index] && !lines[index].text.trim(); index += step) out.add(lines[index].id);
      }
    }
    return out;
  };
  const quote = (text: string) => `"${text.length > 60 ? `${text.slice(0, 57)}…` : text}"`;

  // What the page itself says each option is, from the automatic reading.
  const automatic = allBlocks(classify(lines));
  const radioValue = new Map<string, Map<string, Set<string>>>();
  const tickLabel = new Map<string, string>();
  for (const block of automatic) {
    if (block.type !== 'choice') continue;
    for (const option of block.options) {
      const label = normalizeText(option.label);
      if (block.multiple && option.fieldName) tickLabel.set(option.fieldName, label);
      if (!block.multiple && block.fieldName && option.value) {
        const values = radioValue.get(block.fieldName) ?? new Map<string, Set<string>>();
        values.set(label, new Set([...(values.get(label) ?? []), option.value]));
        radioValue.set(block.fieldName, values);
      }
    }
  }
  const labelled = new Map<string, string[]>();
  for (const [name, label] of tickLabel) labelled.set(label, [...(labelled.get(label) ?? []), name]);

  let before: SourceLine | undefined;
  for (const block of blocks) {
    const held = owned.get(block)!;
    for (const use of fieldUses(block)) {
      const where = spots.get(use.fieldName) ?? [];
      if (!where.length) {
        problems.push(`${quote(use.fieldName)} is not a box on any line of the form.`);
        continue;
      }
      const actual = where.map(spot => boxKind(spot.item));
      if (actual.some(kind => kind !== use.kind)) {
        problems.push(`${quote(use.fieldName)} is used as ${BOX_WORDS[use.kind]}, but it is ${actual[0] ? BOX_WORDS[actual[0]] : 'a printed box'}.`);
        continue;
      }
      const own = use.piece >= 0 && normalizeText(use.label) ? words.get(block)!.linesIn(use.piece) : [];
      const anchor = own.length ? own : [...held.map(line => line.id), ...(before ? [before.id] : [])];
      const allowed = near(anchor);
      // Every button of a pick-one group belongs to the question; a box with several places needs only one of them here.
      const fits = use.kind === 'radio' ? where.every(spot => allowed.has(spot.line.id)) : where.some(spot => allowed.has(spot.line.id));
      if (!fits) {
        const printed = where.find(spot => !allowed.has(spot.line.id))!.line.text;
        problems.push(`${quote(use.fieldName)} sits by ${printed ? quote(printed) : 'a line with no words'} on the page, not by ${quote(use.label || blockTexts(block).find(Boolean) || 'this block')}.`);
      }
    }
    if (block.type === 'choice' && !block.multiple && block.fieldName) {
      const options = fields.find(field => field.name === block.fieldName)?.options ?? [];
      const page = radioValue.get(block.fieldName);
      for (const option of block.options) {
        const value = option.value ?? option.label;
        if (options.length && !options.includes(value)) {
          problems.push(`${quote(option.label)} picks ${quote(value)}, which ${quote(block.fieldName)} does not have.`);
          continue;
        }
        const printed = page?.get(normalizeText(option.label));
        if (printed && !printed.has(value)) {
          problems.push(`${quote(option.label)} picks ${quote(value)}, but on the page that button picks ${[...printed].map(quote).join(' or ')}.`);
        }
      }
    }
    if (block.type === 'choice' && block.multiple) {
      for (const option of block.options) {
        if (!option.fieldName) continue;
        const others = labelled.get(normalizeText(option.label)) ?? [];
        const printed = tickLabel.get(option.fieldName);
        if (others.length && !others.includes(option.fieldName) && printed !== undefined && printed !== normalizeText(option.label)) {
          problems.push(`${quote(option.label)} uses the box printed beside ${quote(printed)}.`);
        }
      }
    }
    if (held.length) before = held.at(-1);
  }
  // Every box the automatic version keeps stays a box: a result that loses one would lose its answers too.
  const used = new Set(blocks.flatMap(blockFieldNames));
  const lost = [...new Set(automatic.flatMap(blockFieldNames))].filter(name => spots.has(name) && !used.has(name));
  if (lost.length) problems.push(`${lost.length === 1 ? 'A box is' : `${lost.length} boxes are`} left out: ${lost.slice(0, 6).map(quote).join(', ')}${lost.length > 6 ? '…' : ''}.`);
  return problems;
}

/** Sets every block's source line ids from its words (see align). */
export function assignSourceIds(form: RebuiltForm, lines: SourceLine[], fields: FormFieldInfo[] = []) {
  for (const [block, held] of inspect(form, lines, fields).owned) block.sourceIds = held.map(line => line.id);
}

/** Whether the AI's result keeps every original line word for word, in order, with its boxes (see inspect). */
export function verbatimCheck(form: RebuiltForm, lines: SourceLine[], fields: FormFieldInfo[] = []): VerbatimReport {
  return inspect(form, lines, fields).report;
}
