import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseConnections, parseSelf } from '../parse';
import { csrfFrom, errorOf, readConnections, readSelf } from '../voyager';

const picture = {
  displayImageReference: {
    vectorImage: {
      rootUrl: 'https://media.licdn.com/dms/image/v2/abc/profile-displayphoto-shrink_',
      artifacts: [
        { width: 800, fileIdentifyingUrlPathSegment: '800_800/0/1?e=2&t=x' },
        { width: 100, fileIdentifyingUrlPathSegment: '100_100/0/1?e=2&t=x' },
        { width: 200, fileIdentifyingUrlPathSegment: '200_200/0/1?e=2&t=x' },
      ],
    },
  },
};
/** a member id as long as LinkedIn's */
const long = (n: string) => `ACoAA${n.padStart(24, '0')}`;
const [ME, P1, P2, P9] = ['Me', '1', '2', '9'].map(long) as [string, string, string, string];
const person = (id: string, more = {}) => ({
  $type: 'com.linkedin.voyager.dash.identity.profile.Profile',
  entityUrn: `urn:li:fsd_profile:${id}`,
  publicIdentifier: `slug-${id}`,
  firstName: 'Ana',
  lastName: 'Li',
  headline: ' Analyst  at Beacon ',
  profilePicture: picture,
  memorialized: false,
  ...more,
});
const at = Date.UTC(2025, 2, 4);
const expected = (id: string) => ({
  memberId: id,
  slug: `slug-${id}`,
  firstName: 'Ana',
  lastName: 'Li',
  headline: 'Analyst at Beacon',
  photoUrl: 'https://media.licdn.com/dms/image/v2/abc/profile-displayphoto-shrink_200_200/0/1?e=2&t=x',
  connectedAt: '2025-03-04T00:00:00.000Z',
});

describe('the connections list', () => {
  it('reads the normalized shape, in the list’s order, keeping only its own fields', () => {
    const conn = (id: string) => ({
      $type: 'com.linkedin.voyager.dash.relationships.Connection',
      entityUrn: `urn:li:fsd_connection:${id}`,
      createdAt: at,
      connectedMember: `urn:li:fsd_profile:${id}`,
      '*connectedMemberResolutionResult': `urn:li:fsd_profile:${id}`,
    });
    const page = parseConnections({
      data: {
        '*elements': [`urn:li:fsd_connection:${P2}`, `urn:li:fsd_connection:${P1}`],
        paging: { start: 0, count: 40 },
      },
      included: [person(P1), conn(P1), person(P2), conn(P2)],
    });
    expect(page).toEqual({ listed: 2, connections: [expected(P2), expected(P1)] });
  });

  it('reads the plain shape, and the total when there is one', () => {
    const page = parseConnections({
      elements: [
        {
          createdAt: at,
          connectedMember: `urn:li:fsd_profile:${P1}`,
          connectedMemberResolutionResult: person(P1),
        },
      ],
      paging: { total: 230 },
    });
    expect(page).toEqual({ listed: 1, connections: [expected(P1)], total: 230 });
  });

  it('counts a connection without a profile and does without missing fields', () => {
    const page = parseConnections({
      elements: [
        { createdAt: at, connectedMember: `urn:li:fsd_profile:${P9}` },
        { connectedMemberResolutionResult: { entityUrn: `urn:li:fsd_profile:${P1}`, firstName: 'Bo' } },
      ],
    });
    expect(page).toEqual({ listed: 2, connections: [{ memberId: P1, firstName: 'Bo', lastName: '' }] });
  });

  it('is an empty list at the end, and nothing at all for a shape it does not know', () => {
    expect(parseConnections({ elements: [] })).toEqual({ listed: 0, connections: [] });
    for (const odd of [null, [], 'x', {}, { data: {} }, { data: { elements: 'x' } }, { status: 200 }]) {
      expect(parseConnections(odd)).toBeUndefined();
    }
    // a page of nothing readable is a new shape, not five closed accounts
    expect(parseConnections({ elements: Array(5).fill({ person: {} }) })).toBeUndefined();
  });
});

it('leaves out what the server would refuse a whole batch for', () => {
  const rows = [
    person(P1, { publicIdentifier: 'a b/c' }),
    person('123'),
    person(P2, { publicIdentifier: 'josé-李' }),
  ];
  const page = parseConnections({ elements: rows.map((p) => ({ connectedMemberResolutionResult: p })) })!;
  expect(page.listed).toBe(3);
  expect(page.connections.map((c) => [c.memberId, c.slug])).toEqual([
    [P1, undefined],
    [P2, 'josé-李'],
  ]);
});

it('reads who the student is, in both shapes', () => {
  const mini = {
    entityUrn: `urn:li:fs_miniProfile:${ME}`,
    publicIdentifier: 'me-too',
    firstName: 'Kim',
    lastName: 'Oh',
  };
  const self = { memberId: ME, slug: 'me-too', name: 'Kim Oh' };
  expect(parseSelf({ data: { plainId: 1, '*miniProfile': mini.entityUrn }, included: [mini] })).toEqual(self);
  expect(parseSelf({ plainId: 1, miniProfile: mini })).toEqual(self);
  expect(parseSelf({ data: {} })).toBeUndefined();
});

describe('asking LinkedIn', () => {
  afterEach(() => void vi.unstubAllGlobals());

  it('takes the session cookie without its quotes', () => {
    expect(csrfFrom('a=1; JSESSIONID="ajax:123"; b=2')).toBe('ajax:123');
    expect(csrfFrom('JSESSIONID=ajax:9')).toBe('ajax:9');
    expect(csrfFrom('XJSESSIONID=ajax:9')).toBeUndefined();
  });

  it('knows why it was refused', () => {
    const e = (status: number, type = 'basic') => errorOf({ status, type } as Response);
    expect(e(200)).toBeUndefined();
    expect(e(0, 'opaqueredirect')).toBe('linkedin_signed_out');
    expect(e(401)).toBe('linkedin_signed_out');
    for (const s of [403, 429, 451, 500, 503, 999]) expect(e(s)).toBe('linkedin_said_no');
    for (const s of [400, 404, 410]) expect(e(s)).toBe('changed');
    expect(e(204)).toBe('linkedin_said_no');
  });

  it('reads a list only in the session whose owner it has asked about', async () => {
    // biome-ignore lint/suspicious/noDocumentCookie: the cookie is what is being tested
    document.cookie = 'JSESSIONID="ajax:1"';
    const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
      Response.json(url.includes('/me') ? { miniProfile: person(ME) } : { elements: [] }),
    );
    vi.stubGlobal('fetch', fetch);
    expect(await readConnections(0, 40)).toEqual({ ok: false, error: 'check_self' });
    expect(fetch).not.toHaveBeenCalled();
    expect((await readSelf()).ok).toBe(true);
    expect(await readConnections(40, 40)).toEqual({ ok: true, page: { listed: 0, connections: [] } });
    const [url, init] = fetch.mock.calls[1]!;
    expect(url).toBe(
      'https://www.linkedin.com/voyager/api/relationships/dash/connections?decorationId=com.linkedin.voyager.dash.deco.web.mynetwork.ConnectionListWithProfile-16&q=search&sortType=RECENTLY_ADDED&start=40&count=40',
    );
    expect(init!.headers).toMatchObject({ 'csrf-token': 'ajax:1', 'x-restli-protocol-version': '2.0.0' });
    // signed in as someone else since
    // biome-ignore lint/suspicious/noDocumentCookie: as above
    document.cookie = 'JSESSIONID="ajax:2"';
    expect(await readConnections(80, 40)).toEqual({ ok: false, error: 'check_self' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
