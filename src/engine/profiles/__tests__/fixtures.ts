// Generated test data: a made-up applicant and made-up form boxes. Nothing
// here comes from a real document.
import { emptyProfile, type Profile } from '../schema';
import type { MapperField } from '../mapper';

export function sampleProfile(): Profile {
  const profile = emptyProfile('Test applicant', 1_700_000_000_000);
  Object.assign(profile.personal, {
    fullName: 'Robin Q Tester', firstName: 'Robin', middleName: 'Quinn', lastName: 'Tester',
    otherNames: 'Robin Sample', email: 'robin@example.test', dateOfBirth: '',
  });
  Object.assign(profile.personal.address, { street: '42 Test Lane', line2: 'Unit 7', city: 'Sampletown', state: 'MI', zip: '48000', country: 'USA' });
  Object.assign(profile.personal.phones, { home: '555-0100', mobile: '555-0101', work: '555-0102' });
  Object.assign(profile.education.highSchool, { name: 'Sampletown High', address: '1 School Rd', city: 'Sampletown', state: 'MI', graduated: 'yes', ged: 'no', year: '2008' });
  profile.education.colleges = [
    { name: 'Example College', address: '2 Campus Dr', city: 'Exampleville', state: 'MI', degree: 'AAS', major: 'Nursing', from: '2009', to: '2011', graduated: 'yes' },
  ];
  profile.education.skills = 'Spanish, EHR systems';
  profile.education.otherTraining = 'CPR, 2023';
  profile.employment = [
    { employer: 'Alpha Clinic', address: '10 First St', city: 'Sampletown', state: 'MI', zip: '48001', phone: '555-0201', supervisor: 'Ann Alpha', jobTitle: 'Aide', from: '01/2020', to: 'Present', startingPay: '$15', endingPay: '$18', duties: 'Patient care', reasonForLeaving: 'Growth', mayContact: 'yes' },
    { employer: 'Beta Store', address: '20 Second St', city: 'Sampletown', state: 'MI', zip: '48002', phone: '555-0202', supervisor: 'Ben Beta', jobTitle: 'Clerk', from: '01/2017', to: '12/2019', startingPay: '$11', endingPay: '$13', duties: 'Register', reasonForLeaving: 'Moved', mayContact: 'no' },
    { employer: 'Gamma Diner', address: '30 Third St', city: 'Sampletown', state: 'MI', zip: '48003', phone: '555-0203', supervisor: 'Cal Gamma', jobTitle: 'Server', from: '06/2014', to: '12/2016', startingPay: '$8', endingPay: '$9', duties: 'Tables', reasonForLeaving: 'School', mayContact: 'yes' },
  ];
  profile.references = [
    { name: 'Dana Ref', relationship: 'Former manager', phone: '555-0301', yearsKnown: '6' },
    { name: 'Eli Ref', relationship: 'Coworker', phone: '555-0302', yearsKnown: '3' },
  ];
  Object.assign(profile.defaults.answers, {
    workEligible: 'yes', over18: 'yes', drugTest: 'yes', overtime: 'yes', convicted: 'no', availableWeekends: 'yes',
  });
  return profile;
}

type Extra = Partial<MapperField>;
const LETTER = { width: 612, height: 792 };

export function text(name: string, pageIndex: number, x: number, y: number, width = 150, extra: Extra = {}): MapperField {
  return { name, type: 'text', value: '', pageIndex, rect: { x, y, width, height: 14 }, ...extra };
}

export function check(name: string, pageIndex: number, x: number, y: number, extra: Extra = {}): MapperField {
  return { name, type: 'checkbox', value: false, pageIndex, rect: { x, y, width: 10, height: 10 }, ...extra };
}

export function radio(name: string, pageIndex: number, y: number, options: { option: string; label?: string; x: number }[], extra: Extra = {}): MapperField {
  return {
    name, type: 'radio', value: '', pageIndex, options: options.map(item => item.option),
    rect: { x: options[0].x, y, width: 10, height: 10 },
    widgets: options.map(item => ({ pageIndex, rect: { x: item.x, y, width: 10, height: 10 }, option: item.option, label: item.label })),
    ...extra,
  };
}

/**
 * A made-up three-page employment application: personal details, three
 * employer blocks named the ways real forms name them, references and
 * yes/no questions as radios and as tick-box pairs.
 */
