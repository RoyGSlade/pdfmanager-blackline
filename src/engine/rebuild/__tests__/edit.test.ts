import { describe, expect, it } from 'vitest';
import { coverage } from '../coverage';
import {
  canMerge, convertBlock, deleteBlock, mergeWithNext, moveBlock, restoreLines, splitBlock, startSectionAt, toTwoColumnTable,
} from '../edit';
import { allBlocks, countSlots } from '../model';
import { LONG_1, LONG_2, build, page, radio, run, textBox } from './helpers';

function sample() {
  return build([page([
    run('SAMPLE FORM', 72, 740, 16),
    run(LONG_1, 72, 700),
    run(LONG_2, 72, 688),
    run('First name', 72, 640),
    run('Last name', 72, 620),
    run('Are you over 18?', 72, 560), run('Yes', 213, 560), run('No', 263, 560),
  ])], [textBox('First', 160, 640, 300), textBox('Last', 160, 620, 300), radio('Adult', [['Yes', 200], ['No', 250]], 560)]);
}

const ids = (form: ReturnType<typeof sample>['form']) => allBlocks(form).map(block => block.type);

describe('editing the structure', () => {
  it('merges two fields into one field table and splits them back, keeping coverage', () => {
    const { form, lines } = sample();
    const fields = allBlocks(form).filter(block => block.type === 'field' || block.type === 'kvTable');
    // The two stacked fields were already found as one table; split it, then merge again.
    expect(fields).toHaveLength(1);
    const split = splitBlock(form, fields[0].id, lines);
    expect(ids(split)).toEqual(['heading', 'paragraph', 'field', 'field', 'choice']);
    const first = allBlocks(split)[2];
    const merged = mergeWithNext(split, first.id);
    expect(ids(merged)).toEqual(['heading', 'paragraph', 'kvTable', 'choice']);
    expect(countSlots(merged)).toBe(countSlots(form));
    expect(coverage(merged, lines).ok).toBe(true);
  });

  it('refuses a merge that would lose a question\'s options', () => {
    const { form } = sample();
    const blocks = allBlocks(form);
    const table = blocks.find(block => block.type === 'kvTable')!;
    const choice = blocks.find(block => block.type === 'choice')!;
    expect(canMerge(table, choice)).toBe(false);
    expect(mergeWithNext(form, table.id)).toBe(form);
    // A heading and its paragraph can be one block of text.
    expect(canMerge(blocks[0], blocks[1])).toBe(true);
  });

  it('notices a deleted block and puts its lines back', () => {
    const { form, lines } = sample();
    const paragraph = allBlocks(form).find(block => block.type === 'paragraph')!;
    const without = deleteBlock(form, paragraph.id);
    const report = coverage(without, lines);
    expect(report.missing.map(line => line.id)).toEqual(['p1-2', 'p1-3']);
    const restored = restoreLines(without, report.missing, lines);
    expect(coverage(restored, lines)).toMatchObject({ missing: [], duplicated: [] });
    expect(ids(restored)).toEqual(['heading', 'paragraph', 'paragraph', 'kvTable', 'choice']);
  });

  it('moves blocks, starts sections and makes two-column tables', () => {
    const { form, lines } = sample();
    const [heading, paragraph, table] = allBlocks(form);
    expect(ids(moveBlock(form, paragraph.id, -1))).toEqual(['paragraph', 'heading', 'kvTable', 'choice']);
    const sectioned = startSectionAt(form, table.id);
    expect(sectioned.sections.map(section => section.blocks.length)).toEqual([2, 2]);
    const split = splitBlock(form, table.id, lines);
    const wide = toTwoColumnTable(split, allBlocks(split)[2].id);
    expect(ids(wide)).toEqual(['heading', 'paragraph', 'kvTable', 'choice']);
    expect(allBlocks(wide)[2]).toMatchObject({ columns: 2, rows: [{ label: 'First name' }, { label: 'Last name' }] });
    expect(heading.type).toBe('heading');
  });

  it('changes a block\'s type and keeps its words and boxes', () => {
    const { form } = sample();
    const table = allBlocks(form).find(block => block.type === 'kvTable')!;
    const asTable = convertBlock(table, 'table');
    expect(asTable).toMatchObject({ type: 'table', headers: ['First name', 'Last name'], sourceIds: table.sourceIds });
    expect(asTable.type === 'table' && asTable.rows[0].map(cell => cell.fieldName)).toEqual(['First', 'Last']);
    const asText = convertBlock(table, 'paragraph');
    expect(asText).toMatchObject({ type: 'paragraph', text: 'First name Last name' });
  });
});
