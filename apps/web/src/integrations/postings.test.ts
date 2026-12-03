import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setConnectorsMockForTests } from './connectorsMock';
import { plausibleCompany, postingFromText, readPosting } from './postings';
import { setUnipileUrlForTests } from './unipile';

/** The server's answer to /posting, as the proxy would give it. */
const answering = (body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

describe('reading a job link in the app', () => {
  beforeEach(() => {
    setConnectorsMockForTests(false);
    setUnipileUrlForTests('https://proxy.test');
  });
  afterEach(() => {
    setConnectorsMockForTests(undefined);
    setUnipileUrlForTests(undefined);
  });

  it('a job link the server could not make out still targets the company the site names', async () => {
    const r = await readPosting(
      'u1',
      { url: 'https://neuralink.com/careers/apply/?gh_jid=5663271003' },
      { fetch: answering({ ok: false, reason: 'not_a_posting', message: 'x' }) },
    );
    expect(r).toMatchObject({ ok: true, source: 'typed', posting: { company: 'Neuralink' } });
  });

  it('a page that is not a job link, a careers list and a closed job keep their own answers', async () => {
    for (const [url, reason] of [
      ['https://blog.example.com/post/7', 'not_a_posting'],
      ['https://stripe.com/careers', 'careers_list'],
      ['https://acme.com/careers/apply/?gh_jid=9999999', 'closed'],
    ] as const) {
      const r = await readPosting('u1', { url }, { fetch: answering({ ok: false, reason, message: 'm' }) });
      expect(r).toMatchObject({ ok: false, reason });
    }
  });

  it("passes the board's answer through", async () => {
    const posting = {
      company: 'Neuralink',
      role: 'Machine Learning Engineer',
      namesOnPage: { recruiters: [], managers: [] },
    };
    const r = await readPosting(
      'u1',
      { url: 'https://neuralink.com/careers/apply/?gh_jid=5663271003' },
      { fetch: answering({ ok: true, source: 'board', posting }) },
    );
    expect(r).toMatchObject({ ok: true, source: 'board', posting: { role: 'Machine Learning Engineer' } });
  });
});

describe('a line about what a student wants is not a company', () => {
  it('reads "Software Engineer Intern at Stripe", "I\'m applying to Stripe" and a bare name as before', () => {
    expect(postingFromText('Software Engineer Intern at Stripe')).toEqual({
      role: 'Software Engineer Intern',
      company: 'Stripe',
    });
    expect(postingFromText("I'm applying to Stripe")).toEqual({ role: '', company: 'Stripe' });
    expect(postingFromText('Goldman Sachs')).toEqual({ role: '', company: 'Goldman Sachs' });
    expect(postingFromText('Product Manager at Ramp.')).toEqual({ role: 'Product Manager', company: 'Ramp' });
  });

  it('makes no company out of a goal written as a sentence', () => {
    for (const goal of [
      'A summer internship at a bank or a startup',
      'I want a summer internship in finance',
      'something in tech',
      'internship at a bank or a startup',
      'Looking for product roles',
      'a bank or a startup',
    ])
      expect(postingFromText(goal), goal).toBeUndefined();
  });

  it('tells a company from a sentence about one', () => {
    for (const ok of ['Stripe', 'JPMorgan Chase', 'Goldman Sachs', 'Smith, Jones & Co', 'a16z', 'Two Sigma'])
      expect(plausibleCompany(ok), ok).toBe(true);
    for (const bad of [
      '',
      '   ',
      'a bank',
      'an investment bank',
      'my school',
      'I want a job',
      'banks or startups',
    ])
      expect(plausibleCompany(bad), bad).toBe(false);
    expect(plausibleCompany('x'.repeat(61))).toBe(false);
  });
});
