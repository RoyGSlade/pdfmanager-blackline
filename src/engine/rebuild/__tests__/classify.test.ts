import { describe, expect, it } from 'vitest';
import type { FormFieldInfo } from '../../../types';
import { coverage } from '../coverage';
import { deleteBlock } from '../edit';
import { countSlots } from '../model';
import { LONG_1, LONG_2, LONG_3, build, checkbox, only, page, radio, run, textBox, types } from './helpers';

describe('extracting lines', () => {
  it('groups runs by baseline with a tolerance relative to the font size, top to bottom', () => {
    const { lines } = build([page([
      run('second line', 72, 680),
      run('First', 72, 700),
      run('line', 101, 701.5),
      run('Large', 72, 650, 20),
      run('type', 135, 646, 20),
    ])]);
    expect(lines.map(line => line.text)).toEqual(['First line', 'second line', 'Large type']);
    expect(lines.map(line => line.id)).toEqual(['p1-1', 'p1-2', 'p1-3']);
  });

  it('splits a printed line into cells on wide gaps and after each answer', () => {
    const { lines } = build([page([run('Name', 72, 600), run('City', 330, 600), run('School', 72, 560), run('Major', 300, 560)])],
      [textBox('Name', 110, 600, 200), textBox('City', 360, 600, 180)]);
    expect(lines.map(line => [line.id, line.text])).toEqual([
      ['p1-1a', 'Name'], ['p1-1b', 'City'], ['p1-2a', 'School'], ['p1-2b', 'Major'],
    ]);
    expect(lines[0].items.find(item => item.kind === 'slot')).toMatchObject({ fieldName: 'Name', place: 'on' });
  });

  it('keeps a box that sits level with every other line on a page with no printed text', () => {
    const tall: FormFieldInfo = {
      name: 'Notes', type: 'text', value: '', pageIndex: 0,
      widgets: [{ pageIndex: 0, rect: { x: 350, y: 440, width: 200, height: 120 } }],
    };
    const { lines, blocks } = build([page([])], [textBox('First', 72, 500, 100), textBox('Second', 200, 500, 100), tall]);
    const names = lines.flatMap(line => line.items.flatMap(item => item.kind === 'slot' ? [item.fieldName] : []));
    expect(names.sort()).toEqual(['First', 'Notes', 'Second']);
    expect(new Set(lines.map(line => line.id)).size).toBe(lines.length);
    expect(blocks.length).toBeGreaterThan(0);
  });
});

