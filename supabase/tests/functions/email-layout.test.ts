import { describe, expect, it } from 'vitest';
import {
  type EmailSpec,
  escapeHtml,
  initialsOf,
  MARK_URL,
  renderEmail,
  SITE_URL,
} from '../../functions/_shared/email/layout.ts';
import {
  bountyEmail,
  friendInviteEmail,
  INBOX_URL,
  needsYouEmail,
} from '../../functions/_shared/email/messages.ts';
import { buildMime, rawMessage } from '../../functions/_shared/sending/mime.ts';
import { makeMailer, RESEND_URL } from '../../functions/_shared/services.ts';
import { readyEmail } from '../../functions/orbit-notify/notify.ts';
import {
  type CostDigest,
  costDigestEmail,
  costDigestText,
  DEFAULT_COST_THRESHOLDS,
} from '../../functions/orbit-worker/handlers/cost.ts';
import { decodeHeader, parseMime } from '../helpers/mime.ts';

/**
 * The emails Orbit sends as the product (the friend invite, "your Orbit is ready", the Needs you nudge, the owner's
 * spend digest) all go out in one layout, _shared/email/layout.ts, as two parts: the plain note and its HTML twin.
 * These check the layout itself (escaping, the link in both parts, the preheader, inline styles only, the copy rules,
 * Gmail's clipping size), each email built on it, and the multipart message the invite rides in through Gmail.
 */

const LINK = 'https://tryorbit.today/friends/join/k3Jx9QmT2bVwL7pRa8Zc4N';

const digest: CostDigest = {
  day: '2026-11-29',
  totalUsd: 9.4213,
  anthropicUsd: 7.812,
  providers: [
    { source: 'ledger', provider: 'anthropic', operation: 'compose', calls: 212, units: null, usd: 4.2031 },
    { source: 'ledger', provider: 'hunter', operation: 'find', calls: 12, units: 12, usd: 0.6291 },
  ],
  users: [],
  chat: null,
  hunterMonthCredits: 41,
  linkedin: [],
  linkedinPeakShare: null,
  jobs: { runs: 1840, errors: 6, isolateDeaths: 1, deadLetters: 0, byKind: [] },
  switchedOff: ['hunter'],
  unipileAccounts: null,
  unipile: null,
  roles: null,
  thresholds: DEFAULT_COST_THRESHOLDS,
  crossed: [
    { key: 'anthropicUsdDay', value: 7.81, limit: 5 },
    { key: 'hunterMonthCredits', value: 41, limit: 30 },
  ],
  mailed: false,
};

/** every product email, with ordinary data */
const all = () => ({
  invite: friendInviteEmail({ name: 'Anish Polakala', firstName: 'Anish', link: LINK, days: 14 }),
  ready: readyEmail(
    { firstName: 'Lena', people: 1204, messages: 18_340, appUrl: SITE_URL },
    { name: 'Anish', replies: true },
  ),
  readyPlain: readyEmail({ firstName: null, people: 0, messages: 0, appUrl: SITE_URL }),
  needsYou: needsYouEmail({ personFirstName: 'Omar' }),
  bounty: bountyEmail({ what: 'message', firstName: 'Maya', link: `${SITE_URL}/friends?chat=1` }),
  digest: costDigestEmail(digest),
});

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
  '&zwnj;': '',
};
/** What a reader sees: the body with comments and tags gone and entities decoded (the hidden preheader included). */
function visible(html: string): string {
  return html
    .replace(/^[\s\S]*<body[^>]*>/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br>/g, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, n: string) => (Number(n) === 847 ? '' : String.fromCodePoint(Number(n))))
    .replace(/&[a-z]+;|&#39;/g, (e) => ENTITIES[e] ?? e)
    .replace(/[ \t]+/g, ' ')
    .trim();
}

const spec = (over: Partial<EmailSpec> = {}): EmailSpec => ({
  subject: 'A subject',
  preheader: 'The preview line.',
  headline: 'A headline',
  paragraphs: ['One paragraph.'],
  cta: { label: 'Open it', url: LINK },
  footer: 'Why you got this.',
  text: `A plain note.\n\n${LINK}`,
  ...over,
});

