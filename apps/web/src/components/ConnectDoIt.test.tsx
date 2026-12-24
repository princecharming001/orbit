import type { CoffeeChat, LinkedinActivityMark, Person, User } from '@orbit/core';
import { afterAcceptHash, DRAFT_AFTER_ACCEPT, LINKEDIN_NOTE_TARGET } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { rememberNoteLimit } from '../engine/blankRequest';
import {
  canMessageDirectly,
  connectOffer,
  linkedinActivityNow,
  sendConnectionRequestNow,
} from '../engine/connectDoIt';
import { composeDraft } from '../engine/drafts';
import { useNextActions } from '../engine/nextActions';
import { refreshSyncStatus } from '../engine/serverSync';
import { SessionProvider } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider } from '../ui';
import { NextActionStrip } from './NextActionStrip';

/**
 * "Do it" on a LinkedIn connection request tile does the request right there: no page opens, no pop-up over a
 * profile. A quiet "Warm up first?" only when a warm-up makes sense, then one press sends the request with its note
 * (at most 200 characters) and approves the follow-up that goes after they accept. When it cannot go, one plain line
 * and the one useful step. An Orbit account with the fake Orbit API: nothing reaches LinkedIn.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AT = '2026-11-20T12:00:00.000Z';
const P = '7c3e1f2a-4b5d-4e6f-8a9b-0c1d2e3f4a5b';
const BANNED = /[–—!]/;
let api: FakeOrbitApi;
let user: User;
let unmount: (() => void) | undefined;
const where = { path: '' };

function Probe() {
  const l = useLocation();
  where.path = l.pathname + l.search;
  return null;
}

function Strip() {
  const actions = useNextActions(user.id) ?? [];
  const people = useLiveQuery(() => db.people.where('userId').equals(user.id).toArray(), []) ?? [];
  return <NextActionStrip actions={actions} byId={new Map(people.map((p) => [p.id, p]))} />;
}

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string, tries = 600) => {
  for (let i = 0; i < tries; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: HTMLElement | null) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => el.click());
};
/** the card wrote the request into its two boxes: press Send request as written (or after the edits in `edit`) */
const sendFromBoxes = async (edit?: () => Promise<void>) => {
  await until(() => !!q('connect-composer'), 'the two boxes');
  if (edit) await edit();
  await click(q('connect-send'));
};
const type = async (id: string, value: string) => {
  const el = q(id) as HTMLTextAreaElement;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const approvals = () => api.calls.filter((c) => c.route === '/drafts/approve');
const noteApprovals = () => approvals().filter((c) => c.body.afterAccept !== true);

async function mount() {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/inbox']}>
        <SessionProvider>
          <ToastProvider>
            <Strip />
            <Probe />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!q('strip-card'), 'the tile');
}

/** What Orbit stored when it last read their posts (the warm-up rule's verdict, core warmup/activity.ts). */
const activity = (verdict: 'active' | 'quiet', at = new Date().toISOString()): LinkedinActivityMark => ({
  verdict,
  at,
});

/**
 * Charlize, active on LinkedIn by default (only an active person is offered a warm-up; `linkedinActivity` is the field
 * the one reader, `linkedinActivityNow`, reads through the shared `linkedinActivityOf`).
 */
async function charlize(over: Partial<Person> = {}, chat?: Partial<CoffeeChat>) {
  const person = {
    id: P,
    userId: user.id,
    displayName: 'Charlize Dang',
    firstName: 'Charlize',
    lastName: 'Dang',
    nameNormalized: 'charlize dang',
    currentTitle: 'SWE',
    currentOrganizationRaw: 'Stripe',
    emails: [],
    linkedinSlug: 'charlize-dang',
    linkedinUrl: 'https://www.linkedin.com/in/charlize-dang',
    linkedinMemberId: 'ACoAACharlize',
    relationshipType: 'unknown',
    strength: 0.05,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    linkedinActivity: activity('active'),
    // added just now: the strip suggests the first message to people added by hand in the last days
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    updatedAt: AT,
    ...over,
  } as Person;
  await db.people.put(person);
  const rows: CoffeeChat[] = [];
  if (chat) {
    const c = {
      id: '8d4f2a3b-5c6e-4f70-9b1c-2d3e4f5a6b7c',
      userId: user.id,
      personId: P,
      stage: 'identified',
      stageEnteredAt: AT,
      bumpCount: 0,
      priority: 2,
      goalTags: [],
      source: 'manual',
      createdAt: AT,
      updatedAt: AT,
      ...chat,
    } as CoffeeChat;
    await db.chats.put(c);
    rows.push(c);
  }
  // the server has them too (it looks the person up when the request goes)
  api.state.pages.push({ changes: { people: [{ ...person }], chats: rows.map((c) => ({ ...c })) } });
  return person;
}

