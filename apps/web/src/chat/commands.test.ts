import { describe, expect, it, vi } from 'vitest';
import {
  guessPurpose,
  matchSlash,
  type OutreachAsk,
  parseSlash,
  readCount,
  readList,
  readOutreach,
  readPasted,
  SLASH_COMMANDS,
} from './commands';

describe('commands in the chat box', () => {
  it('reads a registered name at the very start, in any case', () => {
    expect(parseSlash('/email 20 investors')).toMatchObject({
      command: { name: 'email' },
      args: '20 investors',
    });
    expect(parseSlash('/LinkedIn')).toMatchObject({ command: { name: 'linkedin' }, args: '' });
    expect(parseSlash('/email\nana@x.com')?.args).toBe('ana@x.com');
  });

  it('leaves everything else an ordinary message', () => {
    for (const t of ['/emails x', '/usr/bin', ' /email x', 'email x', '/', '/email/x', 'try /email x'])
      expect(parseSlash(t), t).toBeUndefined();
  });

  it('matches what is typed so far', () => {
    expect(matchSlash('/').map((c) => c.name)).toEqual(['email', 'linkedin']);
    expect(matchSlash('/EM').map((c) => c.name)).toEqual(['email']);
    expect(matchSlash('/zz')).toEqual([]);
  });

  it('runs by handing what it read to the screen, and does nothing without words', async () => {
    const openOutreach = vi.fn(async (_: OutreachAsk) => undefined);
    const email = SLASH_COMMANDS[0]!;
    await email.run({ openOutreach }, '  ');
    expect(openOutreach).not.toHaveBeenCalled();
    await email.run({ openOutreach, goalKinds: ['fundraising'] }, '5 people in fintech');
    expect(openOutreach.mock.calls[0]![0]).toMatchObject({
      channel: 'email',
      count: 5,
      purpose: 'investors',
      query: 'people in fintech',
    });
  });
});

describe('the words after a command', () => {
  it('takes a leading number as how many only before a lower-case word, 1 to 40', () => {
    expect(readCount('30 analysts at banks')).toEqual({ count: 30, rest: 'analysts at banks' });
    expect(readCount('500 Startups alumni')).toEqual({ rest: '500 Startups alumni' });
    expect(readCount('200 analysts').count).toBe(40);
    expect(readCount('0 analysts').count).toBe(1);
    expect(readCount('3d printing founders')).toEqual({ rest: '3d printing founders' });
    expect(readCount('analysts, 30 of them').count).toBeUndefined();
  });

  it('knows the lists the student keeps, and only when the words are nothing else', () => {
    expect(readList('to contact')).toBe('to_contact');
    expect(readList('everyone in To contact')).toBe('to_contact');
    expect(readList('my list')).toBe('to_contact');
    expect(readList('my targets')).toBe('targets');
    expect(readList('people at my target companies')).toBe('targets');
    expect(readList('investors to contact about fintech')).toBeUndefined();
    expect(readOutreach('linkedin', '10 to contact')).toMatchObject({
      count: 10,
      list: 'to_contact',
      query: '',
    });
  });

  it('guesses the purpose from the words, then the first goal', () => {
    expect(guessPurpose('seed investors')).toBe('investors');
    expect(guessPurpose('VCs in climate')).toBe('investors');
    expect(guessPurpose('founders in Los Angeles')).toBe('coffee');
    expect(guessPurpose('beta testers for my app')).toBe('beta');
    expect(guessPurpose('nurses to try my app')).toBe('beta');
    expect(guessPurpose('analysts', ['fundraising'])).toBe('investors');
    expect(guessPurpose('analysts', ['sales'])).toBe('coffee');
  });

  it('names the conversation without the slash', () => {
    const a = readOutreach('email', '20 seed investors in fintech');
    expect(a.title).toBe('Email outreach: seed investors in fintech');
    expect(a.turn).toBe('/email 20 seed investors in fintech');
  });
});

describe('a pasted list', () => {
  it('reads names and companies from tabs, commas and semicolons', () => {
    expect(
      readPasted('Ana Ruiz, ana@acme.com, Acme\nbo@beta.io\tBo Li\tBeta\nCy Oh; cy@gamma.co; "Gamma, Inc."'),
    ).toEqual([
      { email: 'ana@acme.com', name: 'Ana Ruiz', company: 'Acme' },
      { email: 'bo@beta.io', name: 'Bo Li', company: 'Beta' },
      { email: 'cy@gamma.co', name: 'Cy Oh', company: 'Gamma, Inc.' },
    ]);
  });

  it('drops the header and follows its columns', () => {
    expect(readPasted('Company,First name,Last name,Email\nAcme,Ana,Ruiz,ana@acme.com')).toEqual([
      { email: 'ana@acme.com', name: 'Ana Ruiz', company: 'Acme' },
    ]);
  });

  it('makes a missing name from the address and asks to check it', () => {
    expect(readPasted('priya.patel@figma.com\nxq7@figma.com')).toEqual([
      { email: 'priya.patel@figma.com', name: 'Priya Patel', checkName: true },
      { email: 'xq7@figma.com', name: 'xq7', checkName: true },
    ]);
  });

  it('reads mail-style lists, several on one line, and each address once', () => {
    expect(readPasted('Ana Ruiz <ana@acme.com>, Bo Li <bo@beta.io>, ANA@acme.com')).toEqual([
      { email: 'ana@acme.com', name: 'Ana Ruiz' },
      { email: 'bo@beta.io', name: 'Bo Li' },
    ]);
  });

  it('never puts the addresses in the title or the kept turn, nor reads a purpose from them', () => {
    const a = readOutreach('email', 'ana@vc.com\nbo@beta.io');
    expect(a).toMatchObject({
      title: 'Email outreach: 2 pasted people',
      turn: '/email 2 pasted people',
      purpose: 'coffee',
      query: '',
    });
    expect(a.pasted).toHaveLength(2);
    // LinkedIn has no use for addresses
    expect(readOutreach('linkedin', 'ana@vc.com').pasted).toBeUndefined();
  });
});
