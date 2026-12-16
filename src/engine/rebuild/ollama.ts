// Optional local AI (Ollama) that proposes a better structure. Off by
// default; only ever talks to this computer (localhost / 127.0.0.1), only
// when the user asks, and its answer is only used if it keeps every line of
// the original text word for word.
import type { FormFieldInfo } from '../../types';
import { containsLine, matchWords, wordsOf } from './coverage';
import type { SourceLine } from './extract';
import {
  BLOCK_TYPES, FIELD_KINDS, allBlocks, blockTexts, normalizeText, type Block, type ChoiceOption, type FieldKind,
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
  '2. Every line goes into exactly one block. List its id in that block\'s sourceIds. Keep the original order.',
  '3. Use only field names from the given field list, each at most once. Never invent field names. Leave fieldName out when no field fits.',
  '4. Do not add any words that are not in the input lines. Headings must be copied from input lines.',
  '5. Block types: heading (short title line), paragraph (instructions and legal text), field (one label and one answer),',
  'kvTable (several label/answer rows; columns 2 when pairs share a line), choice (a question with options; multiple true when any number may be ticked),',
  'signature (signature line with its date), table (column headers and rows of cells; a cell is printed text, a place to write, or tick true for a box to tick).',
  'A line\'s "fields" are the form fields printed on it, "boxes" counts its tick boxes, "blanks" its places to write that have no field.',
  '6. Output JSON only, matching the schema. No commentary.',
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
  /** Text in the result that is not in the original. */
  added: string[];
  /** Blocks whose text is already in another block: the same words twice. */
  repeated: string[];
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
    assignSourceIds(parsed.form, lines);
    const report = verbatimCheck(parsed.form, lines, fields);
    report.unknownFields = parsed.unknownFields;
    if (!report.ok) return { ok: false, reason: 'The local AI dropped, changed or repeated text, so its version was not used.', report };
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
    const heading = str(section.heading);
    return [{ id: `ais${sectionIndex + 1}`, ...(heading ? { heading } : {}), blocks }];
  });
  return { form: { title: str(root.title), sections }, unknownFields: [...unknown] };
}

/**
 * Which blocks hold which original lines, found from the words themselves
 * rather than the ids the AI wrote. Lines are taken in reading order, and
 * each block's words are used up as lines are matched, so two blocks with
 * the same words ("Signature", "Date") each get their own lines.
 */
function matchLines(blocks: Block[], lines: SourceLine[]): Map<Block, string[]> {
  const hays = blocks.map(block => wordsOf(blockTexts(block).join(' ')));
  const cursors = blocks.map(() => 0);
  const owned = new Map<Block, string[]>(blocks.map(block => [block, []]));
  const ring = (from: number) => [...blocks.keys()].slice(from).concat([...blocks.keys()].slice(0, from));
  let from = 0;
  for (const line of lines) {
    if (line.repeat || !line.text.trim()) continue;
    const needle = wordsOf(line.text);
    let hit = ring(from).find(index => matchWords(hays[index], needle, cursors[index]) >= 0);
    if (hit !== undefined) {
      cursors[hit] = matchWords(hays[hit], needle, cursors[hit]);
    } else {
      // The block has the words in another order than the page ("Date" before "Signature").
      hit = ring(from).find(index => matchWords(hays[index], needle) >= 0);
      if (hit === undefined) continue;
    }
    owned.get(blocks[hit])!.push(line.id);
    from = hit;
  }
  return owned;
}

/** Sets every block's source line ids from its words (see matchLines). */
export function assignSourceIds(form: RebuiltForm, lines: SourceLine[]) {
  for (const [block, ids] of matchLines(allBlocks(form), lines)) block.sourceIds = ids;
}

/**
 * The AI result must keep every original line word for word and may not add
 * words of its own: each piece of its text has to be found in the original
 * (a whole line, or a run of at least three words), and no block may only
 * repeat text that another block already holds.
 */
export function verbatimCheck(form: RebuiltForm, lines: SourceLine[], fields: FormFieldInfo[] = []): VerbatimReport {
  const blocks = allBlocks(form);
  const texts = blocks.map(block => normalizeText(blockTexts(block).join(' ')));
  const kept = lines.filter(line => !line.repeat && line.text.trim());
  const dropped = kept.filter(line => !texts.some(text => containsLine(text, line.text)));
  const owned = matchLines(blocks, lines);
  // A block that holds no line of its own although its words are on the page.
  const repeated = blocks.flatMap((block, index) => (texts[index] && !owned.get(block)!.length &&
    kept.some(line => containsLine(texts[index], line.text)) ? [texts[index]] : []));

  const sourceTexts = lines.filter(line => line.text.trim()).map(line => normalizeText(line.text));
  const joined = ` ${sourceTexts.join(' ')} `;
  const hyphenJoined = joined.replace(/(\p{L})- (?=\p{Ll})/gu, '$1-');
  const wholes = new Set(sourceTexts);
  for (const field of fields) for (const option of field.options ?? []) wholes.add(normalizeText(option));
  const found = (phrase: string) => joined.includes(` ${phrase} `) || hyphenJoined.includes(` ${phrase} `);

  const added: string[] = [];
  const strings = [...form.sections.map(section => section.heading ?? ''), ...blocks.flatMap(blockTexts)];
  for (const raw of strings) {
    const text = normalizeText(raw);
    if (!text || wholes.has(text) || found(text)) continue;
    const words = text.split(' ');
    let i = 0;
    let stray: string[] = [];
    const flush = () => {
      if (stray.length) added.push(stray.join(' '));
      stray = [];
    };
    while (i < words.length) {
      let j = i;
      while (j < words.length && found(words.slice(i, j + 1).join(' '))) j += 1;
      const run = words.slice(i, j).join(' ');
      if (j > i && (j - i >= 3 || wholes.has(run))) {
        flush();
        i = j;
      } else {
        stray.push(words[i]);
        i += 1;
      }
    }
    flush();
  }
  return { ok: !dropped.length && !added.length && !repeated.length, dropped, added, repeated, unknownFields: [] };
}
