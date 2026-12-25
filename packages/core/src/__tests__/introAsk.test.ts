import { describe, expect, it } from 'vitest';
import {
  carriesNote,
  introAskShape,
  noteIn,
  promisesNote,
  settleIntroAsk,
  withNote,
  withoutNotePromise,
} from '../drafts/introAsk';
import { type DraftContext, generateDraft } from '../drafts/templates';

const NOTE = 'Hi Sree, Anish is a junior at Berkeley. Anish would love 15 minutes to hear about your work.';

describe('a message that says a note is in it carries one, or does not say so', () => {
  it('tells a pointer to a note here from an offer to send one later', () => {
    for (const said of [
      "If so, here's a short note you could forward:",
      "There's a short note below you could forward.",
      "I've put together a blurb you can forward.",
      'A short note you can pass along is attached.',
      'I included a blurb below.',
      "Here's a quick intro you could send along.",
    ])
      expect(promisesNote(said), said).toBe(true);
    for (const said of [
      'I can send a two-line note you could forward.',
      'Happy to send a short note you could forward if so.',
      "If someone comes to mind, I'll send a blurb.",
      'Would you be comfortable introducing me to Sree?',
      "There's no rush on this.",
    ])
      expect(promisesNote(said), said).toBe(false);
  });

  it('the model kept the pointer and dropped the note: the note goes back where the message points', () => {
    const rewritten =
      'Hey Fardeen,\n\nQuick ask: would you be up for introducing me to Sree Nair at Rounds? I put together a short note you can forward.\n\nNo worries if not.\n\nAnish';
    expect(carriesNote(rewritten)).toBe(false);
    const out = settleIntroAsk(rewritten, NOTE);
    expect(out).toBe(
      `Hey Fardeen,\n\nQuick ask: would you be up for introducing me to Sree Nair at Rounds? I put together a short note you can forward.\n\n"${NOTE}"\n\nNo worries if not.\n\nAnish`,
    );
    // and only once
    expect(settleIntroAsk(out, NOTE)).toBe(out);
  });

  it('with no note to give, the pointer is taken out and the ask still reads whole', () => {
    const body =
      "Hi Fardeen,\n\nSmall ask. Would you be comfortable introducing me to Sree Nair? If you think Sree would be open to it, there's a short note below you could forward.\n\nNo worries at all if not.\n\nThanks,\nAnish";
    expect(settleIntroAsk(body)).toBe(
      'Hi Fardeen,\n\nSmall ask. Would you be comfortable introducing me to Sree Nair?\n\nNo worries at all if not.\n\nThanks,\nAnish',
    );
    // a paragraph that was only the pointer goes whole
    expect(
      withoutNotePromise(
        "Hi Ana,\n\nCould you introduce me to Dan?\n\nHere's a blurb you can forward:\n\nAnish",
      ),
    ).toBe('Hi Ana,\n\nCould you introduce me to Dan?\n\nAnish');
  });

  it('an offer to send a note later is left alone', () => {
    const body =
      'Hi Ana,\n\nSmall ask. Do you know Dan Lee well enough to introduce us? If so, I can send a short note you could forward.\n\nAnd if not, no worries at all.\n\nThanks,\nAnish';
    expect(settleIntroAsk(body)).toBe(body);
  });

  it('a message that already carries its note is never touched, and the note can be read back', () => {
    const body = `Hi Ana,\n\nWould you introduce me to Sree? If so, here's a short note you could forward:\n\n"${NOTE}"\n\nNo worries at all if not.\n\nAnish`;
    expect(carriesNote(body)).toBe(true);
    expect(noteIn(body)).toBe(NOTE);
    expect(settleIntroAsk(body, 'Another note entirely, which must not be added to the message.')).toBe(body);
  });

  it('an ask that says nothing of a note gets it with a lead-in, before the line that lets them say no', () => {
    const body =
      'Hi Ana,\n\nWould you introduce me to Sree Nair?\n\nNo worries at all if not.\n\nThanks,\nAnish';
    expect(withNote(body, NOTE)).toBe(
      `Hi Ana,\n\nWould you introduce me to Sree Nair?\n\nHere's a short note you could forward:\n\n"${NOTE}"\n\nNo worries at all if not.\n\nThanks,\nAnish`,
    );
  });
});

