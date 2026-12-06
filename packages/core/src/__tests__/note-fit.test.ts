/**
 * A LinkedIn connection note Orbit writes is at most 200 characters, always (drafts/note.ts). The helper every path
 * passes its note through: what goes first, what stays, and that nothing is ever cut mid-word or left dangling.
 */
import { describe, expect, it } from 'vitest';
import {
  fitConnectionNote,
  fitConnectionNoteParts,
  LINKEDIN_NOTE_MAX,
  LINKEDIN_NOTE_TARGET,
} from '../drafts/note';

/** The note from the owner's screenshot: "Connection note · 266/200". */
const ROBERT =
  "Hi Robert, I'm a Berkeley student who's been building product since high school (2 exits), and I'm applying to a role at Anthropic. Would you be open to a 15 min call in the next couple weeks on how your team decides what to build? Totally fine if not. Thanks, Anish";

/** What every fitted note must be, whatever went in. */
function expectWhole(note: string, max = LINKEDIN_NOTE_TARGET) {
  expect(note.length).toBeLessThanOrEqual(max);
  expect(note).toBe(note.trim());
  expect(note).not.toMatch(/…|\.\.\.$/);
  // never ends on a word that waits for another, or on a comma
  expect(note).not.toMatch(/[,;:(]$/);
  expect(note).not.toMatch(/\s(?:and|or|but|to|the|a|an|of|in|on|at|for|with|that|which|about)[.?!]?$/i);
  // no half of an emoji
  expect(note).not.toMatch(/[\uD800-\uDBFF]$/);
}

describe('fitConnectionNote', () => {
  it('the limits: 200 for what Orbit writes, 300 for what LinkedIn takes at all', () => {
    expect(LINKEDIN_NOTE_TARGET).toBe(200);
    expect(LINKEDIN_NOTE_MAX).toBe(300);
  });

  it('leaves a note that already fits exactly as it is', () => {
    const short =
      'Hi Robert, Berkeley junior here. Would you have 15 minutes to talk about your path? Thanks, Anish';
    expect(fitConnectionNote(short)).toBe(short);
    expect(fitConnectionNoteParts(short)).toEqual({ text: short, lost: 'nothing' });
    const exact = `Hi Robert, ${'a'.repeat(189)}`;
    expect(exact.length).toBe(200);
    expect(fitConnectionNote(exact)).toBe(exact);
  });

  it('the 266-character Robert note: the greeting, who is writing and the ask stay, the courtesy goes', () => {
    expect(ROBERT.length).toBe(266);
    const { text, lost } = fitConnectionNoteParts(ROBERT);
    expect(text).toBe(
      "Hi Robert, I'm a Berkeley student who's been building product since high school, and I'm applying to a role at Anthropic. Would you be open to a 15 min call on how your team decides what to build?",
    );
    expectWhole(text);
    expect(text.startsWith('Hi Robert,')).toBe(true);
    expect(text).toMatch(/15 min call/);
    expect(text).toMatch(/\?$/);
    expect(text).not.toMatch(/Totally fine|Thanks, Anish/);
    // only courtesy, a softener and an aside went: nothing the follow-up needs to carry
    expect(lost).toBe('extras');
  });

  it('drops what is needed least first, one step at a time', () => {
    const base =
      "Hi Dana, I'm a Michigan junior studying computer science and economics. Would you have 15 minutes to talk about how you moved from consulting into product at Figma?";
    expect(base.length).toBeLessThanOrEqual(200);
    // a closer alone is enough: the sign-off stays
    const withCloser = `${base} No worries if not.`;
    expect(withCloser.length).toBeGreaterThan(160);
    const a = fitConnectionNote(`${base} Totally fine if not. Thanks, Priya`, 185);
    expect(a).toBe(`${base} Thanks, Priya`);
    // then the sign-off
    const b = fitConnectionNote(`${base} Totally fine if not. Thanks, Priya`, 172);
    expect(b).toBe(base);
  });

  it('knows a sign-off in each shape it is written in', () => {
    const body = `Hi Sam, ${'I study design at RISD and build tools for small studios. '.repeat(2)}Would you have 15 minutes for a few questions?`;
    for (const sign of [
      ' Thanks, Anish',
      ' Anish',
      '\n\nThanks,\nAnish',
      '\nBest,\nAnish Rao',
      ' Thank you, Anish',
    ]) {
      const out = fitConnectionNote(`${body}${sign}`, body.length);
      expect(out).toBe(body);
    }
  });

  it('takes loose timing off the ask before anything that says something', () => {
    const note =
      "Hi Lena, I'm a sophomore at Howard who spent the summer on the payments team at a fintech startup in Atlanta. Would you be open to a short call sometime in the next few weeks about your work at Stripe?";
    expect(note.length).toBeGreaterThan(200);
    const { text, lost } = fitConnectionNoteParts(note);
    expect(text).toBe(
      "Hi Lena, I'm a sophomore at Howard who spent the summer on the payments team at a fintech startup in Atlanta. Would you be open to a short call about your work at Stripe?",
    );
    expect(lost).toBe('extras');
    expectWhole(text);
  });

  it('cuts the topic off the ask before it drops a sentence, and keeps it an ask', () => {
    const note =
      "Hi Omar, I'm a junior at Georgia Tech. I read your post on moving the ranking service to Rust. Would you have 15 minutes to talk about how your team decided which services to rewrite first and what you would do differently now?";
    const { text, lost } = fitConnectionNoteParts(note);
    expectWhole(text);
    expect(text).toBe(
      "Hi Omar, I'm a junior at Georgia Tech. I read your post on moving the ranking service to Rust. Would you have 15 minutes to talk?",
    );
    expect(lost).toBe('content');
  });

  it('drops sentences past the first two, the last first, and keeps the whole ask', () => {
    const note =
      "Hi Mei, I'm a senior at Carnegie Mellon studying statistics. I spent two summers on forecasting at a logistics company in Pittsburgh. I also run the data science club here. I saw your talk on demand models last spring. Would you have 15 minutes to talk about your path to Instacart?";
    const { text, lost } = fitConnectionNoteParts(note);
    expectWhole(text);
    // who is writing, one more line, and the whole ask
    expect(text).toBe(
      "Hi Mei, I'm a senior at Carnegie Mellon studying statistics. I spent two summers on forecasting at a logistics company in Pittsburgh. Would you have 15 minutes to talk about your path to Instacart?",
    );
    expect(lost).toBe('content');
  });

  it('gives room back to the ask when a later cut frees it', () => {
    // the ask loses its topic first, then the second line goes, and the topic fits again
    const note =
      "Hi Kai, I'm a sophomore at UT Austin studying finance. I have followed the deals your group has led in the energy sector since my first year here, and I wrote my thesis proposal on two of them. Would you have 15 minutes to talk about how you got to Evercore?";
    expect(fitConnectionNote(note)).toBe(
      "Hi Kai, I'm a sophomore at UT Austin studying finance. Would you have 15 minutes to talk about how you got to Evercore?",
    );
  });

  it('a greeting, who is writing and the ask always survive when they can fit', () => {
    const note = `Hi Ravi, I'm a first-year at Purdue. ${'I have been reading everything your team publishes about compilers. '.repeat(4)}Could we talk for 15 minutes? Happy to work around your schedule. Thanks so much. Best, Tom`;
    const text = fitConnectionNote(note);
    expectWhole(text);
    expect(text).toMatch(/^Hi Ravi, I'm a first-year at Purdue\./);
    expect(text).toMatch(/Could we talk for 15 minutes\?$/);
  });

  it('takes a clause off a long first line before it gives the line up', () => {
    const note =
      "Hi Ana, I'm a Berkeley student who has been building developer tools since high school, and over the last two years I shipped three of them to a few thousand weekly users across four countries. Would you be open to a 15 min call?";
    expect(note.length).toBeGreaterThan(200);
    const text = fitConnectionNote(note);
    expectWhole(text);
    expect(text).toBe(
      "Hi Ana, I'm a Berkeley student who has been building developer tools since high school. Would you be open to a 15 min call?",
    );
  });

  it('a sentence that moves up behind the greeting reads on from the comma', () => {
    const note = `Hi Noor, ${'This first line runs far too long to keep and has no clause to cut it at so it has to go '.repeat(2)}entirely. Would you be open to a 15 minute call about your work?`;
    const text = fitConnectionNote(note, 90);
    expect(text).toBe('Hi Noor, would you be open to a 15 minute call about your work?');
  });

  it('one very long sentence: cut at a clause or a word, closed with a period, never mid-word', () => {
    const long =
      'Hi Robert, I am a Berkeley student who has been building product since high school and I am applying to a role at Anthropic because the way your team decides what to build is the thing I most want to learn about before I graduate next spring and start working full time';
    expect(long.length).toBeGreaterThan(200);
    const text = fitConnectionNote(long);
    expectWhole(text);
    // the clause that ends nearest the limit is where it stops
    expect(text).toBe(
      'Hi Robert, I am a Berkeley student who has been building product since high school and I am applying to a role at Anthropic.',
    );
    // every word of the result is a whole word of the original
    const source = new Set(long.split(/\s+/));
    for (const w of text.replace(/\.$/, '').split(/\s+/)) expect(source.has(w)).toBe(true);
  });

  it('one very long question stays a question', () => {
    const q =
      'Hi Robert, would you be open to a call where I could ask how your team at Anthropic decides which of the many things it could build are worth building first and how you weigh what customers ask for against what the research says is possible this year?';
    const text = fitConnectionNote(q);
    expectWhole(text);
    expect(text.endsWith('?')).toBe(true);
    expect(text.startsWith('Hi Robert, would you be open to a call')).toBe(true);
  });

  it('no punctuation at all: still at most 200, whole words, a period at the end', () => {
    const raw = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
    expect(raw.length).toBeGreaterThan(300);
    const text = fitConnectionNote(raw);
    expectWhole(text);
    expect(text).toMatch(/^word0 word1 /);
    expect(text).toMatch(/ word\d+\.$/);
  });

  it('one unbroken run with no spaces is cut to the limit', () => {
    const text = fitConnectionNote('x'.repeat(450));
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.length).toBeGreaterThan(190);
  });

  it('counts the way LinkedIn and the editor do (UTF-16 length) and never splits an emoji', () => {
    // each of these is two UTF-16 units: 80 of them are 160 "characters" on the counter
    const party = '🎉'.repeat(80);
    expect(party.length).toBe(160);
    const note = `Hi Zoë, ${party} félicitations pour le lancement à Montréal. Would you have 15 minutes to talk about your path to Shopify?`;
    expect(note.length).toBeGreaterThan(200);
    const text = fitConnectionNote(note);
    expectWhole(text);
    expect(text.startsWith('Hi Zoë,')).toBe(true);
    // an unbroken run of emoji longer than the limit: cut between two of them
    const run = fitConnectionNote('🎉'.repeat(150));
    expect(run.length).toBeLessThanOrEqual(200);
    expect(run).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    // accents and non-Latin letters count one each, as `length` has them
    const accented = `Hi José, ${'Ich studiere Informatik in München und baue Werkzeuge für Übersetzer. '.repeat(3)}Hätten Sie 15 Minuten Zeit?`;
    const fitted = fitConnectionNote(accented);
    expectWhole(fitted);
    expect(fitted).toMatch(/^Hi José, Ich studiere Informatik/);
    expect(fitted).toMatch(/Hätten Sie 15 Minuten Zeit\?$/);
  });

  it('a note typed all in lower case is read the same way', () => {
    const note =
      "hi robert, i'm a berkeley student who's been building product since high school (2 exits), and i'm applying to a role at anthropic. would you be open to a 15 min call in the next couple weeks on how your team decides what to build? totally fine if not. thanks, anish";
    const text = fitConnectionNote(note);
    expectWhole(text);
    expect(text).toBe(
      "hi robert, i'm a berkeley student who's been building product since high school, and i'm applying to a role at anthropic. would you be open to a 15 min call on how your team decides what to build?",
    );
  });

  it('does not take "Dr." or an initial for the end of a sentence', () => {
    const note = `Hi Dr. Chen, I'm a junior at Rice working with Prof. A. Patel on protein folding, e.g. the kinase family. ${'I have read most of what your lab has published on this over the last few years. '.repeat(2)}Would you have 15 minutes to talk about your lab?`;
    const text = fitConnectionNote(note);
    expectWhole(text);
    expect(text).toBe(
      "Hi Dr. Chen, I'm a junior at Rice working with Prof. A. Patel on protein folding, e.g. the kinase family. Would you have 15 minutes to talk about your lab?",
    );
  });

  it('keeps a line break between a greeting on its own line and the note', () => {
    const note =
      "Hi Robert,\n\nI'm a Berkeley student building product since high school. I have spent the last year studying how product decisions get made on research teams, mostly by reading postmortems. Would you be open to a 15 min call?\n\nThanks,\nAnish";
    const text = fitConnectionNote(note);
    expectWhole(text);
    expect(text).toBe(
      "Hi Robert,\nI'm a Berkeley student building product since high school. Would you be open to a 15 min call?",
    );
  });

  it('a statement that asks is kept as the ask when there is no question', () => {
    const note =
      "Hi Kai, I'm a sophomore at UT Austin studying finance. I have followed the deals your group has led in the energy sector since my first year here, and I wrote my thesis proposal on two of them. I'd love 15 minutes to hear how you got to Evercore. No pressure at all. Best, Lee";
    const text = fitConnectionNote(note);
    expectWhole(text);
    expect(text).toBe(
      "Hi Kai, I'm a sophomore at UT Austin studying finance. I'd love 15 minutes to hear how you got to Evercore.",
    );
  });

  it('a smaller limit is honoured too', () => {
    for (const max of [60, 100, 140, 180]) expectWhole(fitConnectionNote(ROBERT, max), max);
    expect(fitConnectionNote(ROBERT, 60)).toBe('Hi Robert, would you be open to a 15 min call?');
  });

  it('whatever goes in, what comes out is at most 200 and reads whole', () => {
    const greetings = ['Hi Bartholomew-Alexander,', 'Hello Dr. Okonkwo-Fitzgerald,', 'Hey Xu,', ''];
    const whos = [
      "I'm a sophomore at the University of California, Berkeley studying electrical engineering and computer sciences.",
      'Massachusetts Institute of Technology junior here.',
      "I'm a first-generation student at Florida Agricultural and Mechanical University, and I run the investment club (120 members).",
      '',
    ];
    const ties = [
      'I saw that you led the launch of the new underwriting platform at Morgan Stanley Investment Management last year.',
      'We both worked at Bain & Company, though a few years apart, and Priya Raghunathan suggested I write to you.',
      'Congrats on the move to Andreessen Horowitz!',
      '',
    ];
    const asks = [
      'Would you have 15 minutes in the next couple of weeks to talk about your path to PricewaterhouseCoopers Advisory Services?',
      "I'd love to hear how you decided between banking and consulting if you have time.",
      'Could we talk for 20 minutes about what the first year on the desk is really like, and what you wish you had known?',
    ];
    const ends = [
      ' Totally fine if not. Thanks, Anish',
      ' Happy to work around your schedule. Maximiliano',
      '\n\nBest,\nAnish',
      '',
    ];
    let checked = 0;
    for (const g of greetings)
      for (const w of whos)
        for (const t of ties)
          for (const a of asks)
            for (const e of ends) {
              const note = `${[g, w, t, a].filter(Boolean).join(' ')}${e}`;
              const text = fitConnectionNote(note);
              expectWhole(text);
              // the greeting is never lost
              if (g) expect(text.startsWith(g)).toBe(true);
              // an ask survives: a question, a call, minutes, or the wish to hear
              expect(text).toMatch(/\?|minutes|love to hear|talk/);
              checked++;
            }
    expect(checked).toBe(4 * 4 * 4 * 3 * 4);
  });
});
