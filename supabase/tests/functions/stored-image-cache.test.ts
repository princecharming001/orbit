/**
 * Photos and logos copied into storage are uploaded with a cache-control a browser understands. Storage sends the
 * header back as it was given; a bare number of seconds is no directive, and every picture was asked for again each
 * time a screen showed it.
 */
import { describe, expect, it } from 'vitest';
import {
  STORED_IMAGE_CACHE,
  storageLogoWriter,
} from '../../functions/_shared/providers/linkedinCompanies.ts';
import { storagePhotoWriter } from '../../functions/orbit-connectors/people.ts';

function recorder() {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const doFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  return { sent, doFetch };
}

describe('pictures kept in storage', () => {
  it('says how long a browser may keep one, as a max-age', () => {
    expect(STORED_IMAGE_CACHE).toMatch(/^max-age=\d+$/);
    const seconds = Number(STORED_IMAGE_CACHE.split('=')[1]);
    // long enough to save the repeat requests, short of a year because a path can be written again
    expect(seconds).toBeGreaterThanOrEqual(7 * 86_400);
    expect(seconds).toBeLessThanOrEqual(90 * 86_400);
  });

  it('a person photo goes up with it', async () => {
    const { sent, doFetch } = recorder();
    const write = storagePhotoWriter('https://x.supabase.co', 'key', doFetch);
    const at = await write('abc123', new Uint8Array([1, 2, 3]).buffer, 'image/jpeg');
    expect(at).toBe('https://x.supabase.co/storage/v1/object/public/people-photos/abc123.jpg');
    expect(sent[0]?.headers['cache-control']).toBe(STORED_IMAGE_CACHE);
  });

  it('a company logo goes up with it', async () => {
    const { sent, doFetch } = recorder();
    const write = storageLogoWriter('https://x.supabase.co', 'key', doFetch);
    const at = await write!('1586', new Uint8Array([1, 2, 3]).buffer, 'image/png');
    expect(at).toBe('https://x.supabase.co/storage/v1/object/public/company-logos/1586.png');
    expect(sent[0]?.headers['cache-control']).toBe(STORED_IMAGE_CACHE);
  });
});