describe('which kind of intro ask fits', () => {
  it('follows the tie on both sides', () => {
    expect(introAskShape({ hasTarget: false })).toBe('suggest');
    expect(introAskShape({ hasTarget: true, offered: true, tie: 0.05 })).toBe('offered');
    // someone the student knows, who knows the target: the note goes with the ask
    expect(introAskShape({ hasTarget: true, tie: 0.7, knows: 'close' })).toBe('note');
    expect(introAskShape({ hasTarget: true, tie: 0.7 })).toBe('note');
    // a thin tie to the person asked, never talked: ask first
    expect(introAskShape({ hasTarget: true, tie: 0.1 })).toBe('check');
    // they have talked, so the tie score alone does not decide
    expect(introAskShape({ hasTarget: true, tie: 0.1, talked: true })).toBe('note');
    // the person asked barely knows the target, however well the student knows them
    expect(introAskShape({ hasTarget: true, tie: 0.9, talked: true, knows: 'connected' })).toBe('check');
    expect(introAskShape({ hasTarget: true, tie: 0.9, knows: 'unclear' })).toBe('check');
  });
});

describe('the template writes each kind, and never points to a note that is not there', () => {
  const ctx = (person: Partial<DraftContext['person']>, target: DraftContext['target']): DraftContext =>
    ({
      user: {
        firstName: 'Alex',
        lastName: 'Rivera',
        fullName: 'Alex Rivera',
        school: 'Cornell University',
        gradYear: 2028,
        degree: 'BS',
        majors: ['Computer Science'],
        cycleLabel: 'Summer 2027 internships',
        targetFunctions: ['software_engineering'],
        oneLiner: 'a sophomore at Cornell studying computer science',
        timezone: 'America/New_York',
        pastOrgs: [],
        orgRoles: [],
      },
      styleCard: {
        greetingPatterns: ['Hi {first},'],
        signoffs: ['Thanks,\nAlex'],
        formality: 0.5,
        avgSentenceWords: 14,
        avgMessageWords: 80,
        contractions: true,
        exclamationsPerMessage: 0,
        emoji: false,
        characteristicPhrases: [],
        avoid: [],
        notes: '',
        builtFromCount: 0,
        version: 2,
      },
      person: {
        firstName: 'Priya',
        lastName: 'Shah',
        fullName: 'Priya Shah',
        org: 'Stripe',
        isAlumni: false,
        relationshipType: 'friend',
        strength: 0.7,
        ...person,
      },
      facts: [],
      kind: 'intro_request',
      channel: 'gmail',
      recentOpenings: [],
      target,
    }) as unknown as DraftContext;
  const lucas = { name: 'Lucas Fischer', firstName: 'Lucas', title: 'Engineering Manager', org: 'Evercore' };

  it('someone the student knows gets the ask with the note in it', () => {
    const d = generateDraft(ctx({}, lucas));
    expect(promisesNote(d.body)).toBe(true);
    expect(carriesNote(d.body)).toBe(true);
    expect(d.body).toMatch(/"Hi Lucas, /);
  });

  it('a thin tie is asked whether they know the person well enough, with the note offered and not promised', () => {
    const d = generateDraft(ctx({ strength: 0.1, relationshipType: 'cold' }, lucas));
    expect(d.body).toContain(
      'Do you know Lucas Fischer, an Engineering Manager at Evercore, well enough to introduce us?',
    );
    expect(d.body).toContain('I can send a short note you could forward.');
    expect(promisesNote(d.body)).toBe(false);
    expect(carriesNote(d.body)).toBe(false);
  });

  it('so is a friend who barely knows the target', () => {
    const d = generateDraft(ctx({}, { ...lucas, knows: 'connected' }));
    expect(d.body).toContain('well enough to introduce us?');
    expect(promisesNote(d.body)).toBe(false);
  });

  it('nobody named: who would you suggest, with the note offered', () => {
    const d = generateDraft(ctx({}, undefined));
    expect(d.body).toMatch(/you'd suggest I talk to/);
    expect(promisesNote(d.body)).toBe(false);
  });

  it('the note written under the ask by the app is pointed to, and settles to a whole message either way', () => {
    const d = generateDraft(ctx({}, { ...lucas, noteBelow: true }));
    expect(promisesNote(d.body)).toBe(true);
    expect(carriesNote(d.body)).toBe(false);
    expect(carriesNote(settleIntroAsk(d.body, NOTE))).toBe(true);
    expect(promisesNote(settleIntroAsk(d.body))).toBe(false);
  });
});
