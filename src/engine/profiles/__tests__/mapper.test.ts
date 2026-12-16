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

// Cases found while trying the mapper on a real hospital application (the
// boxes and wording here are made up; nothing is copied from that form).
describe('proposeFill on real-form layouts', () => {
  const yesNo = (name: string, y: number, extra: Partial<MapperField> = {}) =>
    radio(name, 0, y, [{ option: 'Yes', x: 400 }, { option: 'No', x: 440 }], extra);

  it('keeps the whole home address when a box that is never filled mentions a city', () => {
    const proposals = proposeFill([
      text('Address', 0, 60, 700, 400),
      text('Text9', 0, 60, 500, 300, { label: 'Where were you convicted (city, county and state)' }),
    ], sampleProfile());
    expect(valueOf(proposals, 'Address')).toBe('42 Test Lane, Unit 7, Sampletown, MI 48000');
    expect(byName(proposals).has('Text9')).toBe(false);
  });

  it('lets a "no" to convictions answer narrower questions, but not a "yes"', () => {
    const form = [
      yesNo('Ever convicted of a crime', 700),
      yesNo('Convicted of a DUI', 680),
      yesNo('Felony conviction in the last 7 years', 660),
    ];
    const no = sampleProfile();
    expect(proposeFill(form, no).map(proposal => proposal.value)).toEqual(['No', 'No', 'No']);
    const yes = sampleProfile();
    yes.defaults.answers.convicted = 'yes';
    expect(proposeFill(form, yes).map(proposal => [proposal.fieldName, proposal.value])).toEqual([['Ever convicted of a crime', 'Yes']]);
  });

  it('leaves questions about drug use, licence suspensions, sponsorship and other languages alone', () => {
    const profile = sampleProfile();
    Object.assign(profile.defaults.answers, { drugTest: 'yes', driversLicense: 'yes', workEligible: 'yes', english: 'yes' });
    const proposals = proposeFill([
      yesNo('Have you used illegal drugs in the past year', 700),
      yesNo('Has your drivers license ever been suspended', 680),
      yesNo('Are you authorized to work in the U.S. without visa sponsorship', 660),
      yesNo('Do you speak languages other than English', 640),
      yesNo('Willing to take a drug test', 620),
    ], profile);
    expect(proposals.map(proposal => [proposal.fieldName, proposal.value])).toEqual([['Willing to take a drug test', 'Yes']]);
  });

  it('keeps employer blocks apart when one row holds two boxes read as the same thing', () => {
    // "From [ ] To [ ] Position [ ] Reason for leaving [ ]", where the last box's own words did not come through.
    const form: MapperField[] = [];
    let n = 1;
    for (let block = 0; block < 3; block += 1) {
      const y = 700 - block * 80;
      const box = (label: string, x: number, dy: number, width: number) =>
        form.push(text(`Text${n++}`, 0, x, y - dy, width, { label, section: 'WORK HISTORY' }));
      box('Name of employer', 60, 0, 250);
      box('Address', 60, 20, 400);
      box('Name of supervisor', 60, 40, 250);
      box('From', 60, 60, 50);
      box('To', 130, 60, 50);
      box('Position', 200, 60, 90);
      box('Position', 320, 60, 120);
    }
    const proposals = proposeFill(form, sampleProfile());
    const at = (index: number) => byName(proposals).get(form[index].name);
    expect(at(0)).toMatchObject({ value: 'Alpha Clinic', path: 'employment[0].employer' });
    expect(at(7)).toMatchObject({ value: 'Beta Store', path: 'employment[1].employer' });
    expect(at(8)).toMatchObject({ value: '20 Second St, Sampletown, MI 48002', path: 'employment[1].address' });
    expect(at(16)).toMatchObject({ value: 'Cal Gamma', path: 'employment[2].supervisor' });
    expect(at(17)).toMatchObject({ value: '06/2014', path: 'employment[2].from' });
  });

  it('keeps plain boxes under an employer with that employer when the page heading was missed', () => {
    // The heading carried over from the page before says education; the boxes say otherwise.
    const section = 'EDUCATION';
    const proposals = proposeFill([
      text('Name of employer', 1, 60, 700, 250, { section }),
      text('Address', 1, 60, 680, 400, { section }),
      text('From', 1, 60, 660, 50, { section }),
      text('To', 1, 130, 660, 50, { section }),
    ], sampleProfile());
    expect(byName(proposals).get('Address')).toMatchObject({ value: '10 First St, Sampletown, MI 48001', path: 'employment[0].address' });
    expect(byName(proposals).get('From')?.path).toBe('employment[0].from');
    expect(byName(proposals).get('To')?.path).toBe('employment[0].to');
  });

  it('answers "Did you graduate?" beside a radio with a meaningless name', () => {
    const proposals = proposeFill([
      text('Text1', 0, 60, 700, 250, { label: 'Name of high school', section: 'EDUCATION' }),
      radio('Group2', 0, 680, [{ option: '0', label: 'yes', x: 300 }, { option: '1', label: 'no', x: 340 }],
        { question: 'Did you graduate?', section: 'EDUCATION' }),
    ], sampleProfile());
    expect(byName(proposals).get('Group2')).toMatchObject({ value: '0', path: 'education.highSchool.graduated' });
  });
});

