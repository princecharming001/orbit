#!/usr/bin/env node
/**
 * The parts of Google through Composio (supabase/functions/_shared/composio.ts) that only a real key can prove. Run it
 * once, by hand, on your own account, before the feature is switched on for anyone:
 *
 *   COMPOSIO_API_KEY=… COMPOSIO_GMAIL_AUTH_CONFIG=… COMPOSIO_CALENDAR_AUTH_CONFIG=… node scripts/composio-live-check.mjs
 *   (or COMPOSIO_GOOGLE_AUTH_CONFIG=… for one connection that covers both)
 *
 * It prints a link for each connection, waits while you allow it, then: reads whose mailbox it is, sends you two emails
 * (one with a small file, through the upload address), reads free and busy, and adds one event with a Meet link and
 * deletes it. Nothing is sent to anyone but you. At the end both connections are deleted. The access is
 * not given back to Google, because that would also end your other connections through Composio. It prints no keys and no mail.
 */
const BASE = 'https://backend.composio.dev/api/v3.1';
const env = process.env;
const key = env.COMPOSIO_API_KEY;
const both = env.COMPOSIO_GOOGLE_AUTH_CONFIG;
const configs = both
  ? { mail: both }
  : { mail: env.COMPOSIO_GMAIL_AUTH_CONFIG, calendar: env.COMPOSIO_CALENDAR_AUTH_CONFIG };
if (!key || !configs.mail) {
  console.error('Set COMPOSIO_API_KEY and COMPOSIO_GMAIL_AUTH_CONFIG (or COMPOSIO_GOOGLE_AUTH_CONFIG) first.');
  process.exit(1);
}
const userId = `orbit-live-check-${Date.now()}`;
const made = [];
let failed = 0;

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'x-api-key': key, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const say = (ok, name, note = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${note ? `  (${note})` : ''}`);
};

async function connect(name, authConfig) {
  const r = await api('POST', '/connected_accounts/link', { auth_config_id: authConfig, user_id: userId });
  const id = r.body.connected_account_id;
  if (!id || !r.body.redirect_url)
    throw new Error(`no link for ${name}: ${r.status}, fields: ${Object.keys(r.body).join(', ')}`);
  made.push(id);
  console.log(`\nOpen this and allow ${name}:\n${r.body.redirect_url}\n`);
  for (let i = 0; i < 100; i++) {
    await new Promise((f) => setTimeout(f, 3000));
    const s = await api('GET', `/connected_accounts/${id}`);
    if (s.body.status === 'ACTIVE') return id;
    if (['FAILED', 'EXPIRED', 'REVOKED'].includes(s.body.status)) throw new Error(`${name}: ${s.body.status}`);
  }
  throw new Error(`${name} was not allowed within 5 minutes`);
}

async function google(id, method, endpoint, extra = {}) {
  const r = await api('POST', '/tools/execute/proxy', {
    connected_account_id: id,
    user_id: userId,
    endpoint,
    method,
    ...extra,
  });
  return { composio: r.status, status: r.body.status, data: r.body.data ?? {} };
}
const note = (r) => `Composio ${r.composio}, Google ${r.status}`;

try {
  const mail = await connect(both ? 'Google' : 'Gmail', configs.mail);
  const calendar = both ? mail : configs.calendar ? await connect('Calendar', configs.calendar) : undefined;

  const who = await google(mail, 'GET', 'https://www.googleapis.com/oauth2/v3/tokeninfo');
  const me = who.data.email;
  say(!!me && !!who.data.sub, 'whose mailbox it is', note(who));
  if (!me) throw new Error('Google did not say whose mailbox it is, so nothing was sent');
  console.log(`      permissions: ${String(who.data.scope ?? '').replaceAll('https://www.googleapis.com/auth/', '')}`);

  const head = (subject) => `From: ${me}\r\nTo: ${me}\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\n`;
  const plain = `${head('Orbit check 1 of 2')}Content-Type: text/plain; charset=UTF-8\r\n\r\nSent through Composio.`;
  const sent = await google(mail, 'POST', 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    body: { raw: Buffer.from(plain).toString('base64url') },
  });
  say(sent.status === 200 && !!sent.data.id, 'send an email', note(sent));

  // the same shape as gmailSend's upload (supabase/functions/_shared/sending/transport.ts)
  const file = Buffer.from('a small file, café').toString('base64');
  const mixed =
    `${head('Orbit check 2 of 2, with a file')}Content-Type: multipart/mixed; boundary=in\r\n\r\n` +
    '--in\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nThe file is attached.\r\n' +
    '--in\r\nContent-Type: text/plain; name=check.txt\r\nContent-Disposition: attachment; filename=check.txt\r\n' +
    `Content-Transfer-Encoding: base64\r\n\r\n${file}\r\n--in--`;
  const upload =
    '--out\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{}\r\n' +
    `--out\r\nContent-Type: message/rfc822\r\n\r\n${mixed}\r\n--out--`;
  const up = await google(
    mail,
    'POST',
    'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart',
    {
      binary_body: {
        base64: Buffer.from(upload).toString('base64'),
        content_type: 'multipart/related; boundary=out',
      },
    },
  );
  say(up.status === 200 && !!up.data.id, 'send an email with a file (open it and check the file)', note(up));

  if (calendar) {
    const CAL = 'https://www.googleapis.com/calendar/v3';
    const primary = await google(calendar, 'GET', `${CAL}/calendars/primary`);
    say(primary.data.id === me, "the calendar's id is the address", note(primary));
    const from = new Date(Date.now() + 86_400_000);
    const to = new Date(from.getTime() + 1_800_000);
    const busy = await google(calendar, 'POST', `${CAL}/freeBusy`, {
      body: { timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: 'primary' }] },
    });
    say(busy.status === 200 && !!busy.data.calendars, 'free and busy', note(busy));
    const event = await google(calendar, 'POST', `${CAL}/calendars/primary/events?conferenceDataVersion=1`, {
      body: {
        summary: 'Orbit check, deleted in a moment',
        start: { dateTime: from.toISOString() },
        end: { dateTime: to.toISOString() },
        conferenceData: {
          createRequest: { requestId: userId, conferenceSolutionKey: { type: 'hangoutsMeet' } },
        },
      },
    });
    say(event.status === 200 && !!event.data.hangoutLink, 'an event with a Meet link', note(event));
    if (event.data.id) {
      const gone = await google(calendar, 'DELETE', `${CAL}/calendars/primary/events/${event.data.id}`);
      say(gone.status === 204 || gone.status === 200, 'the event deleted again', note(gone));
    }
  }
} catch (e) {
  failed++;
  console.error(`FAIL  ${e.message}`);
} finally {
  for (const id of made) {
    const r = await api('DELETE', `/connected_accounts/${id}`).catch(() => ({ status: 0 }));
    say(r.status === 200, 'connection deleted', `Composio ${r.status}`);
  }
}
console.log(failed ? `\n${failed} not working. Do not switch it on yet.` : '\nAll of it works.');
process.exit(failed ? 1 : 0);
