import { describe, expect, it } from 'vitest';
import { contactIn } from './contactAsk';

const NOW = new Date('2026-12-23T12:00:00Z');
const YES: [string, Record<string, unknown>, string][] = [
  ['investors at good firms i havent talked to', { contact: 'not_talked' }, 'investors at good firms'],
  ["investors I haven't talked to", { contact: 'not_talked' }, 'investors'],
  ['investors I haven’t talked to yet', { contact: 'not_talked' }, 'investors'],
  ["founders i have'nt spoken with", { contact: 'not_talked' }, 'founders'],
  ['founders I have not spoken to at Stripe', { contact: 'not_talked' }, 'founders at Stripe'],
  ["PMs in SF that I've never talked to", { contact: 'not_talked' }, 'PMs in SF'],
  ['PMs ive never met', { contact: 'not_talked' }, 'PMs'],
  ["people I haven't met in person", { contact: 'not_talked' }, 'people'],
  ["engineers I haven't had a call with", { contact: 'not_talked' }, 'engineers'],
  ['investors never talked to', { contact: 'not_talked' }, 'investors'],
  ["people I know but haven't talked to", { contact: 'not_talked' }, 'people I know'],
  ["who haven't I talked to at Stripe", { contact: 'not_talked' }, 'who at Stripe'],
  ['who have I not talked to at Stripe', { contact: 'not_talked' }, 'who at Stripe'],
  ["people I've yet to meet", { contact: 'not_talked' }, 'people'],
  ["investors I didn't talk to", { contact: 'not_talked' }, 'investors'],
  ["alumni at Google I haven't reached out to", { contact: 'not_contacted' }, 'alumni at Google'],
  ["alumni I haven't contacted", { contact: 'not_contacted' }, 'alumni'],
  ['alumni i havent messaged yet', { contact: 'not_contacted' }, 'alumni'],
  ["VCs that I haven't emailed", { contact: 'not_contacted' }, 'VCs'],
  ['recruiters not contacted yet', { contact: 'not_contacted' }, 'recruiters'],
  ["VCs in London who I haven't written to", { contact: 'not_contacted' }, 'VCs in London'],
  ["who haven't I reached out to at Notion", { contact: 'not_contacted' }, 'who at Notion'],
  ["investors I've talked to", { contact: 'talked' }, 'investors'],
  ['investors ive already spoken with', { contact: 'talked' }, 'investors'],
  ['founders I met', { contact: 'talked' }, 'founders'],
  ['who have I talked to at Google', { contact: 'talked' }, 'who at Google'],
  ['have I talked to any investors', { contact: 'talked' }, 'any investors'],
  ["people I've had a call with", { contact: 'talked' }, 'people'],
  ["investors I've reached out to", { contact: 'contacted' }, 'investors'],
  ["people I've messaged at Ramp", { contact: 'contacted' }, 'people at Ramp'],
  ['investors who never replied to me', { contact: 'no_reply' }, 'investors'],
  ["investors that didn't answer my email", { contact: 'no_reply' }, 'investors'],
  ['founders who ghosted me', { contact: 'no_reply' }, 'founders'],
  ["investors I haven't heard back from", { contact: 'no_reply' }, 'investors'],
  ["investors I've emailed but haven't talked to", { contact: 'no_reply' }, 'investors'],
  ['people I messaged who never got back to me', { contact: 'no_reply' }, 'people'],
  ["investors I haven't talked to in a year", { quietForDays: 365 }, 'investors'],
  ["investors I haven't talked to in over 6 months", { quietForDays: 180 }, 'investors'],
  ["people I haven't spoken to in a while", { quietForDays: 90 }, 'people'],
  ["people I haven't talked to recently", { quietForDays: 90 }, 'people'],
  ["people I haven't talked to since 2025", { quietForDays: 356 }, 'people'],
  ['investors I talked to this month', { talkedWithinDays: 30 }, 'investors'],
  ["investors I've spoken with in the last 3 weeks", { talkedWithinDays: 21 }, 'investors'],
  ['investors I emailed last week', { contact: 'contacted', talkedWithinDays: 14 }, 'investors'],
  ["people I've talked to but not in a year", { contact: 'talked', quietForDays: 365 }, 'people'],
];
const NO = [
  "founders who haven't talked to investors",
  'people who never replied to recruiters',
  'investors Sam has talked to',
  'people I should talk to',
  'who should I talk to next',
  'people who talked about climate',
  'I want to talk to investors',
  "I haven't talked to Sam",
  'have I talked to Priya',
  'draft a message to Sam',
  'people I can reach out to',
  'founders who have never raised',
  'investors who reached out to startups',
  'who can introduce me to investors',
  'people I know at Stripe',
  'people who write about AI',
  "engineers who haven't worked at Google",
  'message investors at Sequoia',
  "companies I haven't applied to",
  'email marketers in Austin',
  'contact information for Sam',
  'people I meet every week',
];

describe('contactIn', () => {
  it.each(YES)('%s', (text, rel, rest) => {
    expect(contactIn(text, NOW)).toEqual({ rel, rest });
  });
  it.each(NO)('sets nothing: %s', (text) => {
    expect(contactIn(text, NOW)).toBeUndefined();
  });
});