// A wrong "Yes" on a legal question is the worst outcome: these boxes stand
// for one answer each, and questions that turn a willingness question around
// are a different question. All wording is made up.
describe('yes/no boxes that stand for one answer', () => {
  const values = (proposals: Proposal[]) => proposals.map(proposal => [proposal.fieldName, proposal.value]);

  it('pairs Yes / No tick boxes stacked in one column, and ticks only the right one', () => {
    const form = [
      check('Check Box 1', 0, 60, 500, { label: 'Yes', question: 'Are you 18 years of age or older?' }),
      check('Check Box 2', 0, 60, 485, { label: 'No' }),
    ];
    expect(values(proposeFill(form, sampleProfile()))).toEqual([['Check Box 1', true]]);
    const no = sampleProfile();
    no.defaults.answers.over18 = 'no';
    expect(values(proposeFill(form, no))).toEqual([['Check Box 2', true]]);
  });

  it('never ticks a "No - explain below" box or a far-off "No" box for a yes', () => {
    const explain = [
      check('Check Box 3', 0, 300, 400, { label: 'Yes', question: 'Are you legally authorized to work in the United States?' }),
      check('Check Box 4', 0, 340, 400, { label: 'No - explain below', question: 'Are you legally authorized to work in the United States?' }),
    ];
    expect(values(proposeFill(explain, sampleProfile()))).toEqual([['Check Box 3', true]]);
    const far = [
      check('Check Box 5', 0, 100, 300, { label: 'Yes', question: 'Are you willing to work overtime?' }),
      check('Check Box 6', 0, 520, 300, { label: 'No', question: 'Are you willing to work overtime?' }),
    ];
    expect(values(proposeFill(far, sampleProfile()))).toEqual([['Check Box 5', true]]);
  });

  it('leaves a lone box alone when its own words are the other answer', () => {
    const lone = (extra: Partial<MapperField>) => proposeFill([check('Check Box 9', 0, 60, 500, { question: 'Are you willing to work overtime?', ...extra })], sampleProfile());
    expect(lone({ label: 'No' })).toEqual([]);
    expect(lone({ label: 'No, explain' })).toEqual([]);
    expect(lone({ name: 'Overtime No' })).toEqual([]);
    expect(values(lone({ label: 'Yes' }))).toEqual([['Check Box 9', true]]);
    const no = sampleProfile();
    no.defaults.answers.overtime = 'no';
    expect(values(proposeFill([check('Overtime No', 0, 60, 500)], no))).toEqual([['Overtime No', true]]);
    expect(proposeFill([check('Overtime Yes', 0, 60, 500)], no)).toEqual([]);
  });

  it('never answers a box named for a question left on "Not set" from a neighbouring word', () => {
    const profile = sampleProfile();
    profile.defaults.answers.availableDays = 'yes';
    const form = [
      check('Available days', 0, 160, 141, { label: 'days', question: 'Are you available to work: (check all that apply)' }),
      check('Available evenings', 0, 264, 141, { label: 'evenings', question: 'Are you available to work: (check all that apply) days' }),
      check('Check Box 7', 0, 160, 116, { label: 'evenings', question: 'days' }),
    ];
    expect(values(proposeFill(form, profile))).toEqual([['Available days', true]]);
  });

  it('leaves questions that turn a willingness question around unanswered', () => {
    const profile = sampleProfile();
    Object.assign(profile.defaults.answers, { backgroundCheck: 'yes', travel: 'yes', english: 'yes', transportation: 'yes', drugTest: 'yes', overtime: 'yes' });
    profile.defaults.custom = [{ id: 'q_1', question: 'relocate', answer: 'yes' }];
    const questions = [
      'Have you ever failed a background check?',
      'Have you ever been in a drug or alcohol rehabilitation program?',
      'Have you ever been disciplined for violating a drug testing policy?',
      'Do you have any travel restrictions?',
      'Do you need an English language interpreter?',
      'Do you need transportation assistance to attend the interview?',
      'Has your English proficiency ever been questioned?',
      'Have you ever been dismissed for refusing overtime?',
      'Are you currently taking any drugs?',
      'Have you ever refused to relocate?',
      'Are you willing to take a drug test?',
      'Are you willing to relocate?',
      'Are you able to travel without restrictions?',
    ];
    const form = questions.map((question, index) => radio(`Group${index + 1}`, 0, 700 - index * 30,
      [{ option: 'Choice1', label: 'Yes', x: 400 }, { option: 'Choice2', label: 'No', x: 440 }], { question }));
    expect(values(proposeFill(form, profile))).toEqual([['Group11', 'Choice1'], ['Group12', 'Choice1'], ['Group13', 'Choice1']]);
  });

  it('still answers "no" to conviction questions however they are asked', () => {
    const form = [radio('Group1', 0, 700, [{ option: 'Choice1', label: 'Yes', x: 400 }, { option: 'Choice2', label: 'No', x: 440 }],
      { question: 'Have you ever been convicted of a crime, excluding minor traffic violations?' })];
    expect(values(proposeFill(form, sampleProfile()))).toEqual([['Group1', 'Choice2']]);
  });
});

describe('fillBlanks and dates', () => {
  it('leaves every box whose name, label, caption or tooltip mentions a date alone', () => {
    const form: MapperField[] = [
      text('Conviction 1 - date of arrest', 0, 60, 700),
      text('Available start date', 0, 60, 680),
      text('Text3', 0, 60, 660, 150, { label: 'When can you start? (mm/dd/yyyy)' }),
      text('Text4', 0, 60, 640, 150, { caption: 'Date' }),
      text('Text5', 0, 60, 620, 150, { tooltip: 'Date of birth' }),
      text('Text6', 0, 60, 600, 150, { label: 'Applicant signature' }),
      text('Text7', 0, 60, 580, 150, { label: 'Social Security No.' }),
      text('Other job - explain', 0, 60, 560),
    ];
    expect(fillBlanks(form, {})).toEqual({ 'Other job - explain': 'N/A' });
  });
});
