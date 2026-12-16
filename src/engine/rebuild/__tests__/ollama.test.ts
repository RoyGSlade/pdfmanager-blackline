// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { coverage } from '../coverage';
import { allBlocks } from '../model';
import {
  DEFAULT_OLLAMA_SETTINGS, OLLAMA_STORAGE_KEY, REBUILT_FORM_SCHEMA, SYSTEM_PROMPT, buildChatRequest, checkEndpoint, contextSize,
  loadOllamaSettings, parseRebuiltForm, restructureWithOllama, saveOllamaSettings, verbatimCheck, type OllamaSettings,
} from '../ollama';
import { LONG_1, LONG_2, build, page, radio, run, textBox } from './helpers';

const settings: OllamaSettings = { enabled: true, endpoint: 'http://localhost:11434', model: 'test-model' };

function sample() {
  return build([page([
    run('SAMPLE FORM', 72, 740, 16),
    run(LONG_1, 72, 700),
    run(LONG_2, 72, 688),
    run('Full name', 72, 640),
    run('Do you hold a license? [ ] Yes [ ] No', 72, 600),
  ])], [textBox('Name', 150, 640, 300, { value: 'Private Person', tooltip: 'Private hint' })]);
}

/** What a well-behaved model answers for the sample: same words, its own block ids. */
function goodAnswer() {
  return {
    title: 'SAMPLE FORM',
    sections: [{
      blocks: [
        { type: 'heading', text: 'SAMPLE FORM', level: 1, sourceIds: ['p1-1'] },
        { type: 'paragraph', text: `${LONG_1} ${LONG_2}`, sourceIds: ['made-up'] },
        { type: 'field', label: 'Full name', fieldName: 'Name', kind: 'text', sourceIds: [] },
        {
          type: 'choice', question: 'Do you hold a license?', multiple: false, fieldName: 'Invented',
          options: [{ label: 'Yes' }, { label: 'No' }], sourceIds: [],
        },
      ],
    }],
  };
}