describe('classifying', () => {
  it('finds a heading and joins wrapped lines into one paragraph', () => {
    const { form, blocks } = build([page([
      run('EMPLOYMENT APPLICATION', 190, 740, 16),
      run(LONG_1, 72, 700),
      run(LONG_2, 72, 688),
      run(LONG_3, 72, 676),
      run('1. The first numbered rule on this sample form is long enough to need most of a line.', 72, 640),
      run('2. The second numbered rule starts a paragraph of its own, even though it is close.', 72, 628),
    ])]);
    expect(types(form)).toEqual(['heading', 'paragraph', 'paragraph', 'paragraph']);
    expect(form.title).toBe('EMPLOYMENT APPLICATION');
    expect(only(blocks, 'heading')[0].level).toBe(1);
    expect(only(blocks, 'paragraph')[0].text).toBe(`${LONG_1} ${LONG_2} ${LONG_3}`);
    expect(only(blocks, 'paragraph')[0].sourceIds).toEqual(['p1-2', 'p1-3', 'p1-4']);
  });

  it('treats a short all-caps line as a heading and starts a section there', () => {
    const { form } = build([page([run('PERSONAL DATA', 72, 700), run(LONG_1, 72, 680), run('WORK HISTORY', 72, 640), run(LONG_2, 72, 620)])]);
    expect(types(form)).toEqual(['heading', 'paragraph', 'heading', 'paragraph']);
    expect(form.sections).toHaveLength(2);
  });

  it('makes a field from a label and one box, guessing the kind', () => {
    const { blocks } = build([page([run('Date of birth', 72, 600)])], [textBox('DOB', 150, 600, 150)]);
    expect(blocks).toEqual([expect.objectContaining({ type: 'field', label: 'Date of birth', fieldName: 'DOB', kind: 'date' })]);
  });

  it('makes a one-column field table from stacked label and box lines', () => {
    const { blocks } = build([page([run('First name', 72, 600), run('Last name', 72, 580), run('Email address', 72, 560)])],
      [textBox('First', 160, 600, 300), textBox('Last', 160, 580, 300), textBox('Email', 160, 560, 300)]);
    expect(blocks).toHaveLength(1);
    const [table] = only(blocks, 'kvTable');
    expect(table.columns).toBe(1);
    expect(table.rows.map(row => [row.label, row.fieldName, row.kind])).toEqual([
      ['First name', 'First', 'text'], ['Last name', 'Last', 'text'], ['Email address', 'Email', 'email'],
    ]);
  });

  it('makes a two-column field table when pairs share a line', () => {
    const { blocks } = build([page([run('City', 72, 600), run('State', 330, 600), run('Phone', 72, 580), run('Fax', 330, 580)])],
      [textBox('City', 110, 600, 190), textBox('State', 370, 600, 170), textBox('Phone', 110, 580, 190), textBox('Fax', 370, 580, 170)]);
    const [table] = only(blocks, 'kvTable');
    expect(table.columns).toBe(2);
    expect(table.rows.map(row => row.label)).toEqual(['City', 'State', 'Phone', 'Fax']);
    expect(table.rows.map(row => row.kind)).toEqual(['text', 'text', 'phone', 'phone']);
  });

  it('makes a single choice from a radio group', () => {
    const { blocks } = build([page([run('Are you over 18?', 72, 500), run('Yes', 213, 500), run('No', 263, 500)])],
      [radio('Over 18', [['Yes', 200], ['No', 250]], 500)]);
    expect(blocks).toEqual([expect.objectContaining({
      type: 'choice', question: 'Are you over 18?', multiple: false, fieldName: 'Over 18',
      options: [{ label: 'Yes', value: 'Yes' }, { label: 'No', value: 'No' }],
    })]);
  });

  it('makes a multiple choice from check boxes on two lines', () => {
    const { blocks } = build([page([run('Shifts you can work:', 72, 500), run('Days', 213, 500), run('Nights', 283, 500), run('Weekends', 213, 482)])],
      [checkbox('Days', 200, 500), checkbox('Nights', 270, 500), checkbox('Weekends', 200, 482)]);
    expect(blocks).toHaveLength(1);
    const [choice] = only(blocks, 'choice');
    expect(choice.multiple).toBe(true);
    expect(choice.options).toEqual([
      { label: 'Days', fieldName: 'Days' }, { label: 'Nights', fieldName: 'Nights' }, { label: 'Weekends', fieldName: 'Weekends' },
    ]);
  });

  it('reads printed "[ ] Yes [ ] No" and bare "Yes No" as choices', () => {
    const { blocks } = build([page([
      run('Do you hold a license? [ ] Yes [ ] No', 72, 500),
      run('Have you served in the military? Yes No', 72, 470),
    ])]);
    const choices = only(blocks, 'choice');
    expect(choices.map(choice => [choice.question, choice.options.map(option => option.label), choice.multiple])).toEqual([
      ['Do you hold a license?', ['Yes', 'No'], false],
      ['Have you served in the military?', ['Yes', 'No'], false],
    ]);
  });

  it('pairs a signature line with its date', () => {
    const fields = [
      { name: 'Signature', type: 'text' as const, value: '', pageIndex: 0, widgets: [{ pageIndex: 0, rect: { x: 72, y: 210, width: 250, height: 18 } }] },
      { name: 'Signed on', type: 'text' as const, value: '', pageIndex: 0, widgets: [{ pageIndex: 0, rect: { x: 400, y: 210, width: 120, height: 14 } }] },
    ];
    const { blocks } = build([page([run('Applicant signature', 72, 200), run('Date', 400, 200)])], fields);
    expect(blocks).toEqual([expect.objectContaining({
      type: 'signature', label: 'Applicant signature', dateLabel: 'Date', fieldName: 'Signature', dateFieldName: 'Signed on',
    })]);
  });

  it('makes a table from column headings and rows of boxes under them', () => {
    const headers = [run('Employer', 72, 400), run('From', 260, 400), run('To', 340, 400), run('Position', 420, 400)];
    const fields = [380, 360].flatMap((y, row) => [
      textBox(`Employer ${row + 1}`, 72, y, 170), textBox(`From ${row + 1}`, 260, y, 70),
      textBox(`To ${row + 1}`, 340, y, 70), textBox(`Position ${row + 1}`, 420, y, 120),
    ]);
    const { blocks } = build([page(headers)], fields);
    const [table] = only(blocks, 'table');
    expect(table.headers).toEqual(['Employer', 'From', 'To', 'Position']);
    expect(table.rows.map(row => row.map(cell => cell.fieldName))).toEqual([
      ['Employer 1', 'From 1', 'To 1', 'Position 1'], ['Employer 2', 'From 2', 'To 2', 'Position 2'],
    ]);
  });

  it('infers places to write on a flat scan from underscores and ruled lines', () => {
    const { blocks, inferred } = build([page(
      [run('Name of applicant: ______________________', 72, 600), run('Comments', 72, 560)],
      [{ x1: 150, y1: 558, x2: 500, y2: 558, thickness: 0.8 }],
    )]);
    expect(inferred).toBe(true);
    const slots = blocks.flatMap(block => (block.type === 'field' ? [block] : block.type === 'kvTable' ? block.rows : []));
    expect(slots.map(slot => slot.label)).toEqual(['Name of applicant:', 'Comments']);
    expect(slots.every(slot => !slot.fieldName)).toBe(true);
  });

  it('keeps a numbered rule and its indented second line together', () => {
    const { blocks } = build([page([
      run('3. Any offence named in these sample rules that a court of this state has punished, or any', 107, 567, 12),
      run('similar offence in another place that was punished in the same way.', 124.6, 555.8, 12),
      run('4. A second sample rule that starts a new numbered item right below.', 107, 544.6, 12),
    ])]);
    expect(only(blocks, 'paragraph').map(block => block.sourceIds)).toEqual([['p1-1', 'p1-2'], ['p1-3']]);
  });

  it('finds a tick box the text layer split in two, with options printed before their boxes', () => {
    const { blocks, lines } = build([page([
      run('Were the dates above confirmed?', 60, 305, 11),
      run('YES [', 265, 305, 11), run(']', 300, 305, 11),
      run('NO [', 333, 305, 11), run(']', 363, 305, 11),
      run('Note any corrections.', 379, 305, 11),
    ])]);
    expect(lines.map(line => line.text)).toEqual(['Were the dates above confirmed?', 'YES NO', 'Note any corrections.']);
    expect(blocks.map(block => block.type)).toEqual(['choice', 'paragraph']);
    expect(only(blocks, 'choice')[0]).toMatchObject({
      question: 'Were the dates above confirmed?', multiple: false, options: [{ label: 'YES' }, { label: 'NO' }],
    });
    expect(only(blocks, 'paragraph')[0].text).toBe('Note any corrections.');
  });

  it('keeps a printed option whose box is missing with the next option, not dropping it', () => {
    const nights = run('Nights', 175, 600);
    const weekends = run('Weekends', 175 + nights.width + 18, 600);
    const { blocks, lines, form } = build([page([run('Shift: Days', 72, 600), nights, weekends])],
      [checkbox('Days', 140, 600), checkbox('Weekends', weekends.x + weekends.width + 4, 600)]);
    expect(only(blocks, 'choice')[0]).toMatchObject({
      question: 'Shift:', options: [{ label: 'Days', fieldName: 'Days' }, { label: 'Nights Weekends', fieldName: 'Weekends' }],
    });
    const report = coverage(form, lines);
    expect(report.changed).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('keeps printed blanks that no box covers on a fillable form, and no others', () => {
    const { blocks, inferred } = build([page([
      run('Full name: ______________________', 72, 600),
      run('Reviewed by ______________________', 72, 560),
    ])], [textBox('Name', 125, 600, 120)]);
    expect(inferred).toBe(false);
    const rows = blocks.flatMap(block => (block.type === 'field' ? [block] : block.type === 'kvTable' ? block.rows : []));
    expect(rows.map(row => [row.label, row.fieldName])).toEqual([['Full name:', 'Name'], ['Reviewed by', undefined]]);
  });

  it('makes a table of tick boxes with row names left of the first heading', () => {
    const header = [run('good', 265, 250, 11), run('needs work', 401, 250, 11)];
    const rows = [['1.', 'Punctuality', 238], ['2.', 'Teamwork', 227]].flatMap(([number, name, y]) => [
      run(number as string, 90, y as number), run(name as string, 125, y as number),
      run('[', 265, y as number), run(']', 276.5, y as number), run('[', 402, y as number), run(']', 413.5, y as number),
    ]);
    const { blocks, form } = build([page([run('Rate the volunteer on each point:', 90, 261, 11), ...header, ...rows])]);
    const [table] = only(blocks, 'table');
    expect(table.headers).toEqual(['', 'good', 'needs work']);
    expect(table.rows.map(row => row.map(cell => cell.text ?? (cell.tick ? 'tick' : 'write')))).toEqual([
      ['1. Punctuality', 'tick', 'tick'], ['2. Teamwork', 'tick', 'tick'],
    ]);
    expect(countSlots(form)).toBe(4);
  });

  it('pairs a signature with the date caption further along its row', () => {
    const { blocks } = build([page([run('Signature', 90, 164, 11), run('Title', 298, 164, 11), run('Date', 518, 164, 11)])]);
    expect(blocks.map(block => block.type)).toEqual(['signature', 'paragraph']);
    expect(blocks[0]).toMatchObject({ label: 'Signature', dateLabel: 'Date', sourceIds: ['p1-1a', 'p1-1c'] });
  });

  it('keeps one title: large type further down is a section heading', () => {
    const { form, blocks } = build([page([
      run('SAMPLE CLINIC', 200, 740, 16), run(LONG_1, 72, 700), run('Second part', 72, 600, 16), run(LONG_2, 72, 580),
    ])]);
    expect(form.title).toBe('SAMPLE CLINIC');
    expect(only(blocks, 'heading').map(block => block.level)).toEqual([1, 2]);
  });

  it('leaves repeated page headers out on purpose and says so', () => {
    const pages = [1, 2, 3, 4].map(number => page([run('Sample Clinic Intake', 400, 760), run(`Page ${number}`, 500, 40), run(`${LONG_1} ${number}`, 72, 600)]));
    const { form, lines } = build(pages);
    const report = coverage(form, lines);
    expect(report.ok).toBe(true);
    // The first copy of the running header stays; later copies and all page numbers are left out.
    expect(report.omitted.map(line => line.text)).toEqual([
      'Page 1', 'Sample Clinic Intake', 'Page 2', 'Sample Clinic Intake', 'Page 3', 'Sample Clinic Intake', 'Page 4',
    ]);
  });

  it('leaves out a page number printed under a letterhead block', () => {
    const { lines } = build([page([run('Front Office', 400, 700), run('PO Box 1', 400, 688), run('Page7', 510, 650), run(LONG_1, 72, 600)])]);
    expect(lines.filter(line => line.repeat).map(line => line.text)).toEqual(['Page7']);
  });
});

describe('coverage', () => {
  const sample = () => build([page([
    run('SAMPLE FORM', 72, 740, 16),
    run(LONG_1, 72, 700),
    run(LONG_2, 72, 688),
    run('Full name', 72, 640),
    run('Do you hold a license? [ ] Yes [ ] No', 72, 600),
  ])], [textBox('Name', 150, 640, 300)]);

  it('proves every source line is in exactly one block', () => {
    const { form, lines } = sample();
    const report = coverage(form, lines);
    expect(report).toMatchObject({ ok: true, total: 5, missing: [], duplicated: [], changed: [], missingFields: [] });
  });

  it('catches a dropped line', () => {
    const { form, lines, blocks } = sample();
    const field = only(blocks, 'field')[0];
    const report = coverage(deleteBlock(form, field.id), lines);
    expect(report.ok).toBe(false);
    expect(report.missing.map(line => line.text)).toEqual(['Full name']);
    expect(report.missingFields).toEqual(['Name']);
  });

  it('catches a duplicated line', () => {
    const { form, lines } = sample();
    const paragraph = only(form.sections[0].blocks, 'paragraph')[0];
    const twice = { ...form, sections: [{ ...form.sections[0], blocks: [...form.sections[0].blocks, { ...paragraph, id: 'copy' }] }] };
    const report = coverage(twice, lines);
    expect(report.ok).toBe(false);
    expect(report.duplicated.map(item => [item.line.text, item.count])).toEqual([[LONG_1, 2], [LONG_2, 2]]);
  });

  it('catches a line printed twice inside its own block, and words that stand for two lines', () => {
    const { form, lines } = sample();
    const doubled = {
      ...form,
      sections: form.sections.map(section => ({
        ...section,
        blocks: section.blocks.map(block => (block.type === 'paragraph' ? { ...block, text: `${block.text} ${LONG_2}` } : block)),
      })),
    };
    const twice = coverage(doubled, lines);
    expect(twice.ok).toBe(false);
    expect(twice.duplicated.map(item => [item.line.text, item.count])).toEqual([[LONG_2, 2]]);

    // Two lines with the same words claimed by one block that prints them once: one of them is not there.
    const { form: same, lines: pair } = build([page([run('Name of employer', 72, 700), run('Name of employer', 72, 640)])]);
    const both = { ...same, sections: [{ id: 's', blocks: [{ type: 'paragraph' as const, id: 'p', text: 'Name of employer', sourceIds: pair.map(line => line.id) }] }] };
    expect(coverage(both, pair).changed.map(line => line.id)).toEqual(['p1-2']);
  });

  it('notices when a line\'s words were edited away', () => {
    const { form, lines } = sample();
    const edited = {
      ...form,
      sections: form.sections.map(section => ({
        ...section,
        blocks: section.blocks.map(block => (block.type === 'paragraph' ? { ...block, text: block.text.replace('true and complete', 'correct') } : block)),
      })),
    };
    const report = coverage(edited, lines);
    expect(report.changed.map(line => line.id)).toEqual(['p1-2']);
  });
});
