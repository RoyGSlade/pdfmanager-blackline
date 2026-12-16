import { describe, expect, it } from 'vitest';
import { fillBlanks, proposeFill, type MapperField, type Proposal } from '../mapper';
import { blockNumber, continuationLine, flowIntoLines, normalize } from '../text';
import { applicationForm, check, positionOnlyForm, radio, sampleProfile, text } from './fixtures';

const byName = (proposals: Proposal[]) => new Map(proposals.map(proposal => [proposal.fieldName, proposal]));
const valueOf = (proposals: Proposal[], name: string) => byName(proposals).get(name)?.value;

describe('text helpers', () => {
  it('normalizes names, labels and tooltips', () => {
    expect(normalize('EmpPhone_2')).toBe('emp phone 2');
    expect(normalize('form1[0].Page1[0].FirstName[0]')).toBe('form 1 page 1 first name');
    expect(normalize("Driver's License #")).toBe('drivers license');
    expect(normalize('POSITiON', false)).toBe('position');
  });

  it('reads block numbers but not continuation lines', () => {
    expect(blockNumber('Employer')).toBeNull();
    expect(blockNumber('Employer_2')).toBe(2);
    expect(blockNumber('Employer 3')).toBe(3);
    expect(blockNumber('Reason for Leaving (2)')).toBe(2);
    expect(blockNumber('Emp2Phone')).toBe(2);
    expect(blockNumber('Reference #3 name')).toBe(3);
    expect(blockNumber('2nd employer')).toBe(2);
    expect(blockNumber('Skills (line 2)')).toBeNull();
    expect(blockNumber('First name')).toBeNull();
    expect(continuationLine('Skills (line 2)')).toEqual({ base: 'Skills', line: 2 });
  });

  it('flows long text over continuation lines at word breaks', () => {
    const lines = flowIntoLines('one two three four five six', [60, 400], 10);
    expect(lines.join(' ')).toBe('one two three four five six');
    expect(lines).toHaveLength(2);
    expect(lines[0].split(' ').length).toBeLessThan(6);
  });
});

