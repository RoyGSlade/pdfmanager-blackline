import { describe, expect, it } from 'vitest';
import type { FormFieldInfo } from '../../../types';
import type { TextRun } from '../../formDoctor/layout';
import { measureText } from '../../formDoctor/measure';
import { describeFields } from '../labels';
import { looksLikeHeading } from '../rules';
import { proposeFill } from '../mapper';
import { sampleProfile } from './fixtures';

const run = (text: string, x: number, y: number, size = 10): TextRun => ({ text, x, y, size, width: measureText(text, size) });
const box = (name: string, x: number, y: number, width = 150, type: FormFieldInfo['type'] = 'text'): FormFieldInfo => ({
  name, type, value: type === 'checkbox' ? false : '', pageIndex: 0,
  rect: { x, y, width, height: 12 }, widgets: [{ pageIndex: 0, rect: { x, y, width, height: 12 } }],
});

describe('describeFields', () => {
  // A made-up page: a heading, labelled lines, a caption, and a yes/no question.
  const runs = [
    run('EMPLOYMENT HISTORY', 60, 720, 12),
    run('Name of employer', 60, 700),
    run('Supervisor', 60, 680),
    run('(Last) (First) (Middle)', 150, 645, 8),
    run('Are you willing to take a', 60, 625),
    run('drug test?', 60, 614),
    run('[ ] yes [ ] no', 200, 600),
    run('Days', 92, 580),
  ];
  const fields: FormFieldInfo[] = [
    box('Text1', 150, 697),
    box('Text2', 150, 677),
    box('Text3', 150, 655),
    { ...box('Group4', 200, 597, 10, 'radio'), options: ['0', '1'], widgets: [
      { pageIndex: 0, rect: { x: 200, y: 597, width: 8, height: 8 }, option: '0' },
      { pageIndex: 0, rect: { x: 227, y: 597, width: 8, height: 8 }, option: '1' },
    ] },
    box('Check Box 5', 78, 577, 10, 'checkbox'),
  ];
  const described = describeFields(fields, new Map([[0, runs]]), { Text2: 'typed' });

  it('reads labels, captions, headings and current values', () => {
    expect(described[0]).toMatchObject({ label: 'Name of employer', section: 'EMPLOYMENT HISTORY', value: '' });
    expect(described[1]).toMatchObject({ label: 'Supervisor', value: 'typed' });
    expect(described[2].caption).toBe('(Last) (First) (Middle)');
    expect(described[4].label).toBe('Days');
  });

  it('reads a question that wraps above its yes/no row, and the word beside each button', () => {
    expect(described[3].question).toBe('Are you willing to take a drug test?');
    expect(described[3].widgets?.map(widget => widget.label)).toEqual(['yes', 'no']);
  });

  it('lets the mapper fill boxes named "TextN" from their labels', () => {
    const profile = sampleProfile();
    profile.defaults.answers.availableDays = 'yes';
    const proposals = proposeFill(described, profile);
    const values = Object.fromEntries(proposals.map(proposal => [proposal.fieldName, proposal.value]));
    expect(values).toMatchObject({ Text1: 'Alpha Clinic', Group4: '0', 'Check Box 5': true });
    expect(values.Text2).toBeUndefined();
  });

  it('works without page text (scans)', () => {
    const plain = describeFields(fields, new Map());
    expect(plain[0]).not.toHaveProperty('label');
    expect(plain[0].section).toBeUndefined();
  });
});

describe('labels on a crowded row', () => {
  it('never reads a label past the box next to it', () => {
    // "Position [____]   Reason for [____]" with "leaving" lost from the text layer.
    const runs = [run('Position', 60, 700), run('Reason for', 190, 712, 8)];
    const fields = [box('Text1', 105, 697, 80), box('Text2', 230, 697, 120)];
    const described = describeFields(fields, new Map([[0, runs]]));
    expect(described[0].label).toBe('Position');
    expect(described[1].label).toBeUndefined();
  });

  it('gives a tick box beside another box that box\'s question, not its label', () => {
    // "Are you available to work:" over "[ ] days [ ] evenings" and "[ ] nights [ ] weekends".
    const runs = [
      run('Are you available to work: (check all that apply)', 107, 169),
      run('] days', 172, 147), run('] evenings', 276, 147),
      run('] nights', 172, 124), run('] weekends', 276, 124),
    ];
    const tick = (name: string, x: number, y: number) => box(name, x, y, 18, 'checkbox');
    const fields = [tick('Check Box 1', 159, 141), tick('Check Box 2', 264, 141), tick('Check Box 3', 159, 116), tick('Check Box 4', 264, 116)];
    const described = describeFields(fields.map(field => ({ ...field, widgets: [{ pageIndex: 0, rect: { ...field.rect!, height: 18 } }], rect: { ...field.rect!, height: 18 } })), new Map([[0, runs]]));
    expect(described.map(field => field.label)).toEqual(['days', 'evenings', 'nights', 'weekends']);
    expect(described[0].question).toBe('Are you available to work: (check all that apply)');
    expect(described[1].question).toBe('Are you available to work: (check all that apply)');
    // The row above holds other boxes: it is their row, not part of a question.
    expect(described[2].question).toBeUndefined();
    expect(described[3].question).toBeUndefined();
    const profile = sampleProfile();
    profile.defaults.answers.availableDays = 'yes';
    profile.defaults.answers.availableWeekends = '';
    expect(proposeFill(described, profile).map(proposal => proposal.fieldName)).toEqual(['Check Box 1']);
  });

  it('treats a heading with a note in brackets as a heading', () => {
    expect(looksLikeHeading('EMPLOYMENT HISTORY (ATTACH MORE PAGES IF YOU NEED THEM)')).toBe(true);
    expect(looksLikeHeading('Employment history: list every job you have held in the last ten years')).toBe(false);
  });
});
