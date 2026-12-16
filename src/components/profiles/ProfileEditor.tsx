import React from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { generateId } from '../../utils/crypto';
import {
  emptyCertification, emptyCollege, emptyEmployer, emptyReference, LIMITS, YES_NO_QUESTIONS,
  type Address, type Profile, type YesNo,
} from '../../engine/profiles/schema';
import { AreaField, buttonClass, Grid, Group, iconButtonClass, TextField, YesNoField } from './inputs';

export type Section = 'personal' | 'education' | 'employment' | 'references' | 'answers';

export const SECTIONS: { id: Section; label: string }[] = [
  { id: 'personal', label: 'Personal' },
  { id: 'education', label: 'Education' },
  { id: 'employment', label: 'Employment' },
  { id: 'references', label: 'References' },
  { id: 'answers', label: 'Yes/no answers' },
];

/** Applies a change to a copy of the profile. */
export type Edit = (change: (draft: Profile) => void) => void;

const S = LIMITS.short;
const M = LIMITS.medium;
const L = LIMITS.long;

export const SSN_NOTE = 'Your Social Security number is never saved. Type it into the form yourself.';

function move<T>(list: T[], index: number, by: number) {
  const target = index + by;
  if (target < 0 || target >= list.length) return;
  [list[index], list[target]] = [list[target], list[index]];
}

function AddressFields({ value, onChange }: { value: Address; onChange: (key: keyof Address, text: string) => void }) {
  return (
    <Grid>
      <TextField wide label="Street" value={value.street} maxLength={M} onChange={text => onChange('street', text)} />
      <TextField wide label="Apartment, suite or unit" value={value.line2} maxLength={M} onChange={text => onChange('line2', text)} />
      <TextField label="City" value={value.city} maxLength={S} onChange={text => onChange('city', text)} />
      <TextField label="State" value={value.state} maxLength={S} placeholder="MI" onChange={text => onChange('state', text)} />
      <TextField label="ZIP code" value={value.zip} maxLength={S} onChange={text => onChange('zip', text)} />
      <TextField label="Country" value={value.country} maxLength={S} hint="Leave empty for the U.S." onChange={text => onChange('country', text)} />
    </Grid>
  );
}

function Personal({ profile, edit }: { profile: Profile; edit: Edit }) {
  const p = profile.personal;
  const set = (key: 'fullName' | 'firstName' | 'middleName' | 'lastName' | 'otherNames' | 'email' | 'dateOfBirth') =>
    (text: string) => edit(draft => { draft.personal[key] = text; });
  const hasMailing = Object.values(p.mailingAddress).some(text => text.trim());
  return (
    <div className="space-y-4">
      <p className="rounded-lg border border-emerald-400/20 bg-emerald-400/[0.06] px-3 py-2 text-xs text-emerald-100/90">{SSN_NOTE}</p>
      <Group title="Name">
        <Grid>
          <TextField label="First name" value={p.firstName} maxLength={S} onChange={set('firstName')} />
          <TextField label="Middle name" value={p.middleName} maxLength={S} onChange={set('middleName')} />
          <TextField label="Last name" value={p.lastName} maxLength={S} onChange={set('lastName')} />
          <TextField label="Full name" value={p.fullName} maxLength={S} hint="Leave empty to use first, middle and last." onChange={set('fullName')} />
          <TextField wide label="Other names used (maiden name, nicknames)" value={p.otherNames} maxLength={M} onChange={set('otherNames')} />
        </Grid>
      </Group>
      <Group title="Home address">
        <AddressFields value={p.address} onChange={(key, text) => edit(draft => { draft.personal.address[key] = text; })} />
      </Group>
      <Group title="Mailing address" note="Only if mail goes somewhere else.">
        <details open={hasMailing} className="group">
          <summary className="cursor-pointer text-xs text-white/60 hover:text-white">{hasMailing ? 'Mailing address' : 'Add a different mailing address'}</summary>
          <div className="pt-3">
            <AddressFields value={p.mailingAddress} onChange={(key, text) => edit(draft => { draft.personal.mailingAddress[key] = text; })} />
          </div>
        </details>
      </Group>
      <Group title="Contact">
        <Grid>
          <TextField type="tel" label="Mobile phone" value={p.phones.mobile} maxLength={S} onChange={text => edit(draft => { draft.personal.phones.mobile = text; })} />
          <TextField type="tel" label="Home phone" value={p.phones.home} maxLength={S} hint="Forms asking for a home phone get your mobile if this is empty." onChange={text => edit(draft => { draft.personal.phones.home = text; })} />
          <TextField type="tel" label="Work phone" value={p.phones.work} maxLength={S} onChange={text => edit(draft => { draft.personal.phones.work = text; })} />
          <TextField type="email" label="Email" value={p.email} maxLength={S} onChange={set('email')} />
          <TextField label="Date of birth (optional)" value={p.dateOfBirth} maxLength={S} placeholder="MM/DD/YYYY" hint="Many applications don't need it. Leave it empty if you prefer." onChange={set('dateOfBirth')} />
        </Grid>
      </Group>
    </div>
  );
}

