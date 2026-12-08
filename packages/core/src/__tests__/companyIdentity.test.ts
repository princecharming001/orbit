import { describe, expect, it } from 'vitest';
import {
  companyDisplayName,
  companyIdentity,
  companyKeyResolver,
  isPlaceholderCompany,
  normalizeCompany,
  orgKeyResolver,
} from '../text/normalize';

const same = (a: string, b: string) =>
  expect({ a, b, key: normalizeCompany(a) }).toEqual({ a, b, key: normalizeCompany(b) });
const apart = (a: string, b: string) =>
  expect({ a, b, differ: normalizeCompany(a) !== normalizeCompany(b) }).toEqual({ a, b, differ: true });

describe('normalizeCompany: one company however its founders write it', () => {
  it('drops accelerator and batch segments after a bar, a dot or a spaced dash', () => {
    for (const n of [
      'Clean • YC F26',
      'Clean | Y Combinator',
      'Clean · Techstars',
      'Clean - YC S25',
      'Clean – Techstars ’24',
      'Clean | YC-backed',
      'Clean • F26',
      'Clean | JSV S26',
      'Clean • Antler',
      'Clean | Backed by Y Combinator',
      'Clean • Stanford StartX Accelerator',
      'Clean · South Park Commons',
      'Clean | 500 Global',
      'Clean • YC F26 • Techstars',
      'Clean •',
    ])
      expect({ n, key: normalizeCompany(n) }).toEqual({ n, key: 'clean' });
  });

  it('drops a program and batch written straight after the name, and bracketed programs', () => {
    for (const n of [
      'Clean YC F26',
      'Clean YC W24',
      'Clean Y Combinator S25',
      'Clean YC',
      'Clean (YC W24)',
      'Clean (YC F26) (JSV S26)',
      'Clean [YC S23]',
      'Clean (YC W24',
      'Clean Techstars',
    ])
      expect({ n, key: normalizeCompany(n) }).toEqual({ n, key: 'clean' });
  });

  it('drops a joiner the brackets leave dangling', () => {
    expect(normalizeCompany('Clean (YC F26) & (JSV S26)')).toBe('clean');
    expect(normalizeCompany('tryclean.ai (YC F26) & (JSV S26)')).toBe('tryclean');
    expect(normalizeCompany('& Clean')).toBe('clean');
  });

  it('reads a bare domain as the company its stem names', () => {
    same('clean.so', 'Clean');
    same('Notion.so', 'Notion');
    same('Booking.com', 'Booking');
    same('Amazon.com, Inc.', 'Amazon');
    same('linear.app', 'Linear');
    same('https://www.ramp.com/', 'Ramp');
    same('acme.co.uk', 'Acme');
    same('Otter.ai', 'Otter');
    expect(normalizeCompany('tryclean.ai')).toBe('tryclean');
    expect(normalizeCompany('bcg.com')).toBe('boston consulting group');
  });

  it('keeps program names that are the company itself', () => {
    expect(normalizeCompany('Y Combinator')).toBe('y combinator');
    expect(normalizeCompany('YC')).toBe('yc');
    expect(normalizeCompany('Techstars')).toBe('techstars');
    apart('Y Combinator', 'Techstars');
  });

  it('keeps genuinely different companies apart', () => {
    apart('Clean', 'Clean Energy Partners');
    apart('Clean', 'CleanSpark');
    apart('Meta', 'Metabase');
    apart('Ramp', 'Ramp Network');
    apart('Notion', 'Notion Capital');
    apart('Scale', 'Scale Venture Partners');
    apart('Gopuff', 'Puff');
    apart('Use Labs', 'Labs');
    apart('x.ai', 'X');
    apart('Coca-Cola', 'Cola');
    apart('Acme | Stripe', 'Acme');
    apart('Visit NYC', 'Visit');
    apart('Model N', 'Model N - Tesla');
    apart('Stripe', 'Square');
    apart('getaround.com', 'Around');
    expect(normalizeCompany('google.com')).toBe('google');
    expect(normalizeCompany('Gopuff')).toBe('gopuff');
    expect(normalizeCompany('Use Labs')).toBe('use labs');
    expect(normalizeCompany('Johnson & Johnson')).toBe('johnson & johnson');
    expect(normalizeCompany('Coca-Cola')).toBe('coca cola');
  });

  it('keeps the earlier rules: legal suffixes, generic tails, aliases, placeholders', () => {
    same('Stripe, Inc.', 'Stripe');
    same('McKinsey & Company', 'McKinsey');
    same('J.P. Morgan', 'JPMorgan Chase');
    same('Boston Consulting Group (BCG)', 'BCG');
    expect(normalizeCompany('Group')).toBe('group');
    expect(isPlaceholderCompany('Stealth Startup')).toBe(true);
    expect(isPlaceholderCompany('Stealth • YC F26')).toBe(true);
    expect(isPlaceholderCompany('Clean • YC F26')).toBe(false);
  });
});