describe('proposeFill on a generated employment application', () => {
  const proposals = proposeFill(applicationForm(), sampleProfile(), { today: '01/02/2026' });
  const found = byName(proposals);

  it('fills names, address parts, phones and email', () => {
    expect(valueOf(proposals, 'First Name')).toBe('Robin');
    expect(valueOf(proposals, 'Last Name')).toBe('Tester');
    expect(valueOf(proposals, 'MI')).toBe('Q');
    expect(valueOf(proposals, 'Other names used')).toBe('Robin Sample');
    expect(valueOf(proposals, 'Street Address')).toBe('42 Test Lane');
    expect(valueOf(proposals, 'Apt/Unit')).toBe('Unit 7');
    expect(valueOf(proposals, 'City')).toBe('Sampletown');
    expect(valueOf(proposals, 'State')).toBe('MI');
    expect(valueOf(proposals, 'Zip')).toBe('48000');
    expect(valueOf(proposals, 'Home Phone')).toBe('555-0100');
    expect(valueOf(proposals, 'Cell Phone')).toBe('555-0101');
    expect(valueOf(proposals, 'Email')).toBe('robin@example.test');
    expect(found.get('First Name')).toMatchObject({ path: 'personal.firstName', confidence: 'high' });
    expect(found.get('Home Phone')?.path).toBe('personal.phones.home');
  });

  it('puts today in the application date but not beside the signature', () => {
    expect(found.get('Date')).toMatchObject({ value: '01/02/2026', path: 'today', confidence: 'medium' });
    expect(found.has('Date 2')).toBe(false);
    expect(found.has('Signature Date')).toBe(false);
  });

  it('never proposes for SSN, signature, read-only or unrelated boxes', () => {
    for (const name of ['Social Security Number', 'Applicant Signature', 'Office Use Only', 'Position Desired', 'Emergency Contact Name', 'Date of Birth']) {
      expect(found.has(name), name).toBe(false);
    }
  });

  it('identifies three employer blocks by number: "Employer", "Employer_2", "Employer 3", "(2)"', () => {
    expect(valueOf(proposals, 'Employer')).toBe('Alpha Clinic');
    expect(valueOf(proposals, 'Employer_2')).toBe('Beta Store');
    expect(valueOf(proposals, 'Employer 3')).toBe('Gamma Diner');
    expect(valueOf(proposals, 'Reason for Leaving')).toBe('Growth');
    expect(valueOf(proposals, 'Reason for Leaving (2)')).toBe('Moved');
    expect(valueOf(proposals, 'Reason for Leaving (3)')).toBe('School');
    expect(valueOf(proposals, 'Supervisor_2')).toBe('Ben Beta');
    expect(valueOf(proposals, 'Employer Phone 3')).toBe('555-0203');
    expect(found.get('Supervisor_2')).toMatchObject({ path: 'employment[1].supervisor', confidence: 'high' });
    expect(found.get('Employer 3')?.reason).toContain('employer 3 (numbered)');
  });

  it('maps employment dates and pay', () => {
    expect(found.get('Start Date')).toMatchObject({ value: '01/2020', path: 'employment[0].from' });
    expect(found.get('End Date')).toMatchObject({ value: 'Present', path: 'employment[0].to' });
    expect(found.get('Starting Pay_2')).toMatchObject({ value: '$11', path: 'employment[1].startingPay' });
    expect(found.get('Ending Pay 3')).toMatchObject({ value: '$9', path: 'employment[2].endingPay' });
  });

  it('answers yes/no radios from profile details and default answers', () => {
    expect(found.get('May we contact employer 1')).toMatchObject({ value: 'Yes', path: 'employment[0].mayContact' });
    expect(found.get('High School Graduated')).toMatchObject({ value: 'Yes', path: 'education.highSchool.graduated' });
    expect(found.get('Legally eligible to work')).toMatchObject({ value: 'Yes', path: 'defaults.answers.workEligible', confidence: 'medium' });
    expect(found.get('Convicted of a felony')).toMatchObject({ value: 'No', path: 'defaults.answers.convicted' });
    // Options named Choice1/Choice2: the printed "Yes" beside the button decides.
    expect(found.get('Group5')).toMatchObject({ value: 'Choice1', path: 'defaults.answers.over18' });
    // No saved answer: left alone.
    expect(found.has('Relatives employed here')).toBe(false);
  });

  it('ticks the right box of a yes/no checkbox pair', () => {
    expect(found.get('Overtime Yes')).toMatchObject({ value: true, path: 'defaults.answers.overtime' });
    expect(found.has('Overtime No')).toBe(false);
    expect(found.get('Check Box 7')).toMatchObject({ value: true, path: 'defaults.answers.drugTest' });
    expect(found.has('Check Box 8')).toBe(false);
    expect(found.get('Weekends')).toMatchObject({ value: true, path: 'defaults.answers.availableWeekends' });
  });

  it('fills education and references by number', () => {
    expect(valueOf(proposals, 'High School Name')).toBe('Sampletown High');
    expect(valueOf(proposals, 'College Name')).toBe('Example College');
    expect(valueOf(proposals, 'Major')).toBe('Nursing');
    expect(found.get('Reference 1 Name')).toMatchObject({ value: 'Dana Ref', path: 'references[0].name' });
    expect(found.get('Reference 1 Relationship')?.value).toBe('Former manager');
    expect(found.get('Reference 2 Phone')).toMatchObject({ value: '555-0302', path: 'references[1].phone' });
    expect(found.get('Reference 2 Years Known')?.value).toBe('3');
  });

  it('only proposes for empty boxes unless asked to overwrite', () => {
    const form = applicationForm().map(field => field.name === 'First Name' ? { ...field, value: 'Typed' } : field);
    expect(byName(proposeFill(form, sampleProfile())).has('First Name')).toBe(false);
    expect(valueOf(proposeFill(form, sampleProfile(), { overwrite: true }), 'First Name')).toBe('Robin');
  });

  it('never fills an SSN box even when overwriting, or from a tooltip', () => {
    const form: MapperField[] = [
      text('Text1', 0, 60, 700, 120, { tooltip: 'Social Security No.' }),
      text('Text2', 0, 60, 680, 120, { label: 'Password' }),
      text('ApplicantSignature', 0, 60, 660, 200),
      text('First name', 0, 60, 640, 120, { readOnly: true }),
    ];
    expect(proposeFill(form, sampleProfile(), { overwrite: true })).toEqual([]);
  });
});

describe('proposeFill on combined and ordered boxes', () => {
  it('honours the order written in a full-name box', () => {
    const form = [
      text('Full name (last, first, middle)', 0, 60, 700, 300),
      text('Applicant Name', 0, 60, 680, 300),
      text('Text3', 0, 60, 660, 300, { label: 'Name', caption: '(Last) (First) (M.I.)' }),
    ];
    const proposals = proposeFill(form, sampleProfile());
    expect(valueOf(proposals, 'Full name (last, first, middle)')).toBe('Tester, Robin Quinn');
    expect(valueOf(proposals, 'Applicant Name')).toBe('Robin Q Tester');
    expect(valueOf(proposals, 'Text3')).toBe('Tester, Robin Q.');
  });

  it('joins city, state and ZIP in one box, and uses one-line addresses when there is no city box', () => {
    const proposals = proposeFill([
      text('Address', 0, 60, 700, 300),
      text('City, State, Zip', 0, 60, 680, 300),
    ], sampleProfile());
    expect(valueOf(proposals, 'City, State, Zip')).toBe('Sampletown, MI 48000');
    expect(valueOf(proposals, 'Address')).toBe('42 Test Lane, Unit 7');

    const oneBox = proposeFill([text('Address', 0, 60, 700, 300)], sampleProfile());
    expect(valueOf(oneBox, 'Address')).toBe('42 Test Lane, Unit 7, Sampletown, MI 48000');
  });

  it('uses the mobile number for a lone "home" box, and says so', () => {
    const profile = sampleProfile();
    profile.personal.phones.home = '';
    const proposal = byName(proposeFill([text('Phone (home)', 0, 60, 700)], profile)).get('Phone (home)');
    expect(proposal).toMatchObject({ value: '555-0101', path: 'personal.phones.mobile', confidence: 'medium' });
    expect(proposal?.reason).toContain('no home number saved');
  });

  it('flows a long answer into its continuation line', () => {
    const profile = sampleProfile();
    profile.education.skills = 'Spanish and English, electronic health records, scheduling software, phlebotomy, typing 60 words a minute';
    const proposals = proposeFill([
      text('Skills', 0, 300, 700, 200),
      text('Skills (line 2)', 0, 60, 680, 480),
    ], profile);
    const first = String(valueOf(proposals, 'Skills'));
    const second = String(valueOf(proposals, 'Skills (line 2)'));
    expect(`${first} ${second}`).toBe(profile.education.skills);
    expect(first.length).toBeLessThan(profile.education.skills.length);
  });

  it('picks dropdown options by state name or code', () => {
    const proposals = proposeFill([
      { name: 'State', type: 'dropdown', value: '', options: ['Michigan', 'Nevada'], pageIndex: 0, rect: { x: 60, y: 700, width: 80, height: 14 } },
    ], sampleProfile());
    expect(valueOf(proposals, 'State')).toBe('Michigan');
  });
});