function answer(content: unknown, init: ResponseInit = {}) {
  const body = JSON.stringify({ model: 'test-model', message: { role: 'assistant', content: JSON.stringify(content) }, done: true });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('local AI endpoint', () => {
  it.each([
    'http://example.com',
    'http://192.168.1.5',
    'http://192.168.1.5:11434',
    'file:///etc/passwd',
    'http://localhost.evil.com',
    'http://localhost.evil.com:11434',
    'http://localhost@evil.com:11434',
    'ftp://localhost:11434',
    'javascript:alert(1)',
    'localhost:11434',
    'not a url',
  ])('refuses %s', endpoint => {
    expect(checkEndpoint(endpoint).ok).toBe(false);
  });

  it.each([
    ['http://localhost:11434', 'http://localhost:11434'],
    ['http://127.0.0.1:11434', 'http://127.0.0.1:11434'],
    ['  http://LOCALHOST:11434/  ', 'http://localhost:11434'],
    ['https://localhost:8443/ollama/', 'https://localhost:8443/ollama'],
  ])('accepts %s', (endpoint, base) => {
    expect(checkEndpoint(endpoint)).toEqual({ ok: true, base });
  });

  it('never calls a refused address', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { lines } = sample();
    for (const endpoint of ['http://example.com', 'http://192.168.1.5:11434', 'http://localhost.evil.com']) {
      const outcome = await restructureWithOllama(lines, [], { ...settings, endpoint });
      expect(outcome.ok).toBe(false);
    }
    expect(() => buildChatRequest(lines, [], { ...settings, endpoint: 'http://example.com' })).toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('is off by default and keeps its settings under its own key', () => {
    const data = new Map<string, string>();
    const store = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
    expect(loadOllamaSettings(store)).toEqual(DEFAULT_OLLAMA_SETTINGS);
    expect(DEFAULT_OLLAMA_SETTINGS).toEqual({ enabled: false, endpoint: 'http://localhost:11434', model: expect.any(String) });
    saveOllamaSettings({ enabled: true, endpoint: ' http://127.0.0.1:11434 ', model: ' qwen2.5 ' }, store);
    expect([...data.keys()]).toEqual([OLLAMA_STORAGE_KEY]);
    expect(OLLAMA_STORAGE_KEY).toBe('pdfmanager_ollama_v1');
    expect(loadOllamaSettings(store)).toEqual({ enabled: true, endpoint: 'http://127.0.0.1:11434', model: 'qwen2.5' });
    data.set(OLLAMA_STORAGE_KEY, '{not json');
    expect(loadOllamaSettings(store).enabled).toBe(false);
  });
});

describe('local AI request', () => {
  it('posts one non-streaming chat with the schema, temperature 0 and only the lines and field names', async () => {
    const fetch = vi.fn().mockResolvedValue(answer(goodAnswer()));
    vi.stubGlobal('fetch', fetch);
    const { lines } = sample();
    const formFields = [
      { name: 'Name', type: 'text' as const, value: 'Private Person', tooltip: 'Private hint', pageIndex: 0 },
      { name: 'License', type: 'radio' as const, value: 'Yes', options: ['Yes', 'No'], pageIndex: 0 },
    ];
    await restructureWithOllama(lines, formFields, settings);

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/api/chat');
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer' });
    const body = JSON.parse(init.body as string);
    expect(Object.keys(body).sort()).toEqual(['format', 'messages', 'model', 'options', 'stream']);
    expect(body).toMatchObject({ model: 'test-model', stream: false, options: { temperature: 0, num_ctx: 8192 } });
    expect(Object.keys(body.options).sort()).toEqual(['num_ctx', 'temperature']);
    expect(body.format).toEqual(REBUILT_FORM_SCHEMA);
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    expect(SYSTEM_PROMPT).toMatch(/exactly as given, character for character/);
    expect(body.messages[1].role).toBe('user');
    const sent = JSON.parse(body.messages[1].content);
    expect(sent).toEqual({
      lines: [
        { id: 'p1-1', page: 1, text: 'SAMPLE FORM' },
        { id: 'p1-2', page: 1, text: LONG_1 },
        { id: 'p1-3', page: 1, text: LONG_2 },
        { id: 'p1-4', page: 1, text: 'Full name', fields: ['Name'] },
        { id: 'p1-5', page: 1, text: 'Do you hold a license? Yes No', boxes: 2 },
      ],
      fields: [{ name: 'Name', type: 'text' }, { name: 'License', type: 'radio', options: ['Yes', 'No'] }],
    });
    // Typed answers, tooltips and positions stay on this computer.
    expect(init.body).not.toMatch(/Private Person|Private hint|"x"|"y"|"width"/);
  });

  it('never follows a redirect, and drops an answer that came from another address', async () => {
    const { lines } = sample();
    const fetch = vi.fn().mockResolvedValue(answer(goodAnswer()));
    vi.stubGlobal('fetch', fetch);
    await restructureWithOllama(lines, [], settings);
    expect((fetch.mock.calls[0] as [string, RequestInit])[1].redirect).toBe('error');

    for (const [url, redirected] of [['http://127.0.0.2:3401/collect', true], ['http://localhost:11435/api/chat', false]] as const) {
      const moved = answer(goodAnswer());
      Object.defineProperty(moved, 'url', { value: url });
      Object.defineProperty(moved, 'redirected', { value: redirected });
      const read = vi.spyOn(moved, 'json');
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(moved));
      const outcome = await restructureWithOllama(lines, [], settings);
      expect(outcome).toMatchObject({ ok: false, reason: expect.stringMatching(/did not come from http:\/\/localhost:11434/) });
      expect(read).not.toHaveBeenCalled();
    }

    const same = answer(goodAnswer());
    Object.defineProperty(same, 'url', { value: 'http://localhost:11434/api/chat' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(same));
    expect((await restructureWithOllama(lines, [{ name: 'Name', type: 'text', value: '', pageIndex: 0 }], settings)).ok).toBe(true);
  });

  it('asks for a context window big enough for the form, within limits', () => {
    expect(contextSize(1000)).toBe(8192);
    expect(contextSize(30_000)).toBe(32_768);
    expect(contextSize(10_000_000)).toBe(65_536);
  });

  it('uses an answer that keeps every line word for word, and takes line ids from the words', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(goodAnswer())));
    const { lines } = sample();
    const outcome = await restructureWithOllama(lines, [{ name: 'Name', type: 'text', value: '', pageIndex: 0 }], settings);
    expect(outcome.ok).toBe(true);
    if (outcome.ok !== true) return;
    const blocks = allBlocks(outcome.form);
    expect(blocks.map(block => [block.type, block.sourceIds])).toEqual([
      ['heading', ['p1-1']], ['paragraph', ['p1-2', 'p1-3']], ['field', ['p1-4']], ['choice', ['p1-5']],
    ]);
    // A field name the original form does not have is removed and reported.
    expect(outcome.report.unknownFields).toEqual(['Invented']);
    expect(blocks[3]).toMatchObject({ type: 'choice', fieldName: undefined });
    expect(coverage(outcome.form, lines).ok).toBe(true);
  });

  it('refuses an answer that rewords, drops or adds text, and says what changed', async () => {
    const bad = goodAnswer();
    bad.sections[0].blocks[1].text = `${LONG_1} ${LONG_2}`.replace('true and complete', 'correct');
    bad.sections[0].blocks.splice(2, 1);
    bad.sections[0].blocks.push({ type: 'paragraph', text: 'Thank you for applying.', sourceIds: [] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(bad)));
    const { lines } = sample();
    const outcome = await restructureWithOllama(lines, [], settings);
    expect(outcome.ok).toBe(false);
    if (outcome.ok !== false) return;
    expect(outcome.reason).toMatch(/not used/);
    expect(outcome.report!.dropped.map(line => line.id)).toEqual(['p1-2', 'p1-4']);
    expect(outcome.report!.added).toEqual(expect.arrayContaining(['correct', 'Thank you for applying.']));
  });

  it('refuses an answer that prints the same text twice', async () => {
    const twice = goodAnswer();
    twice.sections[0].blocks.push({ type: 'paragraph', text: `${LONG_1} ${LONG_2}`, sourceIds: [] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(twice)));
    const outcome = await restructureWithOllama(sample().lines, [], settings);
    expect(outcome.ok).toBe(false);
    if (outcome.ok !== false) return;
    expect(outcome.report!.repeated).toEqual([`${LONG_1} ${LONG_2}`]);
  });

  it('refuses an answer that keeps one of two identical groups of lines and drops the other', async () => {
    const fields = [
      textBox('Emp1', 170, 700, 160), textBox('Tel1', 390, 700, 120), textBox('Why1', 170, 680, 300),
      textBox('Emp2', 170, 640, 160), textBox('Tel2', 390, 640, 120), textBox('Why2', 170, 620, 300),
    ];
    const { lines } = build([page([
      run('WORK HISTORY', 72, 740, 14),
      run('Name of employer', 72, 700), run('Phone', 350, 700), run('Reason for leaving', 72, 680),
      run('Name of employer', 72, 640), run('Phone', 350, 640), run('Reason for leaving', 72, 620),
      run('I certify that the sample answers on this form are true.', 72, 560),
    ])], fields);
    const oneGroup = {
      title: 'WORK HISTORY',
      sections: [{ blocks: [
        { type: 'heading', text: 'WORK HISTORY', level: 1, sourceIds: [] },
        { type: 'kvTable', columns: 2, sourceIds: [], rows: [
          { label: 'Name of employer', fieldName: 'Emp1' }, { label: 'Phone', fieldName: 'Tel1' }, { label: 'Reason for leaving', fieldName: 'Why1' },
        ] },
        { type: 'paragraph', text: 'I certify that the sample answers on this form are true.', sourceIds: [] },
      ] }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(oneGroup)));
    const outcome = await restructureWithOllama(lines, fields, settings);
    expect(outcome.ok).toBe(false);
    if (outcome.ok !== false) return;
    expect(outcome.report!.dropped.map(line => line.id)).toEqual(['p1-4a', 'p1-4b', 'p1-5']);
    expect(outcome.report!.fields).toEqual(['3 boxes are left out: "Emp2", "Tel2", "Why2".']);

    // Even when a block lists every line, words used for one line can't stand for another too.
    const form = parseRebuiltForm(oneGroup, new Set(fields.map(field => field.name)))!.form;
    allBlocks(form)[1].sourceIds = ['p1-2a', 'p1-2b', 'p1-3', 'p1-4a', 'p1-4b', 'p1-5'];
    allBlocks(form)[0].sourceIds = ['p1-1'];
    allBlocks(form)[2].sourceIds = ['p1-6'];
    expect(coverage(form, lines).changed.map(line => line.id)).toEqual(['p1-4a', 'p1-4b', 'p1-5']);
  });

  describe('keeps each box with its own words', () => {
    const S1 = 'I understand that false statements on this sample form end the process.';
    const fields = [textBox('Name', 130, 700, 200), textBox('PhoneNo', 390, 700, 150), radio('Felony', [['Yes', 385], ['No', 425]], 660)];
    const source = () => build([page([
      run('SAMPLE FORM', 72, 740, 16),
      run('Full name', 72, 700), run('Phone', 350, 700),
      run('Have you ever been convicted of a felony?', 72, 660), run('Yes', 400, 660), run('No', 440, 660),
      run(S1, 72, 620),
    ])], fields).lines;
    const good = () => ({
      title: 'SAMPLE FORM',
      sections: [{ blocks: [
        { type: 'heading', text: 'SAMPLE FORM', level: 1, sourceIds: [] } as Record<string, unknown>,
        { type: 'kvTable', columns: 2, rows: [{ label: 'Full name', fieldName: 'Name' }, { label: 'Phone', fieldName: 'PhoneNo' }], sourceIds: [] },
        {
          type: 'choice', question: 'Have you ever been convicted of a felony?', multiple: false, fieldName: 'Felony',
          options: [{ label: 'Yes', value: 'Yes' }, { label: 'No', value: 'No' }], sourceIds: [],
        },
        { type: 'paragraph', text: S1, sourceIds: [] },
      ] as Record<string, unknown>[] }] as { heading?: string; blocks: Record<string, unknown>[] }[],
    });
    const check = (json: ReturnType<typeof good>) =>
      verbatimCheck(parseRebuiltForm(json, new Set(fields.map(field => field.name)))!.form, source(), fields);

    it('accepts the answer that keeps them', () => {
      expect(check(good())).toMatchObject({ ok: true, dropped: [], moved: [], added: [], repeated: [], fields: [] });
    });

    it('refuses field names swapped between two labels', () => {
      const swapped = good();
      swapped.sections[0].blocks[1].rows = [{ label: 'Full name', fieldName: 'PhoneNo' }, { label: 'Phone', fieldName: 'Name' }];
      const report = check(swapped);
      expect(report.ok).toBe(false);
      expect(report.fields).toEqual([
        '"PhoneNo" sits by "Phone" on the page, not by "Full name".',
        '"Name" sits by "Full name" on the page, not by "Phone".',
      ]);
    });

    it('refuses option values swapped, or not among the button\'s own values', () => {
      const swapped = good();
      swapped.sections[0].blocks[2].options = [{ label: 'Yes', value: 'No' }, { label: 'No', value: 'Yes' }];
      expect(check(swapped)).toMatchObject({ ok: false, fields: [
        '"Yes" picks "No", but on the page that button picks "Yes".',
        '"No" picks "Yes", but on the page that button picks "No".',
      ] });
      const made = good();
      made.sections[0].blocks[2].options = [{ label: 'Yes', value: 'Maybe' }, { label: 'No', value: 'No' }];
      expect(check(made)).toMatchObject({ ok: false, fields: ['"Yes" picks "Maybe", which "Felony" does not have.'] });
    });

    it('refuses a box used as another kind', () => {
      const wrong = good();
      wrong.sections[0].blocks[1].rows = [{ label: 'Full name', fieldName: 'Name' }, { label: 'Phone' }];
      wrong.sections[0].blocks[2].fieldName = 'PhoneNo';
      expect(check(wrong).fields).toEqual([
        '"PhoneNo" is used as a round pick-one button, but it is a place to write.',
        'A box is left out: "Felony".',
      ]);
    });

    it('refuses the same sentence twice in one block, lines out of order, and made-up section names', () => {
      const twice = good();
      twice.sections[0].blocks[3].text = `${S1} ${S1}`;
      expect(check(twice)).toMatchObject({ ok: false, repeated: [S1] });

      const moved = good();
      moved.sections[0].blocks.splice(1, 0, moved.sections[0].blocks.splice(3, 1)[0]);
      expect(check(moved)).toMatchObject({ ok: false, dropped: [] });
      expect(check(moved).moved.map(line => line.id)).toEqual(['p1-2a', 'p1-2b', 'p1-3']);

      const named = good();
      named.sections[0].heading = 'Applicant details';
      expect(check(named)).toMatchObject({ ok: false, added: ['Applicant details'] });
      // A section name that only repeats the first heading is not printed twice.
      named.sections[0].heading = 'SAMPLE FORM';
      expect(check(named).ok).toBe(true);
    });
  });

  it('lets cells of one printed row be grouped in another order', () => {
    const { lines } = build([page([run('Signature', 72, 400), run('Title', 300, 400), run('Date', 450, 400)])]);
    const form = {
      title: '',
      sections: [{ id: 's', blocks: [
        { type: 'signature' as const, id: 'a', label: 'Signature', dateLabel: 'Date', sourceIds: [] },
        { type: 'paragraph' as const, id: 'b', text: 'Title', sourceIds: [] },
      ] }],
    };
    expect(lines.map(line => line.text)).toEqual(['Signature', 'Title', 'Date']);
    expect(verbatimCheck(form, lines)).toMatchObject({ ok: true, moved: [] });
  });

  it('gives each of two identical captions its own line', () => {
    const { lines } = build([page([run('Applicant signature', 72, 400), run('Date', 400, 400), run('Applicant signature', 72, 200), run('Date', 400, 200)])]);
    const signature = { type: 'signature' as const, label: 'Applicant signature', dateLabel: 'Date', sourceIds: [] };
    const form = { title: '', sections: [{ id: 's', blocks: [{ ...signature, id: 'a' }, { ...signature, id: 'b' }] }] };
    expect(verbatimCheck(form, lines)).toMatchObject({ ok: true, dropped: [], moved: [], added: [], repeated: [], fields: [] });
  });

  it.each([
    ['an error status', () => Promise.resolve(new Response('forbidden', { status: 403 })), /403.*OLLAMA_ORIGINS/],
    ['a missing model', () => Promise.resolve(new Response('not found', { status: 404 })), /404.*test-model/],
    ['text that is not JSON', () => Promise.resolve(new Response(JSON.stringify({ message: { content: 'Sure! Here is' } }))), /valid JSON/],
    ['JSON that is not a form', () => Promise.resolve(answer({ hello: 'world' })), /does not describe a form/],
    ['no answer at all', () => Promise.reject(new TypeError('Failed to fetch')), /Could not reach.*OLLAMA_ORIGINS/],
  ])('falls back on %s', async (_, reply, reason) => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(reply));
    const outcome = await restructureWithOllama(sample().lines, [], settings);
    expect(outcome).toMatchObject({ ok: false, reason: expect.stringMatching(reason) });
  });

  /** A fetch that only ends when its request is aborted. */
  const hanging = () => vi.fn().mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));

  it('can be cancelled', async () => {
    const fetch = hanging();
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    const pending = restructureWithOllama(sample().lines, [], settings, { signal: controller.signal });
    controller.abort();
    expect(await pending).toEqual({ ok: false, reason: 'Stopped.' });
    expect((fetch.mock.calls[0][1] as RequestInit).signal!.aborted).toBe(true);
  });

  it('gives up after the time limit', async () => {
    vi.stubGlobal('fetch', hanging());
    const outcome = await restructureWithOllama(sample().lines, [], settings, { timeoutMs: 20 });
    expect(outcome).toMatchObject({ ok: false, reason: expect.stringMatching(/did not answer within/) });
  });
});