describe('the layout: one column, inline styles, the link in both parts', () => {
  it('escapes every string it is handed, in elements and in attributes', () => {
    const bad = '<img src=x onerror=alert(1)> & "Bobby" O\'Neil';
    const m = renderEmail(
      spec({
        subject: bad,
        preheader: bad,
        initials: '<b>',
        pairedWith: '<i>',
        headline: bad,
        paragraphs: [bad],
        stats: [{ value: bad, label: bad }],
        columns: [{ title: bad, tone: 'yes', items: [bad] }],
        rows: [{ label: bad, value: bad }],
        lines: [bad, `- ${bad}`, `${bad}:`],
        cta: { label: bad, url: `${LINK}?a=1&b="2"` },
        note: bad,
        closing: [bad],
        signoff: bad,
        footer: [bad],
      }),
    );
    expect(m.html).not.toContain('<img src=x');
    expect(m.html).not.toContain('onerror=alert(1)>');
    expect(m.html).not.toContain('"Bobby"');
    expect(m.html).not.toContain('<b>');
    expect(m.html).not.toContain('<i>');
    const escaped = '&lt;img src=x onerror=alert(1)&gt; &amp; &quot;Bobby&quot; O&#39;Neil';
    // the title, the preheader, and each of the thirteen places body text can land
    expect(m.html.split(escaped).length - 1).toBeGreaterThanOrEqual(15);
    // the one image is the layout's own
    expect(m.html.match(/<img\b/g)).toHaveLength(1);
    // a quote in a link cannot close the attribute: the address is refused outright, button and all
    expect(m.html).not.toContain('b="2"');
    expect(m.html).not.toContain('<a href="https://tryorbit.today/friends');
    expect(escapeHtml(`<a href="x">&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  });

  it('puts the link in the HTML as the button and as raw text, and in the plain part', () => {
    const m = renderEmail(spec());
    expect(m.html.split(`href="${LINK}"`).length - 1).toBe(2);
    expect(m.html).toContain(`>${LINK}</a>`);
    expect(m.html).toContain('>Open it</span>');
    expect(m.text).toContain(LINK);
    // a caller who left the link out of the plain part gets it added, once
    const forgot = renderEmail(spec({ text: 'A plain note.\n' }));
    expect(forgot.text).toBe(`A plain note.\n\n${LINK}`);
    expect(renderEmail(spec()).text).toBe(`A plain note.\n\n${LINK}`);
    // an ampersand in a real link is escaped in the attribute and still the same link
    const q = renderEmail(spec({ cta: { label: 'Go', url: `${LINK}?a=1&b=2` }, text: 'x' }));
    expect(q.html).toContain(`href="${LINK}?a=1&amp;b=2"`);
    expect(q.text).toBe(`x\n\n${LINK}?a=1&b=2`);
  });

  it('drops a button whose address is not http(s), and renders without one at all', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'mailto:a@b.co', '//evil.example', ' ']) {
      const m = renderEmail(spec({ cta: { label: 'Open it', url }, text: 'A plain note.' }));
      expect(m.html).not.toContain('Open it');
      expect(m.html).not.toContain('javascript:');
      expect(m.html).not.toContain('paste this link');
      expect(m.text).toBe('A plain note.');
    }
    const none = renderEmail(spec({ cta: undefined, text: 'A plain note.' }));
    expect(none.html).toContain('A headline');
    expect(none.html).not.toContain('paste this link');
  });

  it('opens with a hidden preheader, before anything a reader sees', () => {
    const m = renderEmail(spec());
    const at = m.html.indexOf('The preview line.');
    expect(at).toBeGreaterThan(m.html.indexOf('<body'));
    expect(at).toBeLessThan(m.html.indexOf('<table'));
    const div = m.html.slice(m.html.lastIndexOf('<div', at), at);
    expect(div).toContain('display:none');
    expect(div).toContain('max-height:0');
    expect(div).toContain('mso-hide:all');
    // and filler after it, so a client does not pull the body in behind the preview
    expect(m.html.slice(at, m.html.indexOf('</div>', at))).toContain('&#847;&zwnj;&nbsp;');
    expect(visible(m.html).startsWith('The preview line.')).toBe(true);
  });

  it('does not lean on a <style> block: it holds media queries only, and every element carries its own style', () => {
    const m = renderEmail(
      spec({
        initials: 'AP',
        pairedWith: 'You',
        stats: [{ value: '1', label: 'one' }],
        columns: [{ title: 'Yes', tone: 'yes', items: ['a'] }],
        rows: [{ label: 'a', value: 'b' }],
        lines: ['Title:', '- a', 'b'],
        note: 'A note.',
        closing: ['Closing.'],
        signoff: 'Sam',
      }),
    );
    const styles = m.html.match(/<style>[\s\S]*?<\/style>/g) ?? [];
    expect(styles).toHaveLength(1);
    // with the media queries taken out, nothing is left: no rule applies outside dark mode or a narrow screen
    const css = styles[0]!.replace(/<\/?style>/g, '');
    let rest = css;
    let prev = '';
    while (rest !== prev) {
      prev = rest;
      rest = rest.replace(/@media[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    }
    expect(rest.trim()).toBe('');
    expect(css.match(/@media/g)).toHaveLength(2);
    expect(css).toContain('prefers-color-scheme:dark');
    // every piece of text and every cell is styled inline
    const stripped = m.html.replace(styles[0]!, '');
    for (const tag of ['p', 'h1', 'a', 'img', 'span']) {
      const tags = stripped.match(new RegExp(`<${tag}\\b[^>]*>`, 'g')) ?? [];
      expect(tags.length, tag).toBeGreaterThan(0);
      for (const el of tags) expect(el, el).toMatch(/ style="[^"]+"/);
    }
    for (const td of stripped.match(/<td\b[^>]*>/g) ?? [])
      if (/class="/.test(td)) expect(td, td).toMatch(/ style="[^"]+"/);
    // tables only, all for layout, none wider than the column
    expect(stripped).not.toMatch(/<(script|link|iframe|form|video|svg|object|embed)\b/i);
    for (const table of stripped.match(/<table\b[^>]*>/g) ?? [])
      expect(table).toContain('role="presentation"');
    expect(stripped).toContain('max-width:560px');
    expect(m.html).not.toMatch(/@import|@font-face|url\(/);
  });

  it('declares both colour schemes and loads one image: the hosted icon, as a PNG, decorative beside the wordmark', () => {
    const m = renderEmail(spec());
    expect(m.html).toContain('<meta name="color-scheme" content="light dark">');
    expect(m.html).toContain('<meta name="supported-color-schemes" content="light dark">');
    expect(m.html).toContain('<meta charset="utf-8">');
    expect(m.html).toMatch(/^<!doctype html>\n<html lang="en"/);
    const imgs = m.html.match(/<img\b[^>]*>/g) ?? [];
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toContain(`src="${MARK_URL}"`);
    expect(MARK_URL).toBe('https://tryorbit.today/icon-192.png');
    expect(imgs[0]).toContain('alt=""');
    expect(imgs[0]).toMatch(/width="\d+" height="\d+"/);
    expect(m.html).not.toMatch(/data:image|\.svg/);
    // every address in it is the icon, the site, or the button's own link
    const urls = new Set(
      [...m.html.matchAll(/(?:href|src)="([^"]+)"/g)].map((x) => x[1]!.replace(/&amp;/g, '&')),
    );
    expect([...urls].sort()).toEqual([SITE_URL, LINK, MARK_URL].sort());
  });

  it('keeps the button bulletproof: a coloured table cell, white text, and spacers for Outlook', () => {
    const m = renderEmail(spec());
    const cell = /<td class="o-btn"[^>]*>/.exec(m.html)![0];
    expect(cell).toContain('bgcolor="#0f3d2e"');
    expect(cell).toContain('background-color:#0f3d2e');
    const a = /<a href="[^"]+" target="_blank" style="([^"]+)">(?=<!--\[if mso\])/.exec(m.html)![1]!;
    expect(a).toContain('color:#ffffff');
    expect(a).toContain('display:inline-block');
    expect(a).toContain('padding:12px 22px');
    expect(m.html).toContain('<!--[if mso]><i style="letter-spacing:22px');
    // one button, never two
    expect(m.html.match(/class="o-btn"/g)).toHaveLength(1);
  });

  it('takes initials from a name', () => {
    expect(initialsOf('Anish Polakala')).toBe('AP');
    expect(initialsOf('  maria de la cruz ')).toBe('MC');
    expect(initialsOf('Cher')).toBe('C');
    expect(initialsOf('zoë.o’brien')).toBe('ZO');
    expect(initialsOf('Élodie Þór')).toBe('ÉÞ');
    expect(initialsOf('"<script>" x')).toBe('SX');
    expect(initialsOf('   ')).toBe('');
  });
});

describe('every product email is built on the layout', () => {
  it('follows the copy rules in both parts: no em dash, no en dash, no exclamation mark', () => {
    for (const [name, m] of Object.entries(all())) {
      expect(visible(m.html), name).not.toMatch(/[—–!]/);
      expect(`${m.subject}\n${m.text}`, name).not.toMatch(/[—–!]/);
    }
  });

  it('stays far under the size Gmail clips at, and short enough to read as source', () => {
    for (const [name, m] of Object.entries(all())) {
      expect(new TextEncoder().encode(m.html).length, name).toBeLessThan(102 * 1024);
      expect(new TextEncoder().encode(m.html).length, name).toBeLessThan(16 * 1024);
      expect(m.html.split('\n').length, name).toBeLessThanOrEqual(110);
      expect(m.html, name).toContain('<meta name="color-scheme" content="light dark">');
      expect(m.html.match(/<style>/g), name).toHaveLength(1);
      expect(m.html.match(/<h1\b/g), name).toHaveLength(1);
      expect(m.html.match(/class="o-btn"/g)?.length ?? 0, name).toBeLessThanOrEqual(1);
      expect(m.html.match(/<img\b/g), name).toHaveLength(1);
      expect(m.text.trim().length, name).toBeGreaterThan(0);
    }
  });

  it('the friend invite: who asked, what crosses and what never does, the same link and words as before', () => {
    const m = friendInviteEmail({ name: 'Anish Polakala', firstName: 'Anish', link: LINK, days: 14 });
    expect(m.subject).toBe('Anish wants to pool networks with you on Orbit');
    expect(m.text).toBe(
      [
        'Anish Polakala invited you to be friends on Orbit.',
        'Friends pool their networks: you see who they know and how well, they see yours, and intros happen in one tap. Nothing else crosses: not your messages, notes or contact details.',
        `Open this link to sign in and accept: ${LINK}`,
        'It stops working in 14 days.',
      ].join('\n\n'),
    );
    const seen = visible(m.html);
    expect(seen).toContain('Anish wants to pool networks with you');
    expect(seen).toContain('Anish Polakala invited you to be friends on Orbit.');
    expect(seen).toMatch(/AP\s+\+\s+You/);
    for (const word of ['Who you know', 'How well', 'One-tap intros']) expect(seen).toContain(word);
    for (const word of ['Your messages', 'Your notes', 'Contact details']) expect(seen).toContain(word);
    expect(seen).toContain('The link stops working in 14 days.');
    expect(seen).toContain('Anish Polakala invited you from Orbit.');
    expect(m.html.split(`href="${LINK}"`).length - 1).toBe(2);
    expect(seen.startsWith('See who they know and how well.')).toBe(true);
    // a name with markup in it is text, in the headline, the paragraph, the footer and the title
    const odd = friendInviteEmail({
      name: '<script>alert(1)</script> & Co',
      firstName: '<script>',
      link: LINK,
      days: 14,
    });
    expect(odd.html).not.toContain('<script>');
    expect(odd.html.split('&lt;script&gt;alert(1)&lt;/script&gt; &amp; Co').length - 1).toBe(2);
    expect(odd.html).toContain('<title>&lt;script&gt; wants to pool networks with you on Orbit</title>');
    expect(odd.text).toContain('<script>alert(1)</script> & Co invited you to be friends on Orbit.');
  });

  it('"your Orbit is ready": the counts, one button to the app, the sender’s voice when there is one', () => {
    const { ready, readyPlain } = all();
    const seen = visible(ready.html);
    expect(seen).toContain('Lena, your Orbit is ready');
    expect(seen).toMatch(/1,204\s+people/);
    expect(seen).toMatch(/18,340\s+messages/);
    expect(seen).toContain("Anish here. I'm building Orbit, and yours just finished setting up.");
    expect(ready.html.split(`href="${SITE_URL}"`).length - 1).toBe(3);
    expect(ready.text).toContain(`\n\n${SITE_URL}\n\n`);
    expect(seen.startsWith('1,204 people and 18,340 messages are in.')).toBe(true);
    const bare = visible(readyPlain.html);
    expect(bare).toContain(
      'Your Orbit just finished setting up: your accounts are read and your network is mapped.',
    );
    expect(bare.startsWith('Your network is mapped.')).toBe(true);
  });

  it('the Needs you nudge: the name, the inbox, nothing else', () => {
    const m = needsYouEmail({ personFirstName: 'Omar' });
    expect(m.subject).toBe('Omar asked one thing');
    expect(m.text).toBe(`Omar asked one thing. Reply in Orbit.\n\n${INBOX_URL}`);
    expect(INBOX_URL).toBe('https://tryorbit.today/inbox');
    expect(m.html.split(`href="${INBOX_URL}"`).length - 1).toBe(2);
    expect(visible(m.html)).toContain('Omar asked one thing');
    expect(needsYouEmail({ personFirstName: '<Omar>' }).html).toContain('&lt;Omar&gt; asked one thing');
  });

  it('a bounty chat: who wrote and the way to the chat, in every case', () => {
    const link = `${SITE_URL}/friends?chat=c1`;
    const of = (what: 'claim' | 'message' | 'thanked') => bountyEmail({ what, firstName: 'Maya', link });
    expect(of('claim').subject).toBe('Maya can help with your bounty');
    expect(of('claim').text).toBe(`Maya offered to help with your bounty. Read it in Orbit.\n\n${link}`);
    expect(of('message').subject).toBe('Maya wrote to you on Orbit');
    expect(of('thanked').subject).toBe('Maya thanked you for the intro');
    for (const m of [of('claim'), of('message'), of('thanked')]) {
      expect(m.html).toContain(link);
      expect(`${m.subject} ${m.text}`).not.toMatch(/[\u2014!]/);
    }
  });

  it('the spend digest: the crossed lines as rows, the rest as small print, the plain part unchanged', () => {
    const m = costDigestEmail(digest);
    expect(m.subject).toBe('Orbit spend 2026-11-29: 2 over the line');
    expect(m.text).toBe(costDigestText(digest));
    expect(m.text).toBe(
      [
        'Orbit spend for 2026-11-29 (UTC)',
        '',
        'Over the line:',
        '- Anthropic spend in the day ($): 7.81 (limit 5)',
        '- Hunter credits this month: 41 (limit 30)',
        '',
        'Total recorded: $9.42. Anthropic: $7.81.',
        'Hunter credits this month: 41.',
        'Jobs: 1840 runs, 6 errors, 1 isolate deaths, 0 dead letters.',
        'Switched off: hunter.',
        '',
        'By provider:',
        '- anthropic compose: $4.2031 over 212 calls',
        '- hunter find: $0.6291 over 12 calls',
        '',
        'The full digest is in the audit log (action cost.digest).',
      ].join('\n'),
    );
    const seen = visible(m.html);
    expect(seen).toContain('Spend for 2026-11-29');
    expect(seen).toContain('2 numbers are over the line for the day (UTC).');
    expect(seen).toMatch(/Anthropic spend in the day \(\$\)\s+7\.81 \(limit 5\)/);
    expect(seen).toContain('Switched off: hunter.');
    expect(seen).toContain('anthropic compose: $4.2031 over 212 calls');
    // no link was in the plain digest, so there is no button
    expect(m.html).not.toContain('class="o-btn"');
    expect(visible(costDigestEmail({ ...digest, crossed: digest.crossed.slice(0, 1) }).html)).toContain(
      'One number is over the line for the day (UTC).',
    );
  });
});

describe('the message the invite rides in through Gmail: multipart/alternative', () => {
  const invite = friendInviteEmail({ name: 'Zoë Müller', firstName: 'Zoë', link: LINK, days: 14 });
  const input = {
    from: 'zoe@example.com',
    fromName: 'Zoë Müller',
    to: 'friend@example.org',
    subject: invite.subject,
    body: invite.text,
    html: invite.html,
    draftId: 'invite-7f0c2f6e-1d6b-4f2a-9a55-0f3d2e000001',
    date: new Date('2026-11-30T12:00:00Z'),
  };

  it('carries the text first and the HTML second, each UTF-8 in base64, between one declared boundary', () => {
    const message = buildMime(input);
    const mime = parseMime(message);
    expect(mime.type).toBe('multipart/alternative');
    expect(mime.headers['mime-version']).toBe('1.0');
    expect(mime.boundaries).toEqual(['orbit-alt-invite-7f0c2f6e-1d6b-4f2a-9a55-0f3d2e000001']);
    const [b] = mime.boundaries;
    // the boundary opens twice and closes once, and the message ends on the close
    expect(message.split(`\r\n--${b}\r\n`).length - 1).toBe(2);
    expect(message.endsWith(`\r\n--${b}--\r\n`)).toBe(true);
    expect(mime.parts.map((p) => p.headers['content-type'])).toEqual([
      'text/plain; charset="UTF-8"',
      'text/html; charset="UTF-8"',
    ]);
    // each part decodes to exactly what was handed in (CRLF line ends), umlauts and all
    expect(mime.parts[0]!.text).toBe(invite.text.replace(/\n/g, '\r\n'));
    expect(mime.parts[1]!.text).toBe(invite.html.replace(/\n/g, '\r\n'));
    expect(mime.parts[0]!.text).toContain('Zoë Müller invited you to be friends on Orbit.');
    expect(mime.parts[1]!.text).toContain('Zoë wants to pool networks with you');
    for (const p of mime.parts) expect(p.text).toContain(LINK);
    // a mail-safe body: CRLF only, no line over 76 characters, nothing but ASCII on the wire
    expect(message.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    for (const line of message.split('\r\n')) expect(line.length).toBeLessThanOrEqual(998);
    const [, ...bodies] = message.split('\r\n\r\n');
    for (const line of bodies.join('\r\n').split('\r\n')) expect(line.length).toBeLessThanOrEqual(76);
    expect([...message].every((ch) => ch.charCodeAt(0) < 128)).toBe(true);
  });

  it('encodes a subject and a name that are not ASCII, and they read back whole', () => {
    const mime = parseMime(buildMime(input));
    expect(mime.headers.subject).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    expect(decodeHeader(mime.headers.subject!)).toBe('Zoë wants to pool networks with you on Orbit');
    expect(decodeHeader(mime.headers.from!)).toBe('Zoë Müller <zoe@example.com>');
    expect(mime.headers.to).toBe('friend@example.org');
    expect(mime.headers['x-orbit-draft-id']).toBe(input.draftId);
    // an ASCII subject is left alone, and a line break in one cannot start a new header
    const plain = parseMime(buildMime({ ...input, subject: 'Gia wants to pool\r\nBcc: x@evil.example' }));
    expect(plain.headers.subject).toBe('Gia wants to pool Bcc: x@evil.example');
    expect(plain.headers.bcc).toBeUndefined();
  });

  it('is what Gmail’s send takes as raw: the same message, base64url', () => {
    const raw = rawMessage(input);
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    const mime = parseMime(raw, true);
    expect(mime.parts.map((p) => p.type)).toEqual(['text/plain', 'text/html']);
    expect(Buffer.from(raw, 'base64url').toString('utf8')).toBe(buildMime(input));
  });

  it('with a file too, the alternatives sit together as the first part of multipart/mixed', () => {
    const message = buildMime({
      ...input,
      attachments: [{ name: 'one.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([1, 2, 3]) }],
    });
    const mime = parseMime(message);
    expect(mime.type).toBe('multipart/mixed');
    expect(mime.boundaries).toHaveLength(2);
    expect(new Set(mime.boundaries).size).toBe(2);
    expect(mime.parts.map((p) => p.type)).toEqual(['text/plain', 'text/html', 'application/pdf']);
    expect([...mime.parts[2]!.bytes]).toEqual([1, 2, 3]);
    expect(mime.parts[1]!.text).toBe(invite.html.replace(/\n/g, '\r\n'));
  });

  it('leaves a message with no HTML exactly as it was: the student’s own outreach stays one plain part', () => {
    const own = {
      from: 'gia@example.com',
      to: 'dan@example.org',
      subject: 'Quick question',
      body: 'Hi Dan,\n\nA plain note.\n\nGia',
      draftId: 'd-1',
      date: new Date('2026-11-30T12:00:00Z'),
    };
    expect(buildMime(own)).toBe(
      [
        'From: gia@example.com',
        'To: dan@example.org',
        'Subject: Quick question',
        'Date: Mon, 30 Nov 2026 12:00:00 GMT',
        'MIME-Version: 1.0',
        'X-Orbit-Draft-Id: d-1',
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from('Hi Dan,\r\n\r\nA plain note.\r\n\r\nGia').toString('base64'),
        '',
      ].join('\r\n'),
    );
    expect(buildMime(own)).not.toContain('multipart');
    expect(buildMime(own)).not.toContain('text/html');
    // and with a file: the text, then the file, as before
    const withFile = parseMime(
      buildMime({
        ...own,
        attachments: [{ name: 'cv.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([9]) }],
      }),
    );
    expect(withFile.type).toBe('multipart/mixed');
    expect(withFile.boundaries).toEqual(['orbit-d-1-1']);
    expect(withFile.parts.map((p) => p.type)).toEqual(['text/plain', 'application/pdf']);
  });
});

describe('Orbit’s own mailer hands Resend both parts', () => {
  const calls: { url: string; body: Record<string, unknown>; auth: string | null }[] = [];
  const doFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      auth: new Headers(init?.headers).get('authorization'),
    });
    return new Response(JSON.stringify({ id: 'em_1' }), { status: 200 });
  }) as typeof fetch;

  it('sends html beside text when there is one, and text alone when there is not', async () => {
    const mailer = makeMailer({ resendKey: 'test-key-placeholder' } as never, doFetch);
    const m = needsYouEmail({ personFirstName: 'Omar' });
    expect(await mailer.send({ to: 'me@example.com', ...m })).toEqual({ ok: true, id: 'em_1' });
    expect(calls[0]!.url).toBe(RESEND_URL);
    expect(calls[0]!.body).toEqual({
      from: 'Orbit <orbit@tryorbit.today>',
      to: ['me@example.com'],
      subject: 'Omar asked one thing',
      text: m.text,
      html: m.html,
    });
    await mailer.send({ to: 'me@example.com', subject: 's', text: 't' });
    expect(calls[1]!.body).toEqual({
      from: 'Orbit <orbit@tryorbit.today>',
      to: ['me@example.com'],
      subject: 's',
      text: 't',
    });
  });

  it('says where a reply goes when an inbox is set, since the sending domain receives no mail', async () => {
    const mailer = makeMailer(
      { resendKey: 'test-key-placeholder', resendReplyTo: ' sam@founder.example ' } as never,
      doFetch,
    );
    await mailer.send({ to: 'me@example.com', subject: 's', text: 't' });
    expect(calls.at(-1)!.body).toMatchObject({ to: ['me@example.com'], reply_to: 'sam@founder.example' });
  });

  it('says why Resend refused, with addresses blanked, and stays short', async () => {
    const answer = (status: number, body: unknown) =>
      makeMailer(
        { resendKey: 'test-key-placeholder' } as never,
        (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch,
      );
    expect(
      await answer(403, {
        statusCode: 403,
        name: 'validation_error',
        message: 'You can only send testing emails to your own email address (me@example.com).',
      }).send({ to: 'me@example.com', subject: 's', text: 't' }),
    ).toEqual({
      ok: false,
      error:
        'resend 403: validation_error: You can only send testing emails to your own email address (<address>).',
    });
    expect(
      await answer(403, {
        name: 'validation_error',
        message: 'The tryorbit.today domain is not verified.',
      }).send({
        to: 'me@example.com',
        subject: 's',
        text: 't',
      }),
    ).toEqual({
      ok: false,
      error: 'resend 403: validation_error: The tryorbit.today domain is not verified.',
    });
    // no message, or not JSON at all: the bare status, as before
    expect(await answer(500, {}).send({ to: 'me@example.com', subject: 's', text: 't' })).toEqual({
      ok: false,
      error: 'resend 500',
    });
    const long = await answer(422, { name: 'x', message: 'y'.repeat(500) }).send({
      to: 'a@b.co',
      subject: 's',
      text: 't',
    });
    expect(long.ok === false && long.error.length).toBeLessThanOrEqual('resend 422: '.length + 200);
  });
});
