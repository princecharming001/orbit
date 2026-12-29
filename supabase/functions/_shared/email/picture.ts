/**
 * The picture emails ("Fine lines"): Orbit's name, one big headline, one animated picture that says the message by
 * itself, a sentence, one button, and the way to stop them. Everything is centred on warm white, 600px wide, and
 * shrinks to the phone. pictures.ts draws the reader's own people into it. layout.ts is the plainer layout, for the owner's
 * spend digest.
 *
 * Tables and inline styles only, no web font needed (Inter where the reader has it). The picture is a GIF on Orbit's own
 * site whose first frame is the finished picture, for the mail apps that never play it; with pictures blocked the alt
 * text says what it shows. The colours stay light in dark mode, since the picture's own ground is that warm white.
 */
import { escapeHtml, type RenderedEmail, SITE_URL } from './layout.ts';

export interface PictureEmail {
  subject: string;
  /** the hidden line a mail app shows after the subject */
  preheader: string;
  /** one line, or two short ones that never run together */
  headline: string | string[];
  /** the headline is one large number, and this is the line under it */
  under?: string;
  /** where the picture is (a whole address, or a file in apps/web/public/email), and its drawn height at 600 wide */
  picture: { file?: string; src?: string; height: number; alt: string };
  /** the one sentence under the picture */
  said: string;
  cta: { label: string; url: string };
  /** left out for someone who is not on Orbit */
  settingsUrl?: string;
  /** one press, no sign-in; left out of the emails that are sent once and only answer something they did */
  stopUrl?: string;
  /** who sent it, when the reader may not know Orbit */
  why?: string;
  /** the company's postal address, once there is one */
  postal?: string;
}

const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const PAGE = '#f6f5f3';
const INK = '#0a0a0a';
const QUIET = '#6b655e';
const UP = '#1c652a';
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

export function renderPictureEmail(m: PictureEmail): RenderedEmail {
  const src = m.picture.src ?? `${SITE_URL}/email/${m.picture.file}`;
  const lines = [m.headline].flat();
  const foot = `font:400 14px/22px ${FONT};color:${QUIET}`;
  const link = (label: string, url: string) =>
    `<a href="${escapeHtml(url)}" target="_blank" style="${foot};text-decoration:none">${label}</a>`;
  const links = [
    m.settingsUrl ? link('Email settings', m.settingsUrl) : '',
    m.stopUrl ? link('Unsubscribe', m.stopUrl) : '',
  ]
    .filter(Boolean)
    .join('<span style="padding:0 9px">&nbsp;</span>');
  const under = [m.why && escapeHtml(m.why), links, m.postal && escapeHtml(m.postal)]
    .filter(Boolean)
    .join('<br>');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${escapeHtml(m.subject)}</title>
<style>
@media (max-width:480px){
.o-h1{font-size:36px!important;line-height:38px!important}
.o-num{font-size:88px!important;line-height:88px!important}
.o-side{padding-left:24px!important;padding-right:24px!important}
}
</style>
</head>
<body style="margin:0;padding:0;background-color:${PAGE};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${PAGE}">${escapeHtml(m.preheader)}${'&#847;&zwnj;&nbsp;'.repeat(60)}</div>
<table ${TABLE} width="100%" bgcolor="${PAGE}" style="background-color:${PAGE}">
<tr><td align="center">
<!--[if mso]><table ${TABLE} width="600" align="center"><tr><td><![endif]-->
<table ${TABLE} width="100%" style="max-width:600px;margin:0 auto">
<tr><td align="center" style="padding:28px 24px 40px;font:700 18px/22px ${FONT};letter-spacing:-0.02em;color:${INK}">ORBIT</td></tr>
<tr><td class="o-side" align="center" style="padding:0 40px 40px"><h1 class="${m.under ? 'o-num' : 'o-h1'}" style="margin:0;font:700 ${m.under ? '104px/100px' : '50px/52px'} ${FONT};letter-spacing:${m.under ? '-0.06em' : '-0.045em'};color:${INK};text-wrap:balance">${lines.map(escapeHtml).join('<br>')}</h1>${m.under ? `<div style="padding-top:8px;font:500 19px/28px ${FONT};letter-spacing:-0.015em;color:${UP}">${escapeHtml(m.under)}</div>` : ''}</td></tr>
<tr><td align="center"><img src="${escapeHtml(src)}" width="600" height="${m.picture.height}" alt="${escapeHtml(m.picture.alt)}" style="display:block;width:100%;max-width:600px;height:auto;border:0;font:400 16px/24px ${FONT};color:${QUIET}"></td></tr>
<tr><td class="o-side" align="center" style="padding:34px 60px 26px;font:400 19px/29px ${FONT};letter-spacing:-0.015em;color:${INK};text-wrap:balance">${escapeHtml(m.said)}</td></tr>
<tr><td align="center" style="padding:0 24px 48px"><table ${TABLE}><tr><td align="center" bgcolor="${INK}" style="background-color:${INK};border-radius:24px"><a href="${escapeHtml(m.cta.url)}" target="_blank" style="display:inline-block;padding:13px 24px;font:500 16px/20px ${FONT};letter-spacing:-0.01em;color:#ffffff;text-decoration:none;border-radius:24px">${escapeHtml(m.cta.label)}</a></td></tr></table></td></tr>
${under ? `<tr><td align="center" style="padding:0 24px 36px;${foot}">${under}</td></tr>` : ''}
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>
`;
  const text = [
    lines.join(' '),
    m.under,
    m.said,
    `${m.cta.label}: ${m.cta.url}`,
    [m.why, m.stopUrl && `Unsubscribe: ${m.stopUrl}`, m.postal].filter(Boolean).join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');
  return { subject: m.subject, html, text };
}
