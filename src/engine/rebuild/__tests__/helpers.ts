// Builders for synthetic pages and fields. All text is made up for tests.
import type { FormFieldInfo } from '../../../types';
import type { PageLayout, Rule, TextRun } from '../../formDoctor/layout';
import { measureText } from '../../formDoctor/measure';
import { classify } from '../classify';
import { extractLines } from '../extract';
import type { Block, BlockType, RebuiltForm } from '../model';

export const run = (text: string, x: number, y: number, size = 10): TextRun =>
  ({ text, x, y, size, width: measureText(text, size) });

export const page = (text: TextRun[], rules: Rule[] = []): PageLayout => ({ width: 612, height: 792, text, rules });

/** A text box sitting on the baseline `y`. */
export const textBox = (name: string, x: number, y: number, width: number, extra: Partial<FormFieldInfo> = {}, pageIndex = 0): FormFieldInfo => ({
  name, type: 'text', value: '', pageIndex,
  widgets: [{ pageIndex, rect: { x, y: y - 3, width, height: 13 } }],
  ...extra,
});

export const radio = (name: string, buttons: [string, number][], y: number): FormFieldInfo => ({
  name, type: 'radio', value: '', pageIndex: 0, options: buttons.map(([option]) => option),
  widgets: buttons.map(([option, x]) => ({ pageIndex: 0, rect: { x, y: y - 2, width: 10, height: 10 }, option })),
});

export const checkbox = (name: string, x: number, y: number): FormFieldInfo => ({
  name, type: 'checkbox', value: false, pageIndex: 0,
  widgets: [{ pageIndex: 0, rect: { x, y: y - 2, width: 10, height: 10 } }],
});

export function build(pages: PageLayout[], fields: FormFieldInfo[] = []) {
  const extraction = extractLines(pages, fields);
  const form = classify(extraction.lines, { fallbackTitle: 'Test form' });
  return { ...extraction, form, blocks: form.sections.flatMap(section => section.blocks) };
}

export function only<T extends BlockType>(blocks: Block[], type: T) {
  return blocks.filter((block): block is Extract<Block, { type: T }> => block.type === type);
}

export function types(form: RebuiltForm) {
  return form.sections.flatMap(section => section.blocks.map(block => block.type));
}

export const LONG_1 = 'The applicant agrees that every statement made on this sample form is true and complete to the';
export const LONG_2 = 'best of the applicant\'s knowledge and understands that any false statement may lead to the end';
export const LONG_3 = 'of the hiring process or of employment, at any time and without further notice.';