function Education({ profile, edit }: { profile: Profile; edit: Edit }) {
  const e = profile.education;
  const hs = e.highSchool;
  const setHs = (key: 'name' | 'address' | 'city' | 'state' | 'year') => (text: string) => edit(draft => { draft.education.highSchool[key] = text; });
  return (
    <div className="space-y-4">
      <Group title="High school">
        <Grid>
          <TextField wide label="School name" value={hs.name} maxLength={M} onChange={setHs('name')} />
          <TextField wide label="Address" value={hs.address} maxLength={M} onChange={setHs('address')} />
          <TextField label="City" value={hs.city} maxLength={S} onChange={setHs('city')} />
          <TextField label="State" value={hs.state} maxLength={S} onChange={setHs('state')} />
          <TextField label="Year finished" value={hs.year} maxLength={S} onChange={setHs('year')} />
        </Grid>
        <YesNoField label="Graduated" value={hs.graduated} onChange={value => edit(draft => { draft.education.highSchool.graduated = value; })} />
        <YesNoField label="Have a GED" value={hs.ged} onChange={value => edit(draft => { draft.education.highSchool.ged = value; })} />
      </Group>

      {e.colleges.map((college, index) => {
        const setCollege = (key: 'name' | 'address' | 'city' | 'state' | 'degree' | 'major' | 'from' | 'to') =>
          (text: string) => edit(draft => { draft.education.colleges[index][key] = text; });
        return (
          <Group
            key={index}
            title={`College or trade school ${index + 1}`}
            actions={
              <button type="button" className={iconButtonClass} aria-label={`Remove college ${index + 1}`} title="Remove"
                onClick={() => edit(draft => { draft.education.colleges.splice(index, 1); })}>
                <Trash2 className="size-4" />
              </button>
            }
          >
            <Grid>
              <TextField wide label="School name" value={college.name} maxLength={M} onChange={setCollege('name')} />
              <TextField label="City" value={college.city} maxLength={S} onChange={setCollege('city')} />
              <TextField label="State" value={college.state} maxLength={S} onChange={setCollege('state')} />
              <TextField label="Degree or certificate" value={college.degree} maxLength={S} onChange={setCollege('degree')} />
              <TextField label="Major or course of study" value={college.major} maxLength={S} onChange={setCollege('major')} />
              <TextField label="From" value={college.from} maxLength={S} placeholder="MM/YYYY" onChange={setCollege('from')} />
              <TextField label="To" value={college.to} maxLength={S} placeholder="MM/YYYY" onChange={setCollege('to')} />
            </Grid>
            <YesNoField label="Graduated" value={college.graduated} onChange={value => edit(draft => { draft.education.colleges[index].graduated = value; })} />
          </Group>
        );
      })}
      <button type="button" className={buttonClass} disabled={e.colleges.length >= LIMITS.colleges}
        onClick={() => edit(draft => { draft.education.colleges.push(emptyCollege()); })}>
        <Plus className="size-4" /> Add college or trade school
      </button>

      {e.certifications.map((item, index) => {
        const setCert = (key: 'name' | 'issuer' | 'number' | 'expires') =>
          (text: string) => edit(draft => { draft.education.certifications[index][key] = text; });
        return (
          <Group
            key={index}
            title={`License or certification ${index + 1}`}
            actions={
              <button type="button" className={iconButtonClass} aria-label={`Remove license ${index + 1}`} title="Remove"
                onClick={() => edit(draft => { draft.education.certifications.splice(index, 1); })}>
                <Trash2 className="size-4" />
              </button>
            }
          >
            <Grid>
              <TextField wide label="Name" value={item.name} maxLength={M} placeholder="CNA, BLS, forklift" onChange={setCert('name')} />
              <TextField label="Issued by" value={item.issuer} maxLength={M} onChange={setCert('issuer')} />
              <TextField label="Number" value={item.number} maxLength={S} onChange={setCert('number')} />
              <TextField label="Expires" value={item.expires} maxLength={S} placeholder="MM/YYYY" onChange={setCert('expires')} />
            </Grid>
          </Group>
        );
      })}
      <button type="button" className={buttonClass} disabled={e.certifications.length >= LIMITS.certifications}
        onClick={() => edit(draft => { draft.education.certifications.push(emptyCertification()); })}>
        <Plus className="size-4" /> Add license or certification
      </button>

      <Group title="Skills and training">
        <Grid>
          <AreaField label="Skills" value={e.skills} maxLength={L} hint="Typing speed, languages, software, equipment." onChange={text => edit(draft => { draft.education.skills = text; })} />
          <AreaField label="Other training" value={e.otherTraining} maxLength={L} hint="Military, apprenticeships, workshops." onChange={text => edit(draft => { draft.education.otherTraining = text; })} />
        </Grid>
      </Group>
    </div>
  );
}

