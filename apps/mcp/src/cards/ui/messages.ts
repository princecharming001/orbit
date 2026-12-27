/**
 * The draft box and the Send box. A draft box shows saved messages; its button turns it into a Send box in place. The
 * Send box holds a one-time code only this card was given, and pressing Send hands it back.
 */
import type { SendCard, SendResult } from '../../../../../supabase/functions/_shared/connect/sends.ts';
import type { SendBox } from '../../tools/send.ts';
import { callTool, connect, h, openLink, type ToolAnswer, tellModel, textOf } from './bridge.ts';

const root = document.getElementById('card')!;
const SHOWN = 8;
const POLL_MS = 2_500;

let drafts: SendCard[] = [];
let box: SendBox | undefined;
let code: string | undefined;
let openId: string | undefined;
let editing = false;
let all = false;
let busy = '';
let problem = '';
let told = '';
let pressing = false;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const by = (d: SendCard) => (d.channel === 'linkedin' ? 'LinkedIn' : 'Email');
const resultOf = (id: string) => box?.results.find((r) => r.draftId === id);
const went = (r: SendResult | undefined) => r?.status === 'sent' || r?.status === 'scheduled';

function stand(d: SendCard): string {
  const r = resultOf(d.draftId);
  // done the moment it is pressed; a refusal takes the word's place
  if (r ? r.status === 'sending' : box?.state === 'sending') return box?.sendAt ? 'Scheduled' : 'Sent';
  if (!r) return by(d);
  if (r.status === 'sent') return 'Sent';
  if (r.status === 'scheduled') return r.message ?? 'Scheduled';
  if (r.past) return 'Past today’s safe amount';
  if (r.status === 'changed') return 'Not sent. It changed since this opened.';
  return `Not sent. ${r.message ?? ''}`.trim();
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

const set = (change: () => void) => {
  change();
  draw();
};

const button = (label: string, main: boolean, onclick: () => void) =>
  h('button', { className: main ? 'main' : 'plain', disabled: !!busy, onclick }, busy && main ? busy : label);

async function run(label: string, work: () => Promise<ToolAnswer>) {
  if (busy) return;
  busy = label;
  problem = '';
  draw();
  try {
    const a = await work();
    if (a.isError) problem = textOf(a) || 'That did not work. Try again.';
    else take(a._meta?.['orbit/card'] as Record<string, unknown> | undefined);
  } catch {
    problem = box
      ? 'This app did not pass that on. Open Orbit to send.'
      : 'This app did not pass that on. Try again.';
  }
  busy = '';
  draw();
}

/** Reads what a tool gave the card. */
function take(card: Record<string, unknown> | undefined) {
  if (!card) return;
  const send = card.send as SendBox | undefined;
  if (send) {
    if (send.id !== box?.id) code = undefined;
    code = send.code ?? code;
    box = send;
    drafts = send.drafts;
    if (send.state === 'sending') setTimeout(look, POLL_MS);
    if (send.state === 'done') void report(send);
  } else if (Array.isArray(card.drafts)) {
    const fresh = card.drafts as SendCard[];
    // one draft saved again takes the place of the one shown
    drafts =
      drafts.length > fresh.length
        ? drafts.map((d) => fresh.find((f) => f.draftId === d.draftId) ?? d)
        : fresh;
  }
  if (!drafts.some((d) => d.draftId === openId)) openId = drafts[0]?.draftId;
}

/** The assistant did not press Send, so it is told what came of it. */
async function report(b: SendBox) {
  const sent = b.results.filter(went).length;
  const words = `The student pressed Send in Orbit's box. ${sent} of ${b.drafts.length} sent${b.sendAt ? ' or scheduled' : ''}. ${b.drafts
    .map((d) => `${d.name}: ${stand(d)}`)
    .join('; ')}`;
  if (words === told) return;
  told = words;
  await tellModel(words);
}

async function look() {
  if (!code) return;
  try {
    const a = await callTool('approve_send', { code, look: true });
    // asked before the press, so it no longer says where the box stands
    if (pressing) return;
    if (!a.isError) {
      problem = '';
      take(a._meta?.['orbit/card'] as Record<string, unknown> | undefined);
    } else {
      // it could not be checked, so nothing is claimed about it, and it is asked again
      problem = textOf(a);
      if (box?.state === 'sending') setTimeout(look, POLL_MS * 4);
    }
  } catch {
    if (box?.state === 'sending') setTimeout(look, POLL_MS * 2);
  }
  draw();
}

const review = (ids: string[]) => run('Opening', () => callTool('review_and_send', { draft_ids: ids }));
const press = (past: boolean) => {
  const before = box;
  if (busy || pressing || !before) return;
  pressing = true;
  box = { ...before, state: 'sending', results: before.results.filter((r) => !r.past) };
  void run('', () => callTool('approve_send', { code, ...(past ? { past_safe: true } : {}) })).then(() => {
    pressing = false;
    // it did not reach Orbit: the box is as it was before the press
    if (!problem) return;
    box = before;
    draw();
  });
};

function save(d: SendCard) {
  const body = (document.getElementById('body') as HTMLTextAreaElement).value;
  const subject = (document.getElementById('subject') as HTMLInputElement | null)?.value;
  if (!body.trim()) return;
  editing = false;
  // shown at once, so a slow save never flashes the old words; the saved ones take their place
  const before = drafts;
  drafts = drafts.map((x) => (x.draftId === d.draftId ? { ...x, body, subject: subject ?? x.subject } : x));
  void run('Saving', () =>
    callTool('edit_draft', {
      draft_id: d.draftId,
      body,
      ...(subject !== undefined ? { subject } : {}),
      ...(box && code ? { code } : {}),
    }),
  ).then(() => {
    if (!problem) return;
    drafts = before;
    draw();
  });
}

/** Where it goes, always in full: this is what the student approves. */
const goes = (d: SendCard, tag: 'div' | 'span') =>
  [d.to, d.cc && `Copy to ${d.cc}`, d.files.length > 0 && `With ${d.files.join(', ')}`]
    .filter((x): x is string => !!x)
    .map((x) => h(tag, { className: 'quiet full' }, x));

function words(d: SendCard) {
  if (!editing)
    return h(
      'div',
      { className: 'words' },
      d.subject && h('div', { className: 'name' }, d.subject),
      h('div', { className: 'body' }, d.body),
    );
  const body = h('textarea', { id: 'body', value: d.body, aria: { label: 'Message' } });
  const grow = () => {
    body.style.height = 'auto';
    body.style.height = `${body.scrollHeight}px`;
  };
  body.oninput = grow;
  requestAnimationFrame(grow);
  return h(
    'div',
    { className: 'words' },
    d.channel === 'gmail' &&
      h('input', {
        id: 'subject',
        value: d.subject ?? '',
        placeholder: 'Subject',
        maxLength: 200,
        aria: { label: 'Subject' },
      }),
    body,
  );
}

function one(d: SendCard) {
  return [
    h(
      'div',
      { className: 'row' },
      h(
        'div',
        { className: 'grow' },
        h('div', { className: 'name' }, d.name),
        d.about && h('div', { className: 'quiet cut' }, d.about),
        ...goes(d, 'div'),
      ),
      h('div', { className: 'quiet' }, stand(d)),
    ),
    words(d),
  ];
}

function many() {
  const shown = all ? drafts : drafts.slice(0, SHOWN);
  const email = drafts.filter((d) => d.channel === 'gmail').length;
  const other = drafts.length - email;
  return [
    h(
      'div',
      { className: 'row' },
      h('div', { className: 'grow name' }, plural(drafts.length, 'message')),
      h(
        'div',
        { className: 'quiet' },
        [email && `${email} by email`, other && `${other} on LinkedIn`].filter(Boolean).join(', '),
      ),
    ),
    h(
      'ul',
      { className: 'list' },
      ...shown.map((d) => {
        const open = d.draftId === openId;
        return h(
          'li',
          {},
          h(
            'button',
            {
              className: 'row wide',
              aria: { expanded: String(open) },
              onclick: () => {
                if (editing) return;
                openId = open ? undefined : d.draftId;
                draw();
              },
            },
            h(
              'span',
              { className: 'grow' },
              h('span', { className: 'name block' }, d.name),
              d.about && h('span', { className: 'quiet cut block' }, d.about),
              ...goes(d, 'span'),
            ),
            h('span', { className: 'quiet' }, stand(d)),
          ),
          open && words(d),
        );
      }),
    ),
    !all &&
      drafts.length > SHOWN &&
      h(
        'button',
        { className: 'plain more', onclick: () => set(() => (all = true)) },
        `Show all ${drafts.length}`,
      ),
  ];
}

/** At most two buttons, and a line above them when there is something to say. */
function foot(): (HTMLElement | false | '' | null | undefined)[] {
  const open = drafts.find((d) => d.draftId === openId);
  const line = (text: string) => h('p', { className: 'quiet', aria: { live: 'polite' } }, text);
  const count = (n: number, b: SendBox) =>
    line(
      `${n === drafts.length ? plural(n, 'message') : `${n} of ${drafts.length}`} ${b.sendAt ? 'scheduled' : 'sent'}.`,
    );
  const bar = (...b: (HTMLElement | false | undefined)[]) => {
    const on = b.filter((x): x is HTMLElement => !!x);
    return on.length ? h('div', { className: 'bar' }, ...on) : false;
  };
  const bad = problem && h('p', { className: 'bad', aria: { live: 'assertive' } }, problem);
  if (editing && open)
    return [
      bad,
      bar(
        button('Save', true, () => save(open)),
        button('Cancel', false, () => set(() => (editing = false))),
      ),
    ];
  const edit = open && button('Edit', false, () => set(() => (editing = true)));
  if (!box) {
    const left = drafts.filter((d) => d.status === 'draft' || d.status === 'failed');
    return [
      bad,
      left.length > 0 &&
        bar(
          button('Review and send', true, () => void review(left.map((d) => d.draftId))),
          edit,
        ),
    ];
  }
  const b = box;
  const there = button('Open in Orbit', !code, () => void openLink(b.link));
  if (b.state === 'open') {
    if (!code) return [bad, bar(there)];
    const n = drafts.length;
    const label = b.sendAt ? 'Schedule' : n === 1 ? 'Send' : `Send ${n}`;
    return [
      b.sendAt && line(`Goes ${when(b.sendAt)}`),
      bad,
      bar(
        button(label, true, () => press(false)),
        problem ? there : edit,
      ),
    ];
  }
  if (b.state === 'sending') {
    const no = b.results.filter((r) => !went(r) && r.status !== 'sending').length;
    return [drafts.length > 1 && count(drafts.length - no, b), bad];
  }
  if (b.state === 'done') {
    const past = b.results.filter((r) => r.past).length;
    const sent = b.results.filter(went).length;
    return [
      drafts.length > 1 && count(sent, b),
      bad,
      past > 0 && !!code && bar(button(`Send ${past} more anyway`, true, () => press(true))),
    ];
  }
  // closed without sending
  return [
    line(b.state === 'cancelled' ? 'Closed. Nothing was sent.' : 'This box has closed. Nothing was sent.'),
    bad,
    bar(button('Open it again', true, () => void review(drafts.map((d) => d.draftId)))),
  ];
}

function draw() {
  const top = drafts.length === 1 ? one(drafts[0]!) : drafts.length ? many() : [];
  root.replaceChildren(...[...top, ...foot()].filter((x): x is HTMLElement => !!x));
}

connect('orbit-messages', (card) => {
  take(card);
  draw();
  // a chat opened again later shows the box as it was; ask where it stands now
  if (box && code) void look();
});
