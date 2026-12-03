import type { User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { updateProfile } from '../engine/settings';
import { cleanLinkedInUrl, emailProblem, isEmailShape, linkedInLinkProblem } from './profileInput';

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