describe('proposeFill by position only', () => {
  it('splits repeated employer boxes into blocks top to bottom', () => {
    const form = positionOnlyForm();
    const proposals = proposeFill(form, sampleProfile());
    const at = (index: number) => byName(proposals).get(form[index].name);
    // Eight boxes per block: Company, Phone, Address, Supervisor, Job title, From, To, Reason.
    expect(at(0)).toMatchObject({ value: 'Alpha Clinic', path: 'employment[0].employer' });
    expect(at(3)).toMatchObject({ value: 'Ann Alpha', path: 'employment[0].supervisor' });
    expect(at(8)).toMatchObject({ value: 'Beta Store', path: 'employment[1].employer' });
    expect(at(14)?.value).toBe('12/2019');
    expect(at(16)).toMatchObject({ value: 'Gamma Diner', path: 'employment[2].employer' });
    expect(at(23)).toMatchObject({ value: 'School', path: 'employment[2].reasonForLeaving' });
    expect(at(2)?.value).toBe('10 First St, Sampletown, MI 48001');
    expect(at(16)?.reason).toContain('employer 3 (by position)');
    // Position alone is a guess worth checking.
    expect(proposals.every(proposal => proposal.confidence !== 'high')).toBe(true);
  });

  it('reads side-by-side employer columns', () => {
    const form: MapperField[] = [];
    [0, 1, 2].forEach(index => {
      const x = 100 + index * 160;
      form.push(text(`Text${index * 2 + 1}`, 0, x, 700, 140, { tooltip: 'Employer' }));
      form.push(text(`Text${index * 2 + 2}`, 0, x, 680, 140, { tooltip: 'Supervisor' }));
    });
    const proposals = proposeFill(form, sampleProfile());
    expect(valueOf(proposals, 'Text1')).toBe('Alpha Clinic');
    expect(valueOf(proposals, 'Text3')).toBe('Beta Store');
    expect(valueOf(proposals, 'Text6')).toBe('Cal Gamma');
  });
});

describe('fillBlanks', () => {
  it('fills empty editable text boxes and skips the rest', () => {
    const top = 700;
    const form: MapperField[] = [
      text('Middle name', 0, 60, top),
      text('Already typed', 0, 60, top - 20),
      text('Fax', 0, 60, top - 40, 100, { readOnly: true }),
      text('SSN', 0, 60, top - 60),
      text('Text9', 0, 60, top - 80, 100, { tooltip: 'Social security number' }),
      text('Initial', 0, 60, top - 100, 20, { maxLength: 1 }),
      text('State', 0, 60, top - 120, 30, { maxLength: 2 }),
      text('Applicant signature', 0, 60, 100, 200),
      text('Date', 0, 300, 100, 100),
      check('Agree', 0, 60, top - 140),
      { name: 'Sig', type: 'signature', value: '', pageIndex: 0, rect: { x: 60, y: 60, width: 200, height: 20 } },
      text('Duties', 0, 60, top - 160, 300),
      text('Duties (line 2)', 0, 60, top - 180, 300),
    ];
    const blanks = fillBlanks(form, { 'Already typed': 'hello' });
    expect(blanks).toEqual({ 'Middle name': 'N/A', State: 'NA', Duties: 'N/A' });
    expect(fillBlanks([text('Notes', 0, 60, 700)], {}, 'None')).toEqual({ Notes: 'None' });
  });

  it('treats whitespace as empty and leaves radios alone', () => {
    const blanks = fillBlanks([
      text('Notes', 0, 60, 700),
      radio('Choice', 0, 680, [{ option: 'Yes', x: 60 }, { option: 'No', x: 100 }]),
    ], { Notes: '   ' });
    expect(blanks).toEqual({ Notes: 'N/A' });
  });
});
