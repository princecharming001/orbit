import { describe, expect, it } from 'vitest';
import { theirWords } from '../drafts/phrasing';
import { questionsFor } from '../drafts/register';
import { firmKindOf, sectorOf } from '../drafts/sector';
import {
  contextText,
  type DraftContext,
  earliestFor,
  generateDraft,
  LINKEDIN_NOTE_TARGET,
  proposeWindows,
  rereadTime,
} from '../drafts/templates';
import { validateDraft } from '../drafts/validate';
import { defaultStyleCard } from '../style/card';
import type { PersonFact } from '../types';

/**
 * Regressions for the patterns an expert panel found across 300 generated drafts (round 1 of the drafts review):
 * each test pins the root cause, not one draft.
 */

const NOW = new Date('2026-10-07T14:00:00Z'); // Wednesday
const fact = (id: string, type: PersonFact['type'], text: string): PersonFact => ({
  id,
  userId: 'u',
  personId: 'p',
  type,
  text,
  sourceTable: 'notes',
  sourceId: 'n',
  confidence: 0.8,
  occurredAt: '2026-09-30T00:00:00Z',
  createdAt: '',
});

type PersonOver = Partial<DraftContext['person']>;
const base = (over: Partial<DraftContext> = {}, person: PersonOver = {}): DraftContext => ({
  user: {
    firstName: 'Alex',
    lastName: 'Rivera',
    fullName: 'Alex Rivera',
    school: 'Cornell University',
    gradYear: 2028,
    degree: 'BS',
    majors: ['Computer Science'],
    cycleLabel: 'Summer 2027 internship',
    targetFunctions: ['swe'],
    timezone: 'America/New_York',
    pastOrgs: [],
  },
  styleCard: defaultStyleCard('warm', 'Alex'),
  person: {
    firstName: 'Priya',
    lastName: 'Patel',
    fullName: 'Priya Patel',
    title: 'Software Engineer',
    org: 'Stripe',
    isAlumni: true,
    relationshipType: 'alumni',
    strength: 0.3,
    ...person,
  },
  facts: [],
  kind: 'outreach',
  channel: 'gmail',
  now: NOW,
  seed: 'p1',
  ...over,
});
const issuesOf = (ctx: DraftContext, body?: string) => {
  const d = generateDraft(ctx);
  return validateDraft(
    { ...d, body: body ?? d.body },
    {
      kind: ctx.kind,
      facts: ctx.facts,
      allowedUrls: [],
      recipientFirstName: ctx.person.firstName,
      recipientFullName: ctx.person.fullName,
      channel: ctx.channel,
      context: contextText(ctx),
    },
  );
};
const SEEDS = Array.from({ length: 24 }, (_, i) => `seed-${i}`);

