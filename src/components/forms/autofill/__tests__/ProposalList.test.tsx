import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { MapperField } from '../../../../engine/profiles/mapper';
import { fieldTitle, ProposalList } from '../ProposalList';

afterEach(cleanup);

const radioField = (name: string, question?: string): MapperField => ({
  name, type: 'radio', value: '', pageIndex: 0, options: ['Choice1', 'Choice2'], question,
  widgets: [
    { pageIndex: 0, rect: { x: 400, y: 600, width: 10, height: 10 }, option: 'Choice1', label: 'Yes' },
    { pageIndex: 0, rect: { x: 440, y: 600, width: 10, height: 10 }, option: 'Choice2', label: 'No' },
  ],
});

describe('auto-fill proposal titles', () => {
  it('titles radios and tick boxes with the printed question, not a name like "Group12"', () => {
    expect(fieldTitle(radioField('Group12', 'Have you ever been convicted of a felony?'))).toBe('Have you ever been convicted of a felony?');
    expect(fieldTitle({ name: 'Check Box 3', type: 'checkbox', value: false, pageIndex: 0, label: 'evenings', question: 'Are you available to work:' }))
      .toBe('Are you available to work: — evenings');
    expect(fieldTitle({ name: 'Check Box 4', type: 'checkbox', value: false, pageIndex: 0, label: 'Weekends' })).toBe('Weekends');
    expect(fieldTitle(radioField('Group13'))).toBe('Group13');
    // A long question keeps its end, where the actual question is.
    const long = `${'Employment depends on a screening and an examination before your first day. '.repeat(4)}Are you willing to undergo such an examination?`;
    expect(fieldTitle(radioField('Group14', long))).toMatch(/^….*Are you willing to undergo such an examination\?$/);
    expect(fieldTitle(radioField('Group14', long)).length).toBeLessThanOrEqual(161);
  });

  it('shows the question in the row', () => {
    const field = radioField('Group12', 'Do you need an interpreter?');
    render(<ProposalList
      rows={[{ field, include: true, value: 'Choice2', proposal: { fieldName: 'Group12', value: 'Choice2', path: 'x', confidence: 'medium', reason: 'Because' } }]}
      focusedField={null} onToggle={vi.fn()} onChange={vi.fn()} onFocus={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Do you need an interpreter\?/ })).toBeInTheDocument();
    expect(screen.queryByText('Group12')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Include Do you need an interpreter?')).toBeChecked();
  });
});