export function applicationForm(): MapperField[] {
  const top = LETTER.height - 80;
  const employer = (suffix: string, y: number) => [
    text(`Employer${suffix}`, 1, 60, y, 200),
    text(`Employer Phone${suffix}`, 1, 300, y, 120),
    text(`Supervisor${suffix}`, 1, 60, y - 20, 200),
    text(`Job Title${suffix}`, 1, 300, y - 20, 150),
    text(`Start Date${suffix}`, 1, 60, y - 40, 80),
    text(`End Date${suffix}`, 1, 160, y - 40, 80),
    text(`Starting Pay${suffix}`, 1, 260, y - 40, 60),
    text(`Ending Pay${suffix}`, 1, 340, y - 40, 60),
  ];
  return [
    // Page 1: personal details.
    text('Date', 0, 420, top, 100),
    text('First Name', 0, 60, top - 30, 120),
    text('MI', 0, 190, top - 30, 20, { maxLength: 1 }),
    text('Last Name', 0, 220, top - 30, 150),
    text('Other names used', 0, 60, top - 50, 300),
    text('Street Address', 0, 60, top - 70, 250),
    text('Apt/Unit', 0, 320, top - 70, 60),
    text('City', 0, 60, top - 90, 120),
    { name: 'State', type: 'dropdown', value: '', options: ['', 'MI', 'NV', 'OH'], pageIndex: 0, rect: { x: 190, y: top - 90, width: 40, height: 14 } },
    text('Zip', 0, 240, top - 90, 60),
    text('Home Phone', 0, 60, top - 110, 100),
    text('Cell Phone', 0, 170, top - 110, 100),
    text('Email', 0, 280, top - 110, 200),
    text('Date of Birth', 0, 60, top - 130, 100),
    text('Social Security Number', 0, 170, top - 130, 120),
    text('Office Use Only', 0, 300, top - 130, 120, { readOnly: true }),
    text('Position Desired', 0, 60, top - 150, 200),
    text('Emergency Contact Name', 0, 60, top - 170, 200),

    // Page 2: employers 1-3, numbered three different ways.
    ...employer('', top),
    text('Reason for Leaving', 1, 60, top - 60, 300),
    ...employer('_2', top - 120),
    text('Reason for Leaving (2)', 1, 60, top - 180, 300),
    ...employer(' 3', top - 240),
    text('Reason for Leaving (3)', 1, 60, top - 300, 300),
    radio('May we contact employer 1', 1, top - 80, [{ option: 'Yes', x: 420 }, { option: 'No', x: 460 }]),

    // Page 3: education, references, yes/no questions, signature.
    text('High School Name', 2, 60, top, 200),
    radio('High School Graduated', 2, top, [{ option: 'Yes', x: 300 }, { option: 'No', x: 340 }]),
    text('College Name', 2, 60, top - 20, 200),
    text('Degree', 2, 280, top - 20, 80),
    text('Major', 2, 380, top - 20, 100),
    text('Reference 1 Name', 2, 60, top - 60, 150),
    text('Reference 1 Phone', 2, 220, top - 60, 100),
    text('Reference 1 Relationship', 2, 330, top - 60, 120),
    text('Reference 2 Name', 2, 60, top - 80, 150),
    text('Reference 2 Phone', 2, 220, top - 80, 100),
    text('Reference 2 Years Known', 2, 330, top - 80, 60),
    radio('Legally eligible to work', 2, top - 120, [{ option: 'Yes', x: 300 }, { option: 'No', x: 340 }]),
    // Options named Choice1/Choice2; the printed word beside each says which is which.
    radio('Group5', 2, top - 140, [{ option: 'Choice1', label: 'Yes', x: 300 }, { option: 'Choice2', label: 'No', x: 340 }],
      { question: 'Are you at least 18 years of age?' }),
    check('Overtime Yes', 2, 300, top - 160),
    check('Overtime No', 2, 340, top - 160),
    check('Check Box 7', 2, 300, top - 180, { label: 'yes', question: 'Are you willing to take a drug test?' }),
    check('Check Box 8', 2, 340, top - 180, { label: 'no' }),
    radio('Convicted of a felony', 2, top - 200, [{ option: 'Yes', x: 300 }, { option: 'No', x: 340 }]),
    radio('Relatives employed here', 2, top - 220, [{ option: 'Yes', x: 300 }, { option: 'No', x: 340 }]),
    check('Weekends', 2, 60, top - 240),
    { name: 'Applicant Signature', type: 'signature', value: '', pageIndex: 2, rect: { x: 60, y: 100, width: 250, height: 20 } },
    text('Signature Date', 2, 330, 100, 100),
    text('Date 2', 2, 450, 100, 80),
  ];
}

/** The same employer blocks, but every box is "TextN" and only the printed labels say what they are. */
export function positionOnlyForm(): MapperField[] {
  const out: MapperField[] = [];
  let n = 1;
  const top = 700;
  for (let block = 0; block < 3; block += 1) {
    const y = top - block * 90;
    const box = (label: string, x: number, dy: number, width = 150) =>
      out.push(text(`Text${n++}`, 0, x, y - dy, width, { label, section: 'EMPLOYMENT HISTORY' }));
    box('Company', 60, 0, 220);
    box('Phone', 330, 0, 100);
    box('Address', 60, 20, 300);
    box('Supervisor', 60, 40);
    box('Job title', 250, 40);
    box('From', 60, 60, 60);
    box('To', 140, 60, 60);
    box('Reason for leaving', 220, 60, 200);
  }
  return out;
}