function Employment({ profile, edit }: { profile: Profile; edit: Edit }) {
  const jobs = profile.employment;
  return (
    <div className="space-y-4">
      <p className="text-xs text-white/50">Most recent job first, up to {LIMITS.employment}. Forms fill job 1, then job 2, in this order.</p>
      {jobs.map((job, index) => {
        const set = (key: Exclude<keyof typeof job, 'mayContact'>) => (text: string) => edit(draft => { draft.employment[index][key] = text; });
        return (
          <Group
            key={index}
            title={`Job ${index + 1}${job.employer.trim() ? `: ${job.employer.trim()}` : ''}`}
            actions={
              <>
                <button type="button" className={iconButtonClass} aria-label={`Move job ${index + 1} up`} title="Move up" disabled={index === 0}
                  onClick={() => edit(draft => move(draft.employment, index, -1))}>
                  <ArrowUp className="size-4" />
                </button>
                <button type="button" className={iconButtonClass} aria-label={`Move job ${index + 1} down`} title="Move down" disabled={index === jobs.length - 1}
                  onClick={() => edit(draft => move(draft.employment, index, 1))}>
                  <ArrowDown className="size-4" />
                </button>
                <button type="button" className={iconButtonClass} aria-label={`Remove job ${index + 1}`} title="Remove"
                  onClick={() => edit(draft => { draft.employment.splice(index, 1); })}>
                  <Trash2 className="size-4" />
                </button>
              </>
            }
          >
            <Grid>
              <TextField wide label="Employer" value={job.employer} maxLength={M} onChange={set('employer')} />
              <TextField wide label="Street address" value={job.address} maxLength={M} onChange={set('address')} />
              <TextField label="City" value={job.city} maxLength={S} onChange={set('city')} />
              <TextField label="State" value={job.state} maxLength={S} onChange={set('state')} />
              <TextField label="ZIP code" value={job.zip} maxLength={S} onChange={set('zip')} />
              <TextField type="tel" label="Phone" value={job.phone} maxLength={S} onChange={set('phone')} />
              <TextField label="Job title" value={job.jobTitle} maxLength={S} onChange={set('jobTitle')} />
              <TextField label="Supervisor" value={job.supervisor} maxLength={S} onChange={set('supervisor')} />
              <TextField label="From" value={job.from} maxLength={S} placeholder="MM/YYYY" onChange={set('from')} />
              <TextField label="To" value={job.to} maxLength={S} placeholder="MM/YYYY or Present" onChange={set('to')} />
              <TextField label="Starting pay" value={job.startingPay} maxLength={S} placeholder="$15.00/hr" onChange={set('startingPay')} />
              <TextField label="Ending pay" value={job.endingPay} maxLength={S} onChange={set('endingPay')} />
              <AreaField label="Duties" value={job.duties} maxLength={L} onChange={set('duties')} />
              <TextField wide label="Reason for leaving" value={job.reasonForLeaving} maxLength={M} onChange={set('reasonForLeaving')} />
            </Grid>
            <YesNoField label="They may contact this employer" value={job.mayContact} onChange={value => edit(draft => { draft.employment[index].mayContact = value; })} />
          </Group>
        );
      })}
      <button type="button" className={buttonClass} disabled={jobs.length >= LIMITS.employment}
        onClick={() => edit(draft => { draft.employment.push(emptyEmployer()); })}>
        <Plus className="size-4" /> {jobs.length ? 'Add another job' : 'Add a job'}
      </button>
    </div>
  );
}