beforeEach(async () => {
  await wipeDatabase();
  const signedIn = await signInToFakeApi();
  api = signedIn.api;
  await db.users.update(signedIn.user.id, { onboardingCompletedAt: AT, timezone: 'America/New_York' });
  user = (await db.users.get(signedIn.user.id))!;
  api.state.linkedin.status = 'active';
  api.state.status.marks = { changed: 'm0', linkedin: 'l0', autopilot: 'a0' };
  await refreshSyncStatus();
});
afterEach(async () => {
  unmount?.();
  unmount = undefined;
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('Do it on a connection request', () => {
  it('shows the request tile, and Do it takes nobody anywhere', async () => {
    await charlize();
    await mount();
    // the name is above, so the tile says only the action; the whole sentence is the button's name
    expect(q('strip-action')!.textContent).toBe('Connection request');
    expect(q('strip-card')!.textContent).not.toContain('to Charlize');
    expect(q('strip-do')!.getAttribute('aria-label')).toBe('Do it: LinkedIn connection request to Charlize');
    expect(q('strip-do')!.getAttribute('title')).toBe('Do it');
    await click(q('strip-do'));
    await until(() => !!q('connect-ask'), 'the question');
    // the page is the same one, nothing opened over it, nothing went
    expect(where.path).toBe('/inbox');
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(approvals()).toHaveLength(0);
  });

  it('asks "Warm up first?" for a stranger who was never warmed up, with two small buttons', async () => {
    await charlize();
    await mount();
    await click(q('strip-do'));
    await until(() => !!q('connect-ask'), 'the question');
    const ask = q('connect-ask')!;
    expect(ask.textContent).toBe('Warm up first?Warm upSend now');
    expect(q('connect-warm-up')!.textContent).toBe('Warm up');
    expect(q('connect-send-now')!.textContent).toBe('Send now');
    expect(ask.textContent).not.toMatch(BANNED);
    // phones: both are 44 px tall for a thumb
    for (const id of ['connect-warm-up', 'connect-send-now'])
      expect(q(id)!.className).toContain('pointer-coarse:min-h-11');
    // the tile still names her, and nothing else changed on the page
    expect(where.path).toBe('/inbox');
    expect(approvals()).toHaveLength(0);
  });

  it('Warm up starts it with the existing one-press start, shows Warming up, and sends nothing', async () => {
    await charlize();
    await mount();
    await click(q('strip-do'));
    await until(() => !!q('connect-ask'), 'the question');
    await click(q('connect-warm-up'));
    await until(() => !!q('connect-warming'), 'the warming line');
    expect(q('connect-warming')!.textContent).toBe('Warming up');
    // the card says so on the press; the server's plan follows behind it
    let stage: string | undefined;
    for (let i = 0; i < 100 && stage !== 'warming'; i++) {
      await settle(5);
      stage = (await db.chats.where('personId').equals(P).first())?.stage;
    }
    expect(stage).toBe('warming');
    expect(approvals()).toHaveLength(0);
    expect(where.path).toBe('/inbox');
  });

  it('skips the question when a warm-up is already running or done (the engine decides)', async () => {
    await charlize(
      {},
      { stage: 'warming', warmUp: { steps: [], days: 4 } as unknown as CoffeeChat['warmUp'] },
    );
    expect(await connectOffer(user, P)).toBe('send');
    await db.chats.update('8d4f2a3b-5c6e-4f70-9b1c-2d3e4f5a6b7c', { stage: 'identified' });
    // done: the plan is still on the chat, so they are not asked again
    expect(await connectOffer(user, P)).toBe('send');
    await db.chats.update('8d4f2a3b-5c6e-4f70-9b1c-2d3e4f5a6b7c', { warmUp: undefined });
    expect(await connectOffer(user, P)).toBe('warm_up_first');
  });

  it('goes straight to the request when their LinkedIn activity is unknown or quiet, and asks only when active', async () => {
    await charlize({ linkedinActivity: undefined });
    expect(await connectOffer(user, P)).toBe('send');
    await db.people.update(P, { linkedinActivity: activity('quiet') });
    expect(await connectOffer(user, P)).toBe('send');
    await db.people.update(P, { linkedinActivity: activity('active') });
    expect(await connectOffer(user, P)).toBe('warm_up_first');
    expect(linkedinActivityNow({})).toBe('unknown');
    expect(linkedinActivityNow({ linkedinActivity: 'sometimes' })).toBe('unknown');
    // the stored verdict is now the warm-up rule's mark (verdict and when their posts were read), not a bare word
    expect(linkedinActivityNow({ linkedinActivity: activity('quiet') })).toBe('quiet');
    // a verdict read too long ago is forgotten: they are asked nothing and the request goes
    await db.people.update(P, { linkedinActivity: activity('active', '2026-01-05T12:00:00.000Z') });
    expect(linkedinActivityNow((await db.people.get(P))!)).toBe('unknown');
    expect(await connectOffer(user, P)).toBe('send');
  });

  it('Do it on someone whose activity is unknown sends at once, with no question', async () => {
    await charlize({ linkedinActivity: undefined });
    await mount();
    await click(q('strip-do'));
    await sendFromBoxes();
    await until(() => q('connect-sent')?.dataset.confirmed === 'true', 'the result');
    expect(q('connect-ask')).toBeNull();
    expect(noteApprovals()).toHaveLength(1);
    expect(approvals().some((c) => c.body.afterAccept === true)).toBe(true);
  });

  it('skips the question for someone the student really knows', async () => {
    await charlize({ strength: 0.6 });
    await mount();
    await click(q('strip-do'));
    await sendFromBoxes();
    await until(() => q('connect-sent')?.dataset.confirmed === 'true', 'the result');
    expect(q('connect-ask')).toBeNull();
  });

  it('skips the question when warm-ups are off for them', async () => {
    await charlize();
    await db.settings.put({ userId: user.id, warmUpEnabled: false } as never);
    await mount();
    await click(q('strip-do'));
    await sendFromBoxes();
    await until(() => q('connect-sent')?.dataset.confirmed === 'true', 'the result');
    expect(q('connect-ask')).toBeNull();
  });

  it('Send now sends the request once, with a note of at most 200 characters, and approves the follow-up', async () => {
    await charlize();
    await mount();
    await click(q('strip-do'));
    await until(() => !!q('connect-ask'), 'the question');
    await click(q('connect-send-now'));
    await sendFromBoxes();
    await until(() => q('connect-sent')?.dataset.confirmed === 'true', 'the result');
    // one request, carrying the tap and a note within the free-account length
    expect(noteApprovals()).toHaveLength(1);
    const note = noteApprovals()[0]!.body;
    expect(note).toMatchObject({ confirm: true, write: { kind: 'outreach', channel: 'linkedin' } });
    expect((note.body as string).length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(note.body as string).not.toMatch(BANNED);
    // the same press approved the follow-up's exact words, to go on their own once she accepts
    const kept = approvals().find((c) => c.body.afterAccept === true)!;
    expect(kept.body).toMatchObject({
      confirm: true,
      afterAccept: true,
      write: { kind: 'bump', channel: 'linkedin' },
    });
    expect(kept.body.body as string).toMatch(/^Hey Charlize, thanks for accepting\./);
    const waiting = (await db.outbound.where('personId').equals(P).toArray()).find(
      (o) => o.error === DRAFT_AFTER_ACCEPT,
    )!;
    expect(waiting).toMatchObject({ status: 'draft', channel: 'linkedin' });
    expect(waiting.afterAccept?.hash).toBe(afterAcceptHash(kept.body.body as string));
    // the calm line, her page one quiet link away, no pop-up, nothing else sent
    const line = q('connect-sent')!;
    expect(line.textContent).toBe(
      'Request sent to Charlize. Your message goes out soon after they accept.See it',
    );
    expect(line.textContent).not.toMatch(BANNED);
    expect(q('connect-see-it')!.getAttribute('href')).toBe(`/people/${P}`);
    expect(q('connect-undo')).toBeNull();
    expect(where.path).toBe('/inbox');
    expect([...api.state.drafts.values()].filter((d) => d.status === 'sent')).toHaveLength(1);
  });

  it('two quick presses send once', async () => {
    await charlize({ strength: 0.6 });
    await mount();
    const button = q('strip-do')!;
    await act(async () => {
      button.click();
      button.click();
    });
    await until(() => !!q('connect-composer'), 'the two boxes');
    expect(document.body.querySelectorAll('[data-testid="connect-composer"]')).toHaveLength(1);
    const send = q('connect-send')!;
    await act(async () => {
      send.click();
      send.click();
    });
    await until(() => q('connect-sent')?.dataset.confirmed === 'true', 'the result');
    await settle();
    expect(noteApprovals()).toHaveLength(1);
    expect([...api.state.drafts.values()].filter((d) => d.status === 'sent')).toHaveLength(1);
  });

  it('two presses at the engine send once too: the second gets the first answer', async () => {
    await charlize({ strength: 0.6 });
    const [a, b] = await Promise.all([sendConnectionRequestNow(user, P), sendConnectionRequestNow(user, P)]);
    expect(a.kind).toBe('sent');
    expect(b).toEqual(a);
    expect(noteApprovals()).toHaveLength(1);
  });

  it('a long note is cut to 200 characters, never mid-word', async () => {
    await charlize({ strength: 0.6 });
    // the student's own long words in the draft Orbit wrote
    const r = await composeDraft(user, P, 'outreach', {
      channel: 'linkedin',
      confirmed: true,
      skipWarmUp: true,
    });
    if (r.kind !== 'draft') throw new Error('no draft');
    const long =
      'Hi Charlize, I am a junior studying computer science and I follow the payments work at Stripe closely. Your talk on reliable ledgers stayed with me for weeks. I would like to learn how your team decides what to build first. I have been building a small budgeting tool this term. Could we talk for fifteen minutes about how you got started?';
    await db.outbound.update(r.draft.id, { bodyFinal: long });
    const done = await sendConnectionRequestNow(user, P);
    expect(done, JSON.stringify(done)).toMatchObject({ kind: 'sent' });
    const sent = noteApprovals()[0]!.body.body as string;
    expect(sent.length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    // the one fitter for every note (core drafts/note.ts `fitConnectionNote`) keeps whole sentences, the greeting and
    // the ask, where a plain cut at 200 kept the opening and lost the ask: so the note is no longer a prefix of the
    // long text. It still opens as the student wrote it, ends on the ask, and every word in it is a whole word of
    // theirs, in their order: nothing cut mid-word and nothing Orbit made up
    expect(sent, sent).toMatch(/^Hi Charlize, I am a junior studying computer science/);
    expect(sent, sent).toMatch(/Could we talk for fifteen minutes[^.]*\?$/);
    const wordsOf = (t: string) => t.split(/\s+/).map((w) => w.replace(/[.,;:?]+$/, ''));
    const theirs = wordsOf(long);
    let at = 0;
    for (const w of wordsOf(sent)) {
      const found = theirs.indexOf(w, at);
      expect(found, `"${w}" is a whole word of the student, in order: ${sent}`).toBeGreaterThanOrEqual(at);
      at = found + 1;
    }
  });
});

describe('the two boxes in the card', () => {
  it('Do it opens the note and the follow-up in the card, written, and sends nothing until Send request', async () => {
    await charlize({ strength: 0.6 });
    await mount();
    await click(q('strip-do'));
    await until(() => !!q('connect-composer'), 'the two boxes');
    const note = q('connect-note') as HTMLTextAreaElement;
    const follow = q('connect-follow-up') as HTMLTextAreaElement;
    expect(note.value.length).toBeGreaterThan(20);
    expect(note.value.length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(note.maxLength).toBe(LINKEDIN_NOTE_TARGET);
    expect(note.disabled).toBe(false);
    expect(follow.value).toMatch(/^Hey Charlize, thanks for accepting\./);
    expect(q('connect-note-count')!.textContent).toBe(`${note.value.length}/${LINKEDIN_NOTE_TARGET}`);
    expect(q('connect-send')!.textContent).toBe('Send request');
    for (const id of ['connect-composer']) expect(q(id)!.textContent).not.toMatch(BANNED);
    // in place: nobody was taken anywhere, nothing went
    expect(where.path).toBe('/inbox');
    expect(approvals()).toHaveLength(0);
    expect(q('connect-out-of-notes')).toBeNull();
  });

  it('Send now opens the same two boxes, and Send request sends the words as written', async () => {
    await charlize();
    await mount();
    await click(q('strip-do'));
    await until(() => !!q('connect-ask'), 'the question');
    await click(q('connect-send-now'));
    await until(() => !!q('connect-composer'), 'the two boxes');
    expect(q('connect-ask')).toBeNull();
    const written = (q('connect-note') as HTMLTextAreaElement).value;
    expect(approvals()).toHaveLength(0);
    await click(q('connect-send'));
    await until(() => q('connect-sent')?.dataset.confirmed === 'true', 'the result');
    expect(noteApprovals()[0]!.body.body).toBe(written);
  });

  it('what the student changed in either box is what goes', async () => {
    await charlize({ strength: 0.6 });
    await mount();
    await click(q('strip-do'));
    await sendFromBoxes(async () => {
      await type(
        'connect-note',
        'Hi Charlize, I follow your payments work at Stripe. Could we talk for a few minutes?',
      );
      await type(
        'connect-follow-up',
        'Thank you for accepting, Charlize. Do you have a quarter hour next week?',
      );
    });
    await until(() => q('connect-sent')?.dataset.confirmed === 'true', 'the result');
    expect(noteApprovals()[0]!.body.body).toBe(
      'Hi Charlize, I follow your payments work at Stripe. Could we talk for a few minutes?',
    );
    const kept = approvals().find((c) => c.body.afterAccept === true)!;
    expect(kept.body.body).toBe('Thank you for accepting, Charlize. Do you have a quarter hour next week?');
  });

  it('Cancel puts the card back, drops the draft it made, and sends nothing', async () => {
    await charlize({ strength: 0.6 });
    await mount();
    await click(q('strip-do'));
    await until(() => !!q('connect-composer'), 'the two boxes');
    expect(await db.outbound.where('personId').equals(P).count()).toBe(1);
    await click(q('connect-cancel'));
    await until(() => !q('connect-composer'), 'the boxes to close');
    expect(q('strip-do')).not.toBeNull();
    expect(await db.outbound.where('personId').equals(P).count()).toBe(0);
    expect(approvals()).toHaveLength(0);
    expect(where.path).toBe('/inbox');
  });

  it('out of LinkedIn notes: there is no note box, and the request goes without a note', async () => {
    await charlize({ strength: 0.6 });
    await rememberNoteLimit(user.id);
    await mount();
    await click(q('strip-do'));
    await until(() => !!q('connect-composer'), 'the two boxes');
    expect(q('connect-note')).toBeNull();
    expect(q('connect-out-of-notes')).toBeNull();
    expect(q('connect-note-count')).toBeNull();
    await click(q('connect-send'));
    await until(() => q('connect-sent')?.dataset.confirmed === 'true', 'the result');
    // they were only ever offered the follow-up, so a note that did not go is not mentioned
    expect(q('connect-sent')!.textContent).toContain(
      'Request sent to Charlize. Your message goes out soon after they accept.',
    );
    expect(q('connect-sent')!.textContent).not.toMatch(/note/i);
    expect(noteApprovals()).toHaveLength(0);
    expect(api.calls.some((c) => c.route === '/source/connect')).toBe(true);
    expect(where.path).toBe('/inbox');
  });
});

describe('when the request cannot go', () => {
  it('LinkedIn not connected: one line and Connect LinkedIn, and no draft is left behind', async () => {
    await charlize({ strength: 0.6 });
    api.state.linkedin.status = 'not_connected';
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a1' };
    await refreshSyncStatus().catch(() => undefined);
    await mount();
    await click(q('strip-do'));
    await until(() => !!q('connect-refused'), 'the line');
    expect(q('connect-refused')!.textContent).toContain(
      'LinkedIn is not connected. Connect it to send requests from Orbit.',
    );
    expect(q('connect-fix')!.textContent).toBe('Connect LinkedIn');
    expect(q('connect-refused')!.textContent).not.toMatch(BANNED);
    expect(approvals()).toHaveLength(0);
    expect(await db.outbound.where('personId').equals(P).count()).toBe(0);
    await click(q('connect-fix'));
    expect(where.path).toBe('/settings/integrations');
  });

  it('daily limit: says so in one line', async () => {
    await charlize({ strength: 0.6 });
    api.state.linkedin.sendError = 'linkedin_invite_daily_cap';
    await mount();
    await click(q('strip-do'));
    await sendFromBoxes();
    await until(() => !!q('connect-refused'), 'the line');
    expect(q('connect-refused')!.textContent).toContain(
      'You have sent as many connection requests as Orbit allows in a day. Try again tomorrow.',
    );
    expect(q('connect-fix')).toBeNull();
    expect(where.path).toBe('/inbox');
  });

  it('a request already waiting: says so, sends nothing', async () => {
    await charlize({ strength: 0.6 }, { stage: 'outreach_sent', connectionRequestedAt: AT });
    expect(await sendConnectionRequestNow(user, P)).toEqual({
      kind: 'refused',
      text: 'Your request to Charlize is still waiting.',
      fix: undefined,
    });
    expect(approvals()).toHaveLength(0);
  });

  it('do not contact: says so, sends nothing', async () => {
    await charlize({ strength: 0.6, doNotContact: true } as Partial<Person>);
    const r = await sendConnectionRequestNow(user, P);
    expect(r).toMatchObject({
      kind: 'refused',
      text: 'Charlize asked not to be contacted, so Orbit sends nothing.',
    });
    expect(approvals()).toHaveLength(0);
  });

  it('already reachable: says so and offers Write a message, and sends nothing', async () => {
    await charlize({ strength: 0.6, linkedinConnectedOn: '2026-11-01' });
    const r = await sendConnectionRequestNow(user, P);
    expect(r).toEqual({
      kind: 'refused',
      text: 'You can already message Charlize on LinkedIn.',
      fix: { kind: 'write_message', label: 'Write a message' },
    });
    expect(approvals()).toHaveLength(0);
    expect(await db.outbound.where('personId').equals(P).count()).toBe(0);
  });

  it('Not now after a refusal puts the tile away', async () => {
    await charlize({ strength: 0.6 });
    api.state.linkedin.sendError = 'linkedin_invite_daily_cap';
    await mount();
    await click(q('strip-do'));
    await sendFromBoxes();
    await until(() => !!q('connect-refused'), 'the line');
    await click(q('strip-dismiss'));
    await until(() => !q('strip-card'), 'the tile to go');
    expect(await db.actionDismissals.where('userId').equals(user.id).count()).toBe(1);
  });
});

describe('the one question of who can be messaged', () => {
  it('canMessageDirectly is the core rule: a connection is, a stranger with no conversation is not', async () => {
    expect(await canMessageDirectly({ id: 'p1', userId: 'u1', linkedinConnectedOn: '2026-01-01' })).toBe(
      true,
    );
    expect(await canMessageDirectly({ id: 'p2', userId: 'u1' })).toBe(false);
  });
});