describe('confirming a time they proposed', () => {
  const thread = (startIso: string, lastInboundAt?: string): DraftContext['thread'] => ({
    lastInboundBody: 'Sure, does Thursday at 3pm work?',
    lastInboundAt,
    lastSignal: 'scheduling_proposal',
    proposedTimes: [{ startIso, raw: 'Thursday at 3pm' }],
    inThread: true,
  });
  it('confirms the day and time in their words when the stored time disagrees with them', () => {
    // stored: Friday Oct 9 at 11am EDT; they wrote "Thursday at 3pm" on Tuesday Oct 6
    const d = generateDraft(
      base({ kind: 'reply', thread: thread('2026-10-09T15:00:00Z', '2026-10-06T16:00:00Z') }),
    );
    // their words, with the zone the invite will use said once (panel round 3)
    expect(d.body).toMatch(/Thursday, Oct 8 at 3pm works\. I'll send a calendar invite for 3pm Eastern/);
    expect(d.body).not.toMatch(/Friday|11am/);
  });
  it('keeps a stored time that matches the words', () => {
    const d = generateDraft(
      base({ kind: 'reply', thread: thread('2026-10-08T19:00:00Z', '2026-10-06T16:00:00Z') }),
    );
    expect(d.body).toMatch(/Thursday, Oct 8 at 3pm works/);
  });
  it('without the moment they wrote it, a weekday that contradicts the stored day is confirmed as written', () => {
    const d = generateDraft(base({ kind: 'reply', thread: thread('2026-10-09T15:00:00Z') }));
    expect(d.body).toMatch(/Thursday at 3pm works\./);
    expect(d.body).not.toMatch(/Friday/);
    expect(
      rereadTime({ startIso: '2026-10-09T15:00:00Z', raw: 'Thursday at 3pm' }, undefined, 'America/New_York'),
    ).toMatchObject({ unreadable: true });
  });
});

describe('nurture', () => {
  it('never ties the update to their advice, and never asks a question before "No reply needed"', () => {
    const facts = [
      fact('a', 'advice', 'the key is knowing one deal on our coverage list cold before superday'),
      fact('h', 'hook', 'they are migrating the team to a new deployment system this quarter'),
    ];
    for (const seed of SEEDS) {
      const d = generateDraft(
        base(
          {
            kind: 'nurture',
            facts,
            seed,
            update: 'I accepted a spring research position with my professor',
            chat: { completedAt: '2026-08-20T15:00:00Z' },
          },
          { title: 'Software Engineer', org: 'Stripe' },
        ),
      );
      expect(d.body).not.toMatch(/big part of|because of your|thanks to your/i);
      expect(d.body).not.toMatch(/\?/);
      expect(d.body).toMatch(/No need to reply\./);
    }
  });
  it('never mentions a live deal or a fundraise to a banker or an investor', () => {
    for (const [title, org, hook] of [
      ['Managing Director', 'J.P. Morgan', 'their group is closing a large software take-private this month'],
      ['General Partner', 'Founders Fund', 'they are raising a new early-stage fund this fall'],
    ] as const) {
      const d = generateDraft(
        base(
          {
            kind: 'nurture',
            facts: [fact('h', 'hook', hook)],
            update: 'I accepted a spring research position',
            chat: { completedAt: '2026-08-20T15:00:00Z' },
          },
          { title, org },
        ),
      );
      expect(d.body).not.toMatch(/take-private|raising|fund this fall/);
      // the stock "Hope things are going well at <firm>" is gone (CH-40): the note keeps the student's own update
      expect(d.body).not.toMatch(/Hope things are going well/);
      expect(d.body).toMatch(/spring research position/);
    }
  });
  it('a check-in with nothing to say is still ready to send, with a line about them', () => {
    const d = generateDraft(
      base(
        {
          kind: 'nurture',
          chat: { completedAt: '2026-08-20T15:00:00Z' },
          newAffiliation: { title: 'Staff Engineer', org: 'Datadog', since: '2026-08-01' },
        },
        { org: 'Datadog' },
      ),
    );
    expect(d.needsInput).toEqual([]);
    expect(d.body).toMatch(/Wanted to check in since we talked in August\./);
    expect(d.body).toMatch(/Hope the new role as a staff engineer is going well\./);
    expect(d.opening).toBe('');
  });
});

describe('referral ask', () => {
  const asked = (offer: string, over: Partial<DraftContext> = {}) =>
    generateDraft(
      base({
        kind: 'referral_ask',
        facts: [fact('o', 'offer', offer)],
        chat: { completedAt: '2026-09-20T15:00:00Z' },
        targetCompany: { name: 'Stripe', roleLabel: 'Software Engineering Intern' },
        ...over,
      }),
    );
  it('cites an offer only when it was an offer to refer, and never recasts another offer as one', () => {
    for (const offer of [
      'offered to do a practice case with me before first rounds',
      'offered to share the memo template their team uses',
      'offered to tell me which desks take interns',
    ]) {
      const d = asked(offer);
      expect(d.body).not.toMatch(/kindly offered|practice case|memo template|desks|hiring manager/);
      expect(d.body).toMatch(/Thanks again for talking with me/);
    }
    // an intro they offered is what the student asks for, never a referral they did not offer (drafts panel round 2)
    const intro = asked('offered to introduce me to their hiring manager').body;
    expect(intro).toMatch(
      // a third party's role stays theirs: "the hiring manager", never the recipient's boss (panel round 3)
      /you kindly offered to introduce me to the hiring manager\. I'd love to take you up on that/,
    );
    expect(intro).not.toMatch(/refer me|referral/);
    expect(asked('offered to refer me once I have picked a team').body).toMatch(
      /you kindly offered to refer me once I'd picked a team, so I wanted to follow up/,
    );
  });
  it('drops the boilerplate: no time estimate, no "has your name on it", no form-field credential', () => {
    const d = generateDraft(
      base({
        kind: 'referral_ask',
        user: { ...base().user, credibility: 'built a reconciliation service for card transactions in Go' },
        chat: { completedAt: '2026-09-20T15:00:00Z' },
        targetCompany: { name: 'Stripe', roleLabel: 'Software Engineering Intern' },
      }),
    );
    expect(d.body).not.toMatch(
      /ready to send|couple of minutes|has your name on it|Most relevant thing I've done:/,
    );
    // never stapled on as "For context" (drafts panel round 2), but one sentence of fit for the role (round 3)
    expect(d.body).not.toMatch(/For context/);
    expect(d.body).toMatch(/Most relevant to the role, I built a reconciliation service/);
  });
  it('asks for the posting when they asked for it', () => {
    const d = asked('offered to refer me once I have picked a team', {
      thread: { lastInboundBody: "Once you've picked a team, send me the posting and I'll put you in." },
    });
    // no link on record yet: the note says it follows, so it is ready to send now
    expect(d.needsInput).not.toContain('posting');
    expect(d.body).toMatch(/I'll follow up with the team I picked and the link to the posting/);
    const withLink = asked('offered to refer me once I have picked a team', {
      thread: { lastInboundBody: "Once you've picked a team, send me the posting and I'll put you in." },
      targetCompany: {
        name: 'Stripe',
        roleLabel: 'Software Engineering Intern',
        link: 'https://stripe.com/jobs/1',
      },
    });
    expect(withLink.needsInput).toEqual(['resume']);
    expect(withLink.body).toMatch(/https:\/\/stripe\.com\/jobs\/1/);
  });
  it('never invents a role the firm does not hire for', () => {
    const d = generateDraft(
      base(
        { kind: 'referral_ask', chat: { completedAt: '2026-04-23T15:00:00Z' } },
        { title: 'Engagement Manager', org: 'McKinsey & Company', isAlumni: false },
      ),
    );
    // their side of the firm does not hire for the student's target: the note is the check-in (panel round 3)
    expect(d.kind).toBe('nurture');
    expect(d.body).not.toMatch(/software engineering|refer|check-in fits better/i);
    // a firm that does hire for it, with no role on record: "the internship", never a guessed role or a blank
    const fits = generateDraft(
      base({ kind: 'referral_ask', chat: { completedAt: '2026-04-23T15:00:00Z' } }, { isAlumni: false }),
    );
    expect(fits.needsInput).not.toContain('role');
    expect(fits.body).toMatch(/the internship at/);
  });
  it('an application already in is not "before I submit", and a friend is not reintroduced', () => {
    const d = generateDraft(
      base(
        {
          kind: 'referral_ask',
          targetCompany: { name: 'Stripe', roleLabel: 'Software Engineering Intern', applied: true },
        },
        { relationshipType: 'friend', strength: 0.7 },
      ),
    );
    expect(d.body).not.toMatch(/before I submit|I'm a junior/);
    expect(d.body).toMatch(/I've applied for the Software Engineering Intern role at Stripe/);
  });
});

describe('outreach register', () => {
  const people: [string, string, string | undefined][] = [
    ['Managing Director', 'J.P. Morgan', 'Leveraged Finance'],
    ['Vice President', 'Morgan Stanley', 'Healthcare'],
    ['Partner', 'Jump Trading', undefined],
    ['Head of Quantitative Research', 'Hudson River Trading', undefined],
    ['General Partner', 'Founders Fund', undefined],
    ['Principal', 'Lightspeed Venture Partners', undefined],
    ['Partner', 'McKinsey & Company', 'Healthcare practice'],
    ['Co-founder and CEO', 'Pylon', undefined],
    ['Vice President of Engineering', 'Apple', undefined],
  ];
  it('never asks a senior person about their first year or a new hire, nor a non-consultant about staffing', () => {
    for (const [title, org, group] of people)
      for (const seed of SEEDS) {
        const d = generateDraft(base({ seed }, { title, org, group, isAlumni: true }));
        const text = `${d.body}\n${d.bodyShort ?? ''}`;
        expect(text, `${title} ${org}`).not.toMatch(
          /first year|first few months|new hire|how recruiting went|path to (a|an) [a-z ]+ role/,
        );
        if (!/McKinsey/.test(org)) expect(text, `${title} ${org}`).not.toMatch(/staffed|staffing|the office/);
        if (!/J\.P\.|Morgan Stanley/.test(org)) expect(text).not.toMatch(/over the others|other groups/);
      }
  });
  it('a quant partner and a venture partner are finance, not consulting', () => {
    expect(sectorOf({ title: 'Partner', org: 'Jump Trading' })).toBe('finance');
    expect(firmKindOf({ title: 'Partner', org: 'Jump Trading' }, 'finance')).toBe('trading');
    expect(firmKindOf({ title: 'General Partner', org: 'Founders Fund' }, 'finance')).toBe('vc');
    expect(sectorOf({ title: 'Head of Quantitative Research', org: 'Hudson River Trading' })).toBe('finance');
  });
  it('groups and offices take their article and noun', () => {
    const qs = (title: string, org: string, group: string, sector: 'finance' | 'consulting' | 'tech') =>
      questionsFor({ title, org, group }, sector)
        .map((x) => x.q)
        .join(' | ');
    expect(qs('Consultant', 'Bain & Company', 'Boston office', 'consulting')).toMatch(/the Boston office/);
    expect(qs('Consultant', 'Bain & Company', 'Boston office', 'consulting')).not.toMatch(/on Boston office/);
    expect(qs('Associate', 'Andreessen Horowitz', 'fintech team', 'finance')).not.toMatch(
      / fintech team over/,
    );
    expect(qs('Analyst', 'Goldman Sachs', 'TMT', 'finance')).toMatch(/how you chose TMT/);
    const alum = generateDraft(
      base({ seed: 'g' }, { title: 'Vice President', org: 'Morgan Stanley', group: 'Healthcare' }),
    );
    expect(alum.body).not.toMatch(/Morgan Stanley's Healthcare(?! group)/);
    const meta = generateDraft(
      base({ seed: 'alum-0' }, { title: 'Software Engineer', org: 'Meta', group: 'Ads Infrastructure' }),
    );
    expect(meta.body).not.toMatch(/Meta's Ads Infrastructure(?! team)/);
  });
  it('no stiff cleft frames, and at most one soft line after the ask', () => {
    for (const seed of SEEDS) {
      const d = generateDraft(base({ seed }));
      expect(d.body).not.toMatch(/What I'm trying to understand is|The thing I'd most like to ask about is/);
      const soft = [
        /work around your (calendar|schedule)/,
        /Whatever time suits you|Any time that works for you/,
        /understand if|No worries at all if|Totally understand/,
        /Thanks either way/,
      ].filter((re) => re.test(d.body)).length;
      expect(soft, d.body).toBeLessThanOrEqual(1);
    }
  });
  it('never opens with a full name, and a "Dear" letter has no contractions', () => {
    const d = generateDraft(
      base(
        {
          styleCard: defaultStyleCard('formal', 'Alex'),
          facts: [fact('c', 'connection', 'I heard you speak on the Cornell finance club panel last spring')],
        },
        {
          title: 'Managing Director',
          org: 'Evercore',
          fullName: 'Elena Rossi',
          firstName: 'Elena',
          isAlumni: false,
          relationshipType: 'cold',
          strength: 0,
        },
      ),
    );
    expect(d.body).toMatch(/^Dear Elena,/);
    expect(d.body).not.toMatch(/Elena Rossi|\bI'm\b|\bI'd\b/);
  });
  it('someone the student already met is not introduced to cold', () => {
    const d = generateDraft(
      base({ chat: { completedAt: '2026-06-10T15:00:00Z' } }, { title: 'Consultant', org: 'Bain & Company' }),
    );
    expect(d.body).toMatch(/Thanks again for talking with me in June/);
    expect(d.body).not.toMatch(/I saw that you went from|I'm a junior/);
  });
  it("the student's line about a post is followed up on, not left hanging", () => {
    const d = generateDraft(
      base(
        { facts: [fact('c', 'connection', 'I read your post about how your team runs deal reviews')] },
        { title: 'Analyst', org: 'Goldman Sachs', isAlumni: false },
      ),
    );
    // one question the post raises, never its title read back as the ask (drafts panel round 2)
    expect(d.body).toMatch(
      /I read your post about how your team runs deal reviews, and I've been wondering how much of that a summer analyst actually sees\./,
    );
    expect(d.body.match(/how your team runs deal reviews/g)).toHaveLength(1);
    // the ask names what it is about, never a dangling "it" (panel round 3)
    expect(d.body).toMatch(/minutes .*to talk about your post\?|could I ask you about your post\?/);
  });
  it('uses what they work on and, in tech, what the student built', () => {
    const d = generateDraft(
      base({
        facts: [fact('r', 'role_detail', 'They work on the card issuing platform')],
        user: { ...base().user, credibility: 'built a campus marketplace used by 800 students' },
      }),
    );
    // what they work on is the question, not a stacked "I noticed ..." line; what the student built is the reason
    // for writing, not "For context" (drafts panel round 2)
    // the role note is the line about them, said once, and the question it raises is the ask; never the note pasted
    // into "what working on X is like day to day" (panel round 3)
    expect(d.body).toMatch(
      /a fellow Cornellian (who works|and now work) on the card issuing platform at Stripe/,
    );
    expect(d.body).toMatch(/what part of that work an intern could realistically own/);
    expect(d.body).not.toMatch(/I noticed|I also saw that you work|day to day/);
    expect(d.body).toMatch(/I built a campus marketplace used by 800 students, and I'm recruiting for/);
    expect(d.claims.some((c) => c.factId === 'r')).toBe(true);
    // a banker does not get the brag
    const ib = generateDraft(
      base(
        { user: { ...base().user, credibility: 'built a campus marketplace used by 800 students' } },
        { title: 'Analyst', org: 'Goldman Sachs', group: 'TMT' },
      ),
    );
    expect(ib.body).not.toMatch(/marketplace/);
  });
  it('a referral is named, nothing the referrer said is invented', () => {
    for (const seed of SEEDS) {
      const d = generateDraft(base({ seed, chat: { referrerName: 'Mei Chen' } }, { isAlumni: false }));
      expect(d.body).not.toMatch(/say hello|right person to ask|mentioned you/);
      expect(d.body).toMatch(/Mei Chen suggested I/);
    }
  });
  it('a friend is not reintroduced or apologized to', () => {
    const d = generateDraft(
      base(
        { history: { lastAt: '2026-06-05T15:00:00Z', lastInbound: true, repliedEver: true } },
        { relationshipType: 'friend', strength: 0.7 },
      ),
    );
    expect(d.body).not.toMatch(/quick reminder|sorry it took me|I'm a junior/);
    // a friend's job is not "noticed", and an unnamed "note in June" is not how friends write (drafts panel round 2)
    expect(d.body).toMatch(
      /It's been a few months since we last caught up|It's been a while|Hope you've been well since we last caught up/,
    );
    expect(d.body).not.toMatch(/note in June|I noticed/);
    expect(d.body).toMatch(/^Hi Priya,[\s\S]*Thanks,\nAlex$/);
  });
});

describe('LinkedIn connection notes', () => {
  it('carry a plain question with a number, vary their opening, and never use the noun-phrase frame', () => {
    const openings = new Set<string>();
    for (const seed of SEEDS)
      for (const [title, org] of [
        ['Software Engineer', 'Pylon'],
        ['Managing Director', 'J.P. Morgan'],
        ['Consultant', 'McKinsey & Company'],
      ] as const) {
        const d = generateDraft(
          base({ seed, channel: 'linkedin' }, { title, org, linkedinConnected: false }),
        );
        const n = d.bodyShort!;
        expect(n.length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
        // a plain question with a number, or the student's own shape for a fellow alum: "... 15 min sometime?"
        expect(n).toMatch(
          /Would you have (15|20) minutes to talk about [^?]+\?|how you made the jump\. (15|20) min sometime\?/,
        );
        expect(n).not.toMatch(/be possible\?|for a few questions/);
        openings.add(n.split('.')[0]!.replace(/^Hi \w+, /, ''));
      }
    expect(openings.size).toBeGreaterThan(1);
  });
});

describe('closing loops', () => {
  it('a declined or unanswered intro is not thanked for "making it happen"', () => {
    for (const outcome of ['declined', 'no_reply'] as const) {
      const d = generateDraft(
        base({ kind: 'report_back', reportBack: { targetName: 'Lucas Fischer', outcome } }),
      );
      expect(d.body).not.toMatch(/making it happen/);
    }
    const spoke = generateDraft(
      base({
        kind: 'report_back',
        reportBack: { targetName: 'Lucas Fischer', outcome: 'spoke', when: 'on Tuesday' },
      }),
    );
    expect(spoke.body).toMatch(/making it happen/);
  });
  it('a stranger is not told "well deserved", and the employer they left is not named', () => {
    const d = generateDraft(
      base(
        {
          kind: 'congratulate',
          newAffiliation: {
            title: 'Managing Director',
            org: 'J.P. Morgan',
            since: '2026-09-27',
            previousOrg: 'Deloitte',
          },
        },
        { strength: 0.05, relationshipType: 'cold', isAlumni: false },
      ),
    );
    expect(d.body).not.toMatch(/well deserved/);
    // naming the employer they left reads as a job-change alert, and as being watched (panel round 3)
    expect(d.body).toMatch(/joined J\.P\. Morgan as a managing director/);
    expect(d.body).not.toMatch(/Deloitte/);
  });
  it('an intro request blurb names the target once and asks about the reason given', () => {
    const d = generateDraft(
      base(
        {
          kind: 'intro_request',
          target: {
            name: 'Lucas Fischer',
            firstName: 'Lucas',
            title: 'Engineering Manager',
            org: 'Evercore',
            why: 'their path from banking into product',
          },
        },
        // someone the student knows: the note goes with the ask (a thin tie is asked first, drafts/introAsk.ts)
        { relationshipType: 'friend', strength: 0.7 },
      ),
    );
    // the note speaks to Lucas, so it never names him in the third person
    expect(d.body).not.toMatch(/Lucas's/);
    expect(d.body).toMatch(/"Hi Lucas, [^"]*hear about your path from banking into product\."/);
  });
  it('thank-you turns their "our" into "your" and has no vague follow-up promise', () => {
    const d = generateDraft(
      base({
        kind: 'thank_you',
        facts: [
          fact('a', 'advice', 'the key is knowing one deal on our coverage list cold before superday'),
          fact('o', 'offer', 'offered to pass my resume to the summer analyst recruiting team'),
        ],
        chat: { completedAt: '2026-10-06T15:00:00Z' },
        promises: ['I will send my resume by Friday'],
      }),
    );
    expect(d.body).toMatch(/your coverage list/);
    expect(d.body).not.toMatch(/\bour coverage list|when the timing is right|anything I can do for you/);
    expect(theirWords('we hire in January for our desk')).toBe('you hire in January for your desk');
  });
  it('notes with nothing on record are still whole, and never feed the opening dedupe', () => {
    // no news on record: a check-in, not a congratulations on nothing named
    const c = generateDraft(base({ kind: 'congratulate' }));
    expect(c.body).toMatch(/I wanted to check in and see how things are going at \w+\./);
    expect(c.opening).toBe('');
    // nobody named: the ask is who they would suggest
    const i = generateDraft(base({ kind: 'intro_request' }));
    expect(i.body).toMatch(/Small ask\. Is there anyone at \w+ you'd suggest I talk to about/);
    expect(i.opening).toBe('');
  });
});

describe('scheduling window', () => {
  it('"next week" is answered with times next week, never tomorrow', () => {
    const nb = earliestFor('Send me a couple of times that work for you next week', NOW, 'America/New_York')!;
    expect(nb.toISOString()).toBe('2026-10-12T04:00:00.000Z');
    const ws = proposeWindows([], NOW, 'America/New_York', { notBefore: nb });
    expect(ws.length).toBe(2);
    for (const w of ws) expect(new Date(w.startIso).getTime()).toBeGreaterThanOrEqual(nb.getTime());
    expect(earliestFor('happy to chat, let me know what works', NOW, 'America/New_York')).toBeUndefined();
  });
});

describe('validator false positives', () => {
  it('a group called Leveraged Finance is not the banned word, but "leverage" still is', () => {
    const ctx = base({}, { title: 'Managing Director', org: 'J.P. Morgan', group: 'Leveraged Finance' });
    expect(issuesOf(ctx).filter((x) => x.code === 'banned_phrase')).toEqual([]);
    expect(
      issuesOf(
        ctx,
        'Hi Priya,\n\nI hope to leverage my background. Would you have 15 minutes?\n\nBest,\nAlex',
      ).some((x) => x.code === 'banned_phrase'),
    ).toBe(true);
  });
  it('a short connection note is not "too short", a recruiter question needs no call length', () => {
    const note = base({ channel: 'linkedin' }, { linkedinConnected: false });
    const d = generateDraft(note);
    expect(issuesOf(note, d.bodyShort).filter((x) => x.code === 'too_short')).toEqual([]);
    const rec = base(
      {},
      { title: 'University Recruiter', org: 'Ramp', relationshipType: 'recruiter', strength: 0 },
    );
    expect(issuesOf(rec).filter((x) => x.code === 'ask_without_number')).toEqual([]);
  });
  it('a link Orbit has on record is not an unknown URL', () => {
    const ctx = base({
      kind: 'referral_ask',
      chat: { completedAt: '2026-09-20T15:00:00Z' },
      targetCompany: {
        name: 'Stripe',
        roleLabel: 'Software Engineering Intern',
        link: 'https://stripe.com/jobs/1',
      },
    });
    expect(issuesOf(ctx).filter((x) => x.code === 'unknown_url')).toEqual([]);
  });
});