function References({ profile, edit }: { profile: Profile; edit: Edit }) {
  const list = profile.references;
  return (
    <div className="space-y-4">
      <p className="text-xs text-white/50">Up to {LIMITS.references} people who are not relatives. Ask them first.</p>
      {list.map((reference, index) => {
        const set = (key: keyof typeof reference) => (text: string) => edit(draft => { draft.references[index][key] = text; });
        return (
          <Group
            key={index}
            title={`Reference ${index + 1}`}
            actions={
              <button type="button" className={iconButtonClass} aria-label={`Remove reference ${index + 1}`} title="Remove"
                onClick={() => edit(draft => { draft.references.splice(index, 1); })}>
                <Trash2 className="size-4" />
              </button>
            }
          >
            <Grid>
              <TextField label="Name" value={reference.name} maxLength={S} onChange={set('name')} />
              <TextField label="Relationship" value={reference.relationship} maxLength={S} placeholder="Former supervisor" onChange={set('relationship')} />
              <TextField type="tel" label="Phone" value={reference.phone} maxLength={S} onChange={set('phone')} />
              <TextField label="Years known" value={reference.yearsKnown} maxLength={S} onChange={set('yearsKnown')} />
            </Grid>
          </Group>
        );
      })}
      <button type="button" className={buttonClass} disabled={list.length >= LIMITS.references}
        onClick={() => edit(draft => { draft.references.push(emptyReference()); })}>
        <Plus className="size-4" /> Add a reference
      </button>
    </div>
  );
}

function Answers({ profile, edit }: { profile: Profile; edit: Edit }) {
  const d = profile.defaults;
  return (
    <div className="space-y-4">
      <Group title="Common questions" note="Answers left on Not set are never filled in.">
        <div className="divide-y divide-white/5">
          {YES_NO_QUESTIONS.map(question => (
            <YesNoField
              key={question.id}
              label={question.label}
              value={d.answers[question.id] ?? ''}
              onChange={value => edit(draft => { draft.defaults.answers[question.id] = value; })}
            />
          ))}
        </div>
      </Group>

      <Group title="Your own questions" note='Type a few words from the question, such as "work holidays". A question matches when it has all of them.'>
        {d.custom.map((item, index) => (
          <div key={item.id} className="flex flex-wrap items-end gap-2 border-t border-white/5 pt-3 first:border-t-0 first:pt-0">
            <div className="min-w-[12rem] flex-1">
              <TextField label={`Words to look for (${index + 1})`} value={item.question} maxLength={M}
                onChange={text => edit(draft => { draft.defaults.custom[index].question = text; })} />
            </div>
            <div className="min-w-[13rem]">
              <YesNoField label="Answer" value={item.answer} onChange={(value: YesNo) => edit(draft => { draft.defaults.custom[index].answer = value; })} />
            </div>
            <button type="button" className={iconButtonClass} aria-label={`Remove question ${index + 1}`} title="Remove"
              onClick={() => edit(draft => { draft.defaults.custom.splice(index, 1); })}>
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
        <button type="button" className={buttonClass} disabled={d.custom.length >= LIMITS.customAnswers}
          onClick={() => edit(draft => { draft.defaults.custom.push({ id: generateId('q'), question: '', answer: '' }); })}>
          <Plus className="size-4" /> Add a question
        </button>
      </Group>

      <Group title="Empty boxes" note="Some employers reject forms with blank boxes.">
        <Grid>
          <TextField label="Text for boxes that don't apply" value={d.naText} maxLength={20} placeholder="N/A"
            onChange={text => edit(draft => { draft.defaults.naText = text; })} />
        </Grid>
        <label className="flex items-start gap-2 text-sm text-white/80">
          <input type="checkbox" className="mt-1 accent-amber-300" checked={d.fillBlanksWithNA}
            onChange={event => edit(draft => { draft.defaults.fillBlanksWithNA = event.target.checked; })} />
          When auto-filling, also put this text in the boxes left empty
        </label>
      </Group>
    </div>
  );
}

export const ProfileEditor: React.FC<{ profile: Profile; section: Section; edit: Edit }> = ({ profile, section, edit }) => {
  switch (section) {
    case 'personal': return <Personal profile={profile} edit={edit} />;
    case 'education': return <Education profile={profile} edit={edit} />;
    case 'employment': return <Employment profile={profile} edit={edit} />;
    case 'references': return <References profile={profile} edit={edit} />;
    default: return <Answers profile={profile} edit={edit} />;
  }
};
