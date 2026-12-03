import 'fake-indexeddb/auto';
import type { OutboundMessage, Person, Suggestion } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';

vi.mock('./CompanyLogo', () => ({ PersonCompanyLogo: () => null, LogoText: () => null }));
// the open card on the right is not what is checked here
vi.mock('./SuggestionCard', async (orig) => ({
  ...(await orig<typeof import('./SuggestionCard')>()),
  SuggestionCard: () => null,
}));

import { DraftsSplit } from './DraftsSplit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * NU-19: a row in the wide Drafts list shows the first two lines of the message, so it does not look like an empty
 * card with only a name and a kind.
 */

const AT = '2026-10-06T10:00:00.000Z';
const person = {
  id: 'p1',
  userId: 'u1',
  displayName: 'Hannah Brooks',
  firstName: 'Hannah',
  lastName: 'Brooks',
  nameNormalized: 'hannah brooks',
  emails: [],
  relationshipType: 'unknown',
  strength: 0.2,
  interactionCount: 0,
  sources: ['manual'],
  isHuman: true,
  tags: [],
  createdAt: AT,
  updatedAt: AT,
} as Person;
const body =
  "Hi Hannah,\n\nI'm a sophomore at Lakeview Community College and I read your post about moving from design to product. Would you have fifteen minutes to talk about how you made the switch?\n\nThanks,\nSam";
const draft = {
  id: 'o1',
  userId: 'u1',
  personId: 'p1',
  channel: 'gmail',
  kind: 'outreach',
  bodyDraft: body,
  status: 'draft',
  generatedBy: 'template',
  suggestionId: 's1',
  createdAt: AT,
} as OutboundMessage;
const card = {
  id: 's1',
  userId: 'u1',
  kind: 'follow_up_bump',
  personId: 'p1',
  priorityScore: 50,
  reasonText: 'No reply yet',
  signals: {},
  payload: {},
  status: 'pending',
  dedupeKey: 's1',
  createdAt: AT,
  outboundMessageId: 'o1',
} as Suggestion;

let host: HTMLDivElement;
beforeEach(async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  await wipeDatabase();
  await db.outbound.put(draft);
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  vi.unstubAllGlobals();
  host.remove();
});

describe('Drafts, wide list rows (NU-19)', () => {
  it('a card row shows the first two lines of its message, with the school named in full', async () => {
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <MemoryRouter>
          <SessionProvider>
            <ToastProvider>
              <DraftsSplit
                groups={[{ label: 'To send', items: [card] }]}
                selectedId="s1"
                onSelect={() => {}}
                byId={new Map([[person.id, person]])}
              />
            </ToastProvider>
          </SessionProvider>
        </MemoryRouter>,
      ),
    );
    await vi.waitFor(() => expect(host.querySelector('[data-testid="drafts-row-preview"]')).not.toBeNull());
    const preview = host.querySelector('[data-testid="drafts-row-preview"]')!;
    expect(preview.className).toContain('line-clamp-2');
    // `block` after `line-clamp-2` in the stylesheet replaces its display and the row shows the whole message
    expect(preview.className.split(/\s+/)).not.toContain('block');
    expect(preview.textContent).toContain("Hi Hannah, I'm a sophomore at Lakeview Community College");
    // a row that asks for the person's attention is still one button
    expect(host.querySelectorAll('[data-testid="drafts-row"]')).toHaveLength(1);
    act(() => root.unmount());
  });
});
