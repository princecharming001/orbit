import { describe, expect, it } from 'vitest';
import { type DraftContext, generateDraft } from '../drafts/templates';
import { defaultStyleCard } from '../style/card';

/**
 * Drafts that say only what is true of the thread (QA audit CH-12, CH-40): a request is answered with a yes, not
 * "good question"; a booked or answered chat is never opened with a cold intro; a bare fragment is not passed off as
 * the student's story; a check-in does not carry a stock sentence.
 */

const NOW = new Date('2026-10-06T10:00:00Z');
const base = (over: Partial<DraftContext> = {}, user: Partial<DraftContext['user']> = {}): DraftContext => ({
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
    ...user,
  },
  styleCard: defaultStyleCard('warm', 'Alex'),
  person: {
    firstName: 'Maya',
    lastName: 'Chen',
    fullName: 'Maya Chen',
    title: 'Software Engineer',
    org: 'Stripe',
    isAlumni: true,
    relationshipType: 'alumni',
    strength: 0.3,
  },
  facts: [],
  kind: 'reply',
  channel: 'gmail',
  now: NOW,
  seed: 'maya',
  ...over,
});

describe('a reply answers what the last message said (CH-12)', () => {
  const thread = (body: string, asks: string[]): DraftContext['thread'] => ({
    lastInboundBody: body,
    lastInboundAt: '2026-10-05T12:00:00Z',
    lastSignal: 'referral_offer',
    asksOfUser: asks,
    inThread: true,
  });

  it('a request ("send me the posting") is answered with a yes, never "good question"', () => {
    for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const d = generateDraft(
        base({
          seed,
          thread: thread(
            "Of course. Once you've picked a team, send me the posting and I'll put your name in with the recruiter.",
            ["Once you've picked a team, send me the posting and I'll put your name in with the recruiter."],
          ),
        }),
      );
      expect(d.body).toMatch(/Will do/);
      expect(d.body).not.toMatch(/Good question/i);
    }
  });

  it('a real question is still taken up on the call', () => {
    const d = generateDraft(
      base({
        thread: thread('Which team are you most interested in?', ['Which team are you most interested in?']),
      }),
    );
    expect(d.body).toMatch(/Good question/);
    expect(d.body).not.toMatch(/Will do/);
  });
});

describe('a first message is never a cold intro to someone already in touch (CH-12)', () => {
  it('a call that is already booked is confirmed, not introduced again', () => {
    const d = generateDraft(
      base({
        kind: 'outreach',
        chat: { upcomingAt: '2026-10-07T15:30:00Z' },
        busy: [{ startIso: '2026-10-07T15:30:00Z', withPerson: true }],
      }),
    );
    expect(d.kind).toBe('reply');
    expect(d.body).toMatch(/I have us down for/);
    expect(d.body).not.toMatch(/found you|came across|I'm a (junior|sophomore|senior|freshman)/i);
  });

  it('a schedule note to someone whose call is booked does not offer new times', () => {
    const d = generateDraft(
      base({
        kind: 'schedule',
        chat: { upcomingAt: '2026-10-07T15:30:00Z' },
        busy: [{ startIso: '2026-10-07T15:30:00Z', withPerson: true }],
      }),
    );
    expect(d.body).toMatch(/I have us down for/);
    expect(d.body).not.toMatch(/What times work|Would either of these work/);
  });

  it('someone who already answered gets a check-in or a reply, not a first message', () => {
    const d = generateDraft(
      base({
        kind: 'outreach',
        thread: {
          lastInboundBody: 'Good luck with the search.',
          lastInboundAt: '2026-06-01T12:00:00Z',
          firstOutboundAt: '2026-05-20T12:00:00Z',
          lastSignal: 'thanks',
          inThread: true,
        },
      }),
    );
    expect(d.kind).toBe('nurture');
    expect(d.body).not.toMatch(/I'm a (junior|sophomore|senior|freshman)/i);
  });

  it('a mass email the student never answered is no answer: the first message is still a first message', () => {
    // a club's "thanks for coming last night" to a list: nothing was ever written to them, so no "thanks again for your help"
    const d = generateDraft(
      base({
        kind: 'outreach',
        thread: {
          lastInboundBody: 'Hi all, thanks for coming last night. Slides attached.',
          lastInboundAt: '2026-09-21T12:00:00Z',
          lastSignal: 'thanks',
          inThread: true,
        },
      }),
    );
    expect(d.kind).toBe('outreach');
    expect(d.body).not.toMatch(/thanks again|traded emails|emailed before/i);
  });
});

describe('the student in their own words (CH-12, PP-27)', () => {
  const cold = (user: Partial<DraftContext['user']>) =>
    generateDraft(
      base(
        {
          kind: 'outreach',
          person: {
            firstName: 'Jordan',
            lastName: 'Moreno',
            fullName: 'Jordan Moreno',
            title: 'Operations Manager',
            org: 'Acme Logistics',
            isAlumni: false,
            relationshipType: 'unknown',
            strength: 0.1,
          },
        },
        user,
      ),
    );

  it('a bare fragment of a proud-of line is not written into the message', () => {
    const d = cold({ proudOf: 'Shipping things people use. The marketplace started as a weekend project.' });
    expect(d.body).not.toMatch(/shipping things people use/i);
  });

  it('a story that starts with who they are does not say it a second time', () => {
    const d = cold({
      story:
        "I'm a junior at Cornell studying computer science. I interned at Brex building a reconciliation service.",
    });
    const said = d.body.match(/I'm a junior at Cornell studying computer science/g) ?? [];
    expect(said.length).toBeLessThanOrEqual(1);
  });

  it('a concrete line with a number or a real sentence still is', () => {
    const d = cold({
      proudOf: 'I rebuilt the food pantry ordering system and cut wait times from 40 minutes to 10.',
    });
    expect(d.body).toMatch(/food pantry/);
  });
});

describe('a check-in carries no stock sentence (CH-40)', () => {
  it('no "Hope things are going well at <firm>" and no double punctuation', () => {
    const d = generateDraft(base({ kind: 'nurture', chat: { completedAt: '2026-08-20T15:00:00Z' } }, {}));
    expect(d.body).not.toMatch(/Hope things are going well/);
    expect(d.body).not.toMatch(/\.\.|\?\./);
  });
});

describe('the subject of a first message (PP-27)', () => {
  const subjectFor = (org: string, isAlumni: boolean) =>
    generateDraft(
      base({
        kind: 'outreach',
        person: {
          firstName: 'Maya',
          lastName: 'Chen',
          fullName: 'Maya Chen',
          title: 'Program Manager',
          org,
          isAlumni,
          relationshipType: isAlumni ? 'alumni' : 'unknown',
          strength: 0.2,
        },
      }),
    ).subject ?? '';

  it('a company name too long for a subject is left out, never cut in the middle of its name', () => {
    for (const isAlumni of [true, false]) {
      const s = subjectFor('The International Association of Machinists and Aerospace Workers', isAlumni);
      expect(s).not.toMatch(/International|Association|Machinists/);
      expect(s.length).toBeLessThanOrEqual(45);
      expect(s).not.toMatch(/\b(on|about|to|of|the|your)$/i);
    }
  });

  it('a name that fits stays in the subject', () => {
    expect(subjectFor('Massachusetts General Hospital', true)).toMatch(/Massachusetts General Hospital/);
    expect(subjectFor('Stripe', true)).toMatch(/Stripe/);
  });
});