describe('companyIdentity', () => {
  it('offers the unprefixed stem of a site, never applies it', () => {
    expect(companyIdentity('tryclean.ai (YC F26)')).toEqual({
      key: 'tryclean',
      domain: 'tryclean.ai',
      unprefixed: 'clean',
    });
    for (const [n, rest] of [
      ['getclean.com', 'clean'],
      ['useclean.io', 'clean'],
      ['joinclean.co', 'clean'],
      ['withclean.app', 'clean'],
      ['heyclean.so', 'clean'],
    ] as const)
      expect({ n, u: companyIdentity(n).unprefixed }).toEqual({ n, u: rest });
    // no prefix: "google.com" is never "ogle", "gopuff.com" never "puff"
    expect(companyIdentity('google.com').unprefixed).toBeUndefined();
    expect(companyIdentity('gopuff.com').unprefixed).toBeUndefined();
    expect(companyIdentity('use.ai').unprefixed).toBeUndefined();
    // a name, not a site: "Use Labs" and "Tryclean" are what they say
    expect(companyIdentity('Use Labs').unprefixed).toBeUndefined();
    expect(companyIdentity('Tryclean').unprefixed).toBeUndefined();
  });

  it('a one- or two-letter site keeps its ending', () => {
    expect(companyIdentity('x.ai').key).toBe('xai');
    expect(normalizeCompany('xAI')).toBe('xai');
  });

  it('offers a name without its last word "AI"', () => {
    expect(companyIdentity('Character AI')).toEqual({ key: 'character ai', withoutAi: 'character' });
    expect(companyIdentity('AI').withoutAi).toBeUndefined();
  });
});

describe('a headline written where the company goes', () => {
  it('reads as the company before the first bar', () => {
    for (const raw of [
      'Amazon | MBA Candidate At U.C. Berkeley Haas School of Business',
      'Amazon | UC Berkeley',
      'Amazon | Stanford MS MS&E | UC Berkeley M.E.T',
      'Amazon',
    ]) {
      expect(companyDisplayName(raw)).toBe('Amazon');
      expect(normalizeCompany(raw)).toBe(normalizeCompany('Amazon'));
    }
  });
  it('leaves two companies and a leading bar as written', () => {
    expect(companyDisplayName('Acme | Stripe')).toBe('Acme | Stripe');
    expect(companyDisplayName('| UC Berkeley')).toBe('| UC Berkeley');
  });
});

describe('companyDisplayName', () => {
  it('reads the name without brackets, programs and dangling joiners', () => {
    expect(companyDisplayName('Clean • YC F26')).toBe('Clean');
    expect(companyDisplayName('tryclean.ai (YC F26) & (JSV S26)')).toBe('tryclean.ai');
    expect(companyDisplayName('Stripe, Inc.')).toBe('Stripe, Inc.');
    expect(companyDisplayName('Acme | Stripe')).toBe('Acme | Stripe');
    expect(companyDisplayName('(YC F26)')).toBe('(YC F26)');
    expect(companyDisplayName(undefined)).toBe('');
  });
});

describe('companyKeyResolver: one student’s companies', () => {
  it('joins a try-prefixed site to the student’s company of the rest of its name', () => {
    const key = companyKeyResolver(['Clean', 'Clean • YC F26', 'tryclean.ai (YC F26) & (JSV S26)']);
    expect(key('tryclean.ai (YC F26) & (JSV S26)')).toBe('clean');
    expect(key('tryclean.ai (YC F26)')).toBe('clean');
    expect(key('Clean • YC F26')).toBe('clean');
    expect(key('Clean')).toBe('clean');
  });

  it('never joins without a company of that name', () => {
    const key = companyKeyResolver(['tryclean.ai', 'Cleanly', 'Clean Energy Partners']);
    expect(key('tryclean.ai')).toBe('tryclean');
  });

  it('keeps a prefixed site that is a company of its own', () => {
    // the student knows Getaround by name: getaround.com is Getaround, not Around
    const key = companyKeyResolver(['Getaround', 'getaround.com', 'Around']);
    expect(key('getaround.com')).toBe('getaround');
    expect(key('Around')).toBe('around');
  });

  it('joins on a site an organisation lists among its domains', () => {
    const key = companyKeyResolver([
      { name: 'Clean', domains: ['tryclean.ai'] },
      'tryclean.ai',
      'cleanhq.com',
    ]);
    expect(key('tryclean.ai')).toBe('clean');
    expect(key('cleanhq.com')).toBe('cleanhq');
  });

  it('joins "X AI" to the student’s X, and an .ai site to X', () => {
    const key = companyKeyResolver([
      'Character.ai',
      'Character AI',
      'Perplexity',
      'perplexity.ai',
      'Open AI',
    ]);
    expect(key('Character AI')).toBe('character');
    expect(key('Character.ai')).toBe('character');
    expect(key('perplexity.ai')).toBe('perplexity');
    expect(key('Open AI')).toBe('open ai');
  });

  it('never joins on placeholders or names too plain', () => {
    const key = companyKeyResolver(['Stealth', 'trystealth.com', 'Labs', 'getlabs.com', 'AI', 'Labs AI']);
    expect(key('trystealth.com')).toBe('trystealth');
    expect(key('getlabs.com')).toBe('getlabs');
    expect(key('Labs AI')).toBe('labs ai');
  });

  it('google.com is Google and Gopuff stays Gopuff whatever else the student has', () => {
    const key = companyKeyResolver(['google.com', 'Ogle', 'Gopuff', 'Puff', 'Use Labs', 'Labs']);
    expect(key('google.com')).toBe('google');
    expect(key('Gopuff')).toBe('gopuff');
    expect(key('Use Labs')).toBe('use labs');
  });

  it('a name it was not built with still gets its own key, and the context it has', () => {
    const key = companyKeyResolver(['Clean']);
    expect(key('tryclean.ai')).toBe('clean');
    expect(key('Notion.so')).toBe('notion');
    expect(key(undefined)).toBe('');
  });

  it('orgKeyResolver reads an organisation table once and again when it grows', () => {
    const orgs = new Map([['o1', { name: 'Clean', domains: [] as string[] }]]);
    expect(orgKeyResolver(orgs)('tryclean.ai')).toBe('clean');
    expect(orgKeyResolver(orgs)).toBe(orgKeyResolver(orgs));
    orgs.set('o2', { name: 'Ramp', domains: [] });
    expect(orgKeyResolver(orgs)('tryramp.com')).toBe('ramp');
  });
});
