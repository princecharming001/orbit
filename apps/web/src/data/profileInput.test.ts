import type { User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { updateProfile } from '../engine/settings';
import {
  cleanLinkedInUrl,
  cleanName,
  companyNameProblem,
  emailProblem,
  goalTextProblem,
  isEmailShape,
  linkedInLinkProblem,
  NAME_MAX,
  nameProblem,
} from './profileInput';

describe('an email is anything shaped like one', () => {
  it('accepts a name, an @ and a domain with a dot', () => {
    for (const ok of ['sam@umich.edu', ' Sam.Okafor+orbit@mail.cornell.edu ', 'a_b-c@x-y.co.uk', 'sam@u.io'])
      expect(isEmailShape(ok), ok).toBe(true);
  });
  it('refuses what is missing a part, has a space, or has a second @', () => {
    for (const bad of [
      '',
      'sam',
      'sam@',
      '@umich.edu',
      'sam@umich',
      'sam@umich.',
      'sam@.edu',
      'sam@umich..edu',
      'sam umich@umich.edu',
      'a@b@umich.edu',
      'sam@-umich.edu',
      'sam@umich.e',
      `${'a'.repeat(250)}@umich.edu`,
    ])
      expect(isEmailShape(bad), bad).toBe(false);
  });
  it('says what is wrong in plain words', () => {
    expect(emailProblem('')).toBe('Add your email.');
    expect(emailProblem('sam@umich')).toMatch(/does not look like an email address/);
    expect(emailProblem('sam@umich.edu')).toBeUndefined();
  });
});

describe('a profile link is only ever a LinkedIn profile, over https', () => {
  it('accepts a profile link written any usual way and returns the https one', () => {
    for (const ok of [
      'https://www.linkedin.com/in/sam-okafor',
      'linkedin.com/in/Sam-Okafor/',
      'http://linkedin.com/in/sam-okafor?utm_source=share',
      'https://uk.linkedin.com/in/sam-okafor#top',
      '  www.linkedin.com/in/sam-okafor  ',
    ])
      expect(cleanLinkedInUrl(ok), ok).toBe('https://www.linkedin.com/in/sam-okafor');
  });
  it('refuses a script address, another site, another scheme and a LinkedIn page that is not a profile', () => {
    for (const bad of [
      'javascript:alert(1)',
      'JavaScript:alert(document.cookie)',
      ' javascript://linkedin.com/in/sam%0Aalert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'ftp://linkedin.com/in/sam',
      'https://evil.example/linkedin.com/in/sam',
      'https://linkedin.com.evil.example/in/sam',
      'https://notlinkedin.com/in/sam',
      'https://www.linkedin.com/feed/',
      'banana',
      '',
    ])
      expect(cleanLinkedInUrl(bad), bad).toBeUndefined();
  });
  it('says nothing about an empty or good link, and a sentence about a bad one', () => {
    expect(linkedInLinkProblem('')).toBeUndefined();
    expect(linkedInLinkProblem('linkedin.com/in/sam-okafor')).toBeUndefined();
    expect(linkedInLinkProblem('javascript:alert(1)')).toMatch(/not a LinkedIn profile link/);
  });
});

describe('saving the profile never stores a bad email or a bad link', () => {
  const user: User = {
    id: 'u1',
    email: 'sam@umich.edu',
    fullName: 'Sam Okafor',
    firstName: 'Sam',
    lastName: 'Okafor',
    school: 'University of Michigan',
    majors: [],
    timezone: 'America/Detroit',
    onboardingStep: 4,
    createdAt: '2026-01-01T00:00:00.000Z',
    linkedinUrl: 'https://www.linkedin.com/in/sam-okafor',
  };
  beforeEach(async () => {
    await wipeDatabase();
    await db.users.put(user);
  });

  it('keeps the saved email when the new one is not shaped like one, and trims a good one', async () => {
    await updateProfile(user.id, { email: 'sam@umich' });
    expect((await db.users.get(user.id))?.email).toBe('sam@umich.edu');
    await updateProfile(user.id, { email: '  sam.okafor@umich.edu ' });
    expect((await db.users.get(user.id))?.email).toBe('sam.okafor@umich.edu');
    // a patch that says nothing about the email leaves it alone
    await updateProfile(user.id, { school: 'Michigan' });
    expect((await db.users.get(user.id))?.email).toBe('sam.okafor@umich.edu');
  });

  it('stores a LinkedIn profile as the https address, clears it when emptied, and never stores a script address', async () => {
    await updateProfile(user.id, { linkedinUrl: 'linkedin.com/in/Sam-O' });
    expect((await db.users.get(user.id))?.linkedinUrl).toBe('https://www.linkedin.com/in/sam-o');
    await updateProfile(user.id, { linkedinUrl: 'javascript:alert(1)' });
    expect((await db.users.get(user.id))?.linkedinUrl).toBe('https://www.linkedin.com/in/sam-o');
    await updateProfile(user.id, { linkedinUrl: 'https://example.com/in/sam' });
    expect((await db.users.get(user.id))?.linkedinUrl).toBe('https://www.linkedin.com/in/sam-o');
    await updateProfile(user.id, { linkedinUrl: '  ' });
    expect((await db.users.get(user.id))?.linkedinUrl).toBeUndefined();
  });
});

describe('the email error says what is wrong with this address', () => {
  it('has a different line for a space, no @, two @, nothing before the @, no ending and two dots', () => {
    expect(emailProblem('sam okafor@umich.edu')).toBe(
      'That does not look like an email address: it has a space in it.',
    );
    expect(emailProblem('sam.umich.edu')).toBe(
      'That does not look like an email address: it needs an @, like alex@cornell.edu.',
    );
    expect(emailProblem('a@b@umich.edu')).toBe(
      'That does not look like an email address: it has more than one @.',
    );
    expect(emailProblem('@umich.edu')).toBe(
      'That does not look like an email address: it needs a name before the @.',
    );
    expect(emailProblem('sam@umich')).toBe(
      'That does not look like an email address: after the @ it needs an ending like .edu or .com.',
    );
    expect(emailProblem('sam@umich..edu')).toBe(
      'That does not look like an email address: it has two dots in a row.',
    );
  });
  it('says nothing wrong in the words: no em dash, no exclamation mark', () => {
    for (const bad of ['', 'x y', 'x', 'x@', '@x.edu', 'a@b@c.edu', 'x@y..edu'])
      expect(emailProblem(bad) ?? '', bad).not.toMatch(/[—!]/);
  });
});

describe('a name is a name: not a link, and not longer than a card can show', () => {
  it('refuses empty, a link of any kind, and a name over 60 characters', () => {
    expect(nameProblem('')).toBe('Add your name.');
    expect(nameProblem('   ')).toBe('Add your name.');
    for (const link of [
      'https://www.linkedin.com/in/sam-okafor',
      'www.sam.com',
      'linkedin.com/in/sam',
      'sam.io/me',
    ])
      expect(nameProblem(link), link).toBe('That looks like a link. Type your name instead.');
    expect(nameProblem('A'.repeat(61))).toBe('Use 60 characters or fewer.');
  });
  it('accepts the names people have, long ones and ones with marks included', () => {
    for (const ok of [
      'Sam Okafor',
      "Mary-Jane O'Neil",
      'José Álvarez',
      'Wolfeschlegelsteinhausenbergerdorff Smith-Jones',
      '李小龍',
      'A'.repeat(60),
    ])
      expect(nameProblem(ok), ok).toBeUndefined();
  });
  it('cuts a kept name at 60 characters as a reader sees them, never in half an emoji', () => {
    expect(cleanName('  Sam   Okafor ')).toBe('Sam Okafor');
    expect(cleanName('A'.repeat(80))).toBe('A'.repeat(60));
    expect(Array.from(cleanName('\u{1F600}'.repeat(70))).length).toBe(60);
    expect(NAME_MAX).toBe(60);
  });
});

describe('what a student writes about what they want is words, not a link', () => {
  it('sends a LinkedIn link to the profile, and refuses any other link', () => {
    expect(goalTextProblem('https://www.linkedin.com/in/sam')).toBe(
      'That looks like a LinkedIn link. Add it in Settings, Profile instead.',
    );
    expect(goalTextProblem('linkedin.com/in/sam')).toMatch(/LinkedIn link/);
    expect(goalTextProblem('see https://jobs.lever.co/stripe/123')).toBe(
      'That looks like a link. Write what you want in a few words instead.',
    );
  });
  it('lets any sentence through, a company or a wish', () => {
    for (const ok of [
      '',
      'A summer internship at a bank or a startup',
      'Stripe',
      'Product roles at fintech.',
      'I want to work in venture capital, maybe at Sequoia.',
    ])
      expect(goalTextProblem(ok), ok).toBeUndefined();
  });
});

describe('saving the profile name', () => {
  const user: User = {
    id: 'u2',
    email: 'sam@umich.edu',
    fullName: 'Sam Okafor',
    firstName: 'Sam',
    lastName: 'Okafor',
    school: 'University of Michigan',
    majors: [],
    timezone: 'America/Detroit',
    onboardingStep: 4,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  beforeEach(async () => {
    await wipeDatabase();
    await db.users.put(user);
  });

  it('refuses a link or an empty name, and keeps the saved one', async () => {
    expect(
      await updateProfile(user.id, { fullName: 'https://www.linkedin.com/in/sam-okafor' }),
    ).toBeUndefined();
    expect(await updateProfile(user.id, { fullName: '   ' })).toBeUndefined();
    expect((await db.users.get(user.id))?.fullName).toBe('Sam Okafor');
  });

  it('keeps a long name to 60 characters, and the first and last names follow the kept one', async () => {
    await updateProfile(user.id, { fullName: `Jordan ${'Q'.repeat(80)}` });
    const saved = (await db.users.get(user.id))!;
    expect(Array.from(saved.fullName).length).toBe(60);
    expect(saved.firstName).toBe('Jordan');
    expect(saved.fullName).toBe(`Jordan ${saved.lastName}`);
  });
});

describe('a target company is a name, not a link or an email address (audit V-7)', () => {
  it('sends a LinkedIn profile link to the profile, in the same line as the goal box', () => {
    for (const link of [
      'https://www.linkedin.com/in/sam-okafor-123',
      'linkedin.com/in/sam-okafor-123',
      'HTTP://WWW.LINKEDIN.COM/in/Sam',
    ])
      expect(companyNameProblem(link), link).toBe(
        'That looks like a LinkedIn link. Add it in Settings, Profile instead.',
      );
  });

  it('does not send a LinkedIn company page to the profile: it is a link to a company, so it says to type the name', () => {
    expect(companyNameProblem('https://www.linkedin.com/company/stripe')).toBe(
      'That looks like a link. Type the name of the company instead.',
    );
    expect(companyNameProblem('linkedin.com/school/cornell-university')).toMatch(/Type the name/);
  });

  it('refuses any other link, with or without its scheme, and a script address', () => {
    for (const link of [
      'https://stripe.com/jobs',
      'www.stripe.com',
      'stripe.com/jobs/123',
      'Stripe, https://x.com/a',
      'javascript:alert(1)',
    ])
      expect(companyNameProblem(link), link).toBe(
        'That looks like a link. Type the name of the company instead.',
      );
  });

  it('refuses an email address', () => {
    expect(companyNameProblem('sam@example.com')).toBe(
      'That looks like an email address. Type the name of the company instead.',
    );
    expect(companyNameProblem('Stripe, sam@example.com')).toMatch(/email address/);
  });

  it('lets every real company name through, one that ends like a site and a LinkedIn name included', () => {
    for (const ok of [
      '',
      '   ',
      'Stripe',
      'Goldman Sachs',
      'Evercore, Lazard',
      'Stripe, Inc.',
      'Smith, Jones & Co',
      'Booking.com',
      'Amazon.com',
      'LinkedIn',
      'AT&T',
      'McKinsey & Company',
      'J.P. Morgan',
      'Procter & Gamble',
    ])
      expect(companyNameProblem(ok), ok).toBeUndefined();
  });

  it('has no dash or exclamation mark in its lines', () => {
    for (const bad of ['https://a.com/x', 'a@b.co', 'linkedin.com/in/x', 'linkedin.com/company/x'])
      expect(companyNameProblem(bad)).not.toMatch(/[—–!]/);
  });
});
