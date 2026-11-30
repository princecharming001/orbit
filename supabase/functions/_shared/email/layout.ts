/**
 * The one layout every email Orbit sends as the product goes out in: the friend invite, "your Orbit is ready", the
 * Needs you nudge and the owner's spend digest. Never the student's own outreach, which stays a plain personal email.
 *
 * One 560px column on the app's warm white, built from tables with inline styles only (Gmail, Apple Mail, Outlook):
 * the wordmark, an optional initials circle, one headline, a paragraph or two, at most one green button with the raw
 * link under it, and a small footer saying who sent it and why. The <style> block holds media queries only (dark
 * colours, tighter gutters on a phone); with it stripped the email reads the same. No script, no web font, and the
 * one image is the app's own hosted icon.
 *
 * Every string a caller hands in is escaped here. `text` is the plain part, written by hand for each email (a note
 * reads better typed than derived); the button's link is added to it when the caller left it out.
 */

export interface EmailSpec {
  /** the subject line, also the document title */
  subject: string;
  /** the hidden preview line a mail client shows after the subject */
  preheader: string;
  /** a person's initials in a circle above the headline (the friend who invited) */
  initials?: string;
  /** a second, outlined circle beside the initials, joined by a plus: the reader ("You") */
  pairedWith?: string;
  headline: string;
  paragraphs?: string[];
  /** two or three numbers side by side */
  stats?: { value: string; label: string }[];
  /** short lists side by side: `yes` items carry a green tick, `no` items a quiet cross */
  columns?: { title: string; tone: 'yes' | 'no'; items: string[] }[];
  /** label and value rows on hairlines */
  rows?: { label: string; value: string }[];
  /** small print: a line ending in a colon is a heading, one starting "- " a bullet, an empty one is skipped */
  lines?: string[];
  /** the one primary button; an address that is not http(s) is dropped */
  cta?: { label: string; url: string };
  /** one quiet line under the raw link */
  note?: string;
  /** paragraphs after the button */
  closing?: string[];
  /** a name on its own line, when a person signs it */
  signoff?: string;
  /** who sent it and why: one line, or a few short ones */
  footer: string | string[];
  /** the plain-text part */
  text: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export const SITE_URL = 'https://tryorbit.today';
/** the app's own icon (apps/web/public/icon-192.png), the only image an email loads */
export const MARK_URL = `${SITE_URL}/icon-192.png`;

const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const C = {
  page: '#fdfcfc',
  ink: '#1c1a17',
  ink2: '#4f4b45',
  ink3: '#777169',
  line: '#e8e6e2',
  accent: '#0f3d2e',
  soft: '#e9f2ee',
  dash: '#cfccc6',
};

/** Text made safe inside HTML, in an element or a quoted attribute. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Up to two initials from a name: the first letters of its first and last words ("Anish Polakala" is AP). */
export function initialsOf(name: string): string {
  const words = name
    .trim()
    .split(/[\s._-]+/)
    .map((w) => [...w.replace(/[^\p{L}\p{N}]/gu, '')][0])
    .filter((c): c is string => !!c);
  if (!words.length) return '';
  const picked = words.length > 1 ? [words[0]!, words[words.length - 1]!] : [words[0]!];
  return picked.join('').toUpperCase();
}

const httpUrl = (u: string) => (/^https?:\/\/[^\s<>"']+$/i.test(u.trim()) ? u.trim() : undefined);

// The preview line, then enough invisible filler that a client does not pull body text in after it.
const preheaderHtml = (s: string) =>
  `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${C.page}">${escapeHtml(s)}${'&#847;&zwnj;&nbsp;'.repeat(60)}</div>`;

const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

// Space around a paragraph is margin, never padding: Outlook's Word engine drops padding on a <p>.
const p = (s: string, cls: string, style: string, margin = '0') =>
  `<p class="${cls}" style="margin:${margin};${style}">${escapeHtml(s)}</p>`;

const body = (s: string, last: boolean) =>
  p(s, 'o-ink2', `font:400 15px/24px ${FONT};color:${C.ink2}`, last ? '0' : '0 0 14px');

/** A hairline box whose cells sit side by side; `cells` are finished <td> contents. */
function box(cells: string[], pad: string): string {
  const w = Math.floor(100 / cells.length);
  const tds = cells
    .map(
      (c, i) =>
        `<td class="o-line" width="${w}%" valign="top" style="padding:${pad};${i ? `border-left:1px solid ${C.line};` : ''}">${c}</td>`,
    )
    .join('\n');
  return `<table ${TABLE} width="100%" class="o-line" style="border:1px solid ${C.line};border-radius:10px;border-collapse:separate">
<tr>
${tds}
</tr>
</table>`;
}

const label = (s: string, tone: 'yes' | 'no') =>
  p(
    s,
    tone === 'yes' ? 'o-accent' : 'o-ink3',
    `font:600 11px/16px ${FONT};letter-spacing:0.06em;text-transform:uppercase;color:${tone === 'yes' ? C.accent : C.ink3}`,
    '0 0 8px',
  );

function column(c: NonNullable<EmailSpec['columns']>[number]): string {
  const mark =
    c.tone === 'yes'
      ? `<span class="o-accent" style="color:${C.accent};font-weight:700">&#10003;</span>`
      : `<span class="o-ink3" style="color:${C.ink3}">&#215;</span>`;
  const items = c.items
    .map(
      (it) =>
        `<tr><td width="18" valign="top" style="font:400 14px/22px ${FONT}">${mark}</td><td class="o-ink" valign="top" style="font:400 14px/22px ${FONT};color:${C.ink}">${escapeHtml(it)}</td></tr>`,
    )
    .join('\n');
  return `${label(c.title, c.tone)}\n<table ${TABLE}>\n${items}\n</table>`;
}

const stat = (s: NonNullable<EmailSpec['stats']>[number]) =>
  `${p(s.value, 'o-ink', `font:600 24px/30px ${FONT};letter-spacing:-0.02em;color:${C.ink}`)}\n${p(s.label, 'o-ink3', `font:400 13px/20px ${FONT};color:${C.ink3}`)}`;

function rowsTable(rows: NonNullable<EmailSpec['rows']>): string {
  const trs = rows
    .map((r, i) => {
      const edge = i ? `border-top:1px solid ${C.line};` : '';
      return `<tr><td class="o-ink o-line" valign="top" style="padding:11px 16px 11px 0;${edge}font:400 14px/20px ${FONT};color:${C.ink}">${escapeHtml(r.label)}</td><td class="o-ink o-line" valign="top" align="right" style="padding:11px 0;${edge}font:600 14px/20px ${FONT};color:${C.ink};white-space:nowrap">${escapeHtml(r.value)}</td></tr>`;
    })
    .join('\n');
  return `<table ${TABLE} width="100%" class="o-line" style="border-top:1px solid ${C.line};border-bottom:1px solid ${C.line}">\n${trs}\n</table>`;
}

function smallPrint(lines: string[]): string {
  return lines
    .filter((l) => l.trim())
    .map((l) => {
      if (/:$/.test(l.trim()))
        return p(l.trim(), 'o-ink', `font:600 13px/20px ${FONT};color:${C.ink}`, '14px 0 4px');
      if (l.startsWith('- '))
        return `<table ${TABLE} width="100%"><tr><td class="o-ink3" width="14" valign="top" style="font:400 13px/20px ${FONT};color:${C.ink3}">&#8226;</td><td class="o-ink2" valign="top" style="padding:0 0 4px;font:400 13px/20px ${FONT};color:${C.ink2}">${escapeHtml(l.slice(2))}</td></tr></table>`;
      return p(l, 'o-ink2', `font:400 13px/20px ${FONT};color:${C.ink2}`, '0 0 4px');
    })
    .join('\n');
}

// A button that keeps its padding in Outlook: the cell carries the colour and the radius, the <i> spacers the width.
function button(cta: { label: string; url: string }): string {
  const href = escapeHtml(cta.url);
  return `<table ${TABLE}>
<tr><td class="o-btn" align="center" bgcolor="${C.accent}" style="background-color:${C.accent};border-radius:8px">
<a href="${href}" target="_blank" style="display:inline-block;padding:12px 22px;font:600 15px/20px ${FONT};color:#ffffff;text-decoration:none;border-radius:8px;mso-padding-alt:0"><!--[if mso]><i style="letter-spacing:22px;mso-font-width:-100%;mso-text-raise:24pt">&nbsp;</i><![endif]--><span style="color:#ffffff;mso-text-raise:12pt">${escapeHtml(cta.label)}</span><!--[if mso]><i style="letter-spacing:22px;mso-font-width:-100%">&nbsp;</i><![endif]--></a>
</td></tr>
</table>`;
}

const gap = (px: number) =>
  `<div style="height:${px}px;line-height:${px}px;font-size:${px}px;mso-line-height-rule:exactly">&nbsp;</div>`;

const STYLE = `<style>
@media (prefers-color-scheme:dark){
.o-page{background-color:#151412!important}
.o-ink{color:#f4f2ef!important}
.o-ink2{color:#c2bdb5!important}
.o-ink3{color:#928c82!important}
.o-line{border-color:#302e2a!important}
.o-accent{color:#8fcdb2!important}
.o-soft{background-color:#1b352b!important;color:#bfe3d2!important}
.o-btn{background-color:#1f5a45!important}
.o-mark{border-color:#ffffff!important}
.o-dash{border-color:#57534c!important}
}
@media (max-width:480px){
.o-pad{padding:28px 20px 36px!important}
.o-h1{font-size:23px!important;line-height:30px!important}
}
</style>`;

/** The finished email: the HTML part, and the plain part with the button's link in it. */
export function renderEmail(spec: EmailSpec): RenderedEmail {
  const url = spec.cta ? httpUrl(spec.cta.url) : undefined;
  const cta = spec.cta && url ? { label: spec.cta.label, url } : undefined;
  const paragraphs = (spec.paragraphs ?? []).filter((s) => s.trim());
  const closing = (spec.closing ?? []).filter((s) => s.trim());
  const footer = [spec.footer].flat().filter((s) => s.trim());
  const blocks: string[] = [];

  blocks.push(`<table ${TABLE}>
<tr>
<td valign="middle" style="padding:0 9px 0 0"><img class="o-mark" src="${MARK_URL}" width="26" height="26" alt="Orbit" style="display:block;width:26px;height:26px;border:1px solid ${C.line};border-radius:7px;outline:none"></td>
<td class="o-ink" valign="middle" style="font:600 16px/28px ${FONT};letter-spacing:-0.01em;color:${C.ink}">Orbit</td>
</tr>
</table>`);
  blocks.push(gap(36));

  const initials = spec.initials?.trim();
  if (initials) {
    const pair = spec.pairedWith?.trim();
    const second = pair
      ? `
<td class="o-ink3" width="28" align="center" valign="middle" style="width:28px;font:400 16px/46px ${FONT};color:${C.ink3}">+</td>
<td class="o-ink3 o-dash" width="46" height="46" align="center" valign="middle" style="width:46px;height:46px;border:1px dashed ${C.dash};border-radius:24px;font:500 13px/46px ${FONT};color:${C.ink3}">${escapeHtml(pair)}</td>`
      : '';
    blocks.push(`<table ${TABLE}>
<tr>
<td class="o-soft" width="48" height="48" align="center" valign="middle" bgcolor="${C.soft}" style="width:48px;height:48px;background-color:${C.soft};border-radius:24px;font:600 16px/48px ${FONT};letter-spacing:0.02em;color:${C.accent}">${escapeHtml(initials)}</td>${second}
</tr>
</table>`);
    blocks.push(gap(20));
  }

  blocks.push(
    `<h1 class="o-ink o-h1" style="margin:0;padding:0;font:600 26px/33px ${FONT};letter-spacing:-0.02em;color:${C.ink}">${escapeHtml(spec.headline)}</h1>`,
  );
  if (paragraphs.length) {
    blocks.push(gap(12));
    blocks.push(paragraphs.map((s, i) => body(s, i === paragraphs.length - 1)).join('\n'));
  }
  if (spec.stats?.length) blocks.push(gap(24), box(spec.stats.map(stat), '16px 20px'));
  if (spec.columns?.length) blocks.push(gap(24), box(spec.columns.map(column), '16px 16px 14px'));
  if (spec.rows?.length) blocks.push(gap(24), rowsTable(spec.rows));
  if (spec.lines?.some((l) => l.trim())) blocks.push(gap(16), smallPrint(spec.lines));

  if (cta) {
    blocks.push(gap(28), button(cta), gap(16));
    blocks.push(
      `<p class="o-ink3" style="margin:0;font:400 13px/20px ${FONT};color:${C.ink3}">Or paste this link into your browser:<br><a class="o-ink2" href="${escapeHtml(cta.url)}" target="_blank" style="color:${C.ink2};text-decoration:underline;word-wrap:break-word;overflow-wrap:anywhere">${escapeHtml(cta.url)}</a></p>`,
    );
  }
  if (spec.note?.trim())
    blocks.push(gap(10), p(spec.note, 'o-ink3', `font:400 13px/20px ${FONT};color:${C.ink3}`));
  if (closing.length)
    blocks.push(gap(24), closing.map((s, i) => body(s, i === closing.length - 1)).join('\n'));
  if (spec.signoff?.trim())
    blocks.push(gap(14), p(spec.signoff, 'o-ink', `font:500 15px/24px ${FONT};color:${C.ink}`));

  blocks.push(gap(36));
  blocks.push(`<table ${TABLE} width="100%">
<tr><td class="o-line" style="border-top:1px solid ${C.line};padding:18px 0 0">
${footer.map((l) => p(l, 'o-ink3', `font:400 12px/18px ${FONT};color:${C.ink3}`)).join('\n')}
<p class="o-ink3" style="margin:8px 0 0;font:400 12px/18px ${FONT};color:${C.ink3}">Orbit &#183; <a class="o-ink3" href="${SITE_URL}" target="_blank" style="color:${C.ink3};text-decoration:underline">tryorbit.today</a></p>
</td></tr>
</table>`);

  const html = `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(spec.subject)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
${STYLE}
</head>
<body class="o-page" style="margin:0;padding:0;background-color:${C.page};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%">
${preheaderHtml(spec.preheader)}
<table ${TABLE} width="100%" class="o-page" bgcolor="${C.page}" style="background-color:${C.page}">
<tr><td align="center" style="padding:0">
<!--[if mso]><table ${TABLE} width="560" align="center"><tr><td><![endif]-->
<table ${TABLE} width="100%" style="max-width:560px;margin:0 auto">
<tr><td class="o-pad" align="left" style="padding:40px 24px 48px">
${blocks.join('\n')}
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>
`;

  const text = cta && !spec.text.includes(cta.url) ? `${spec.text.trimEnd()}\n\n${cta.url}` : spec.text;
  return { subject: spec.subject, html, text };
}
