import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db/schema';
import { companyFacts, pageMayConnect, resetSearchDataForTests } from './data';

/**
 * CH-41: a no-account search used to fetch YC's company list from a host the page's own policy blocks, so every search
 * ended in a blocked request and a console error. A host the policy does not list is not asked at all.
 */

const PAGE = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
const POLICY = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(PAGE)?.[1] ?? '';

describe('the page policy decides which hosts are asked', () => {
  it('the shipped policy lists connect-src and not the YC list', () => {
    expect(POLICY).toContain('connect-src');
    expect(pageMayConnect('https://yc-oss.github.io/api/companies/all.json', POLICY)).toBe(false);
    expect(pageMayConnect('https://gmail.googleapis.com/gmail/v1/users/me/messages', POLICY)).toBe(true);
    expect(pageMayConnect('https://api.anthropic.com/v1/messages', POLICY)).toBe(true);
  });

  it('own origin, a scheme, a star and default-src are read the way a browser reads them', () => {
    const here = `${location.origin}/x`;
    expect(pageMayConnect(here, "connect-src 'self'")).toBe(true);
    expect(pageMayConnect('https://a.example/x', "connect-src 'self'")).toBe(false);
    expect(pageMayConnect('https://a.example/x', 'connect-src https:')).toBe(true);
    expect(pageMayConnect('http://a.example/x', 'connect-src https:')).toBe(false);
    expect(pageMayConnect('https://a.example/x', 'connect-src *')).toBe(true);
    expect(pageMayConnect('https://a.example/x', "default-src 'none'")).toBe(false);
    expect(pageMayConnect('https://a.example/x', "default-src 'none'; connect-src https://a.example")).toBe(
      true,
    );
    expect(pageMayConnect('https://a.example/x', "script-src 'self'")).toBe(true);
  });

  it('no policy, no limit', () => {
    expect(pageMayConnect('https://yc-oss.github.io/api/companies/all.json', '')).toBe(true);
    expect(pageMayConnect('https://yc-oss.github.io/api/companies/all.json')).toBe(true);
  });
});

describe('company facts without an account', () => {
  const meta = () => {
    const m = document.createElement('meta');
    m.setAttribute('http-equiv', 'Content-Security-Policy');
    m.setAttribute('content', POLICY);
    document.head.append(m);
    return m;
  };
  let fetched: string[];
  let tag: HTMLMetaElement | undefined;

  beforeEach(async () => {
    resetSearchDataForTests();
    await db.searchCache.clear();
    fetched = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(String(url));
        return new Response('[]', { status: 200 });
      }),
    );
  });
  afterEach(() => {
    tag?.remove();
    tag = undefined;
    vi.unstubAllGlobals();
    resetSearchDataForTests();
  });

  it('under the shipped policy, searching never asks the blocked host and still answers', async () => {
    tag = meta();
    const index = await companyFacts('local-user');
    await companyFacts('local-user', { force: true });
    expect(fetched).toEqual([]);
    expect(index).toBeTruthy();
  });

  it('with no policy on the page (the dev server), the list is asked for as before', async () => {
    await companyFacts('local-user');
    expect(fetched).toEqual(['https://yc-oss.github.io/api/companies/all.json']);
  });
});
