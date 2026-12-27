/** What happens on the page while a step is watched: the same things Orbit does by itself, on the made-up student's data. */
import { db } from '../../db/schema';
import { recordLinkedInMessages } from '../../engine/linkedinInbox';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Jonah answers on LinkedIn, read by the same code that reads a real inbox: the card moves because of what it found. */
export async function jonahReplies(): Promise<void> {
  const person = await db.people.filter((p) => p.displayName === 'Jonah Reyes').first();
  const user = person && (await db.users.get(person.userId));
  const chat = person && (await db.chats.where('personId').equals(person.id).first());
  if (!person || !user || chat?.stage !== 'outreach_sent') return;
  // long enough to see where the card is first
  await wait(900);
  const providerId = person.linkedinMemberId ?? 'walk-jonah';
  if (!person.linkedinMemberId) await db.people.update(person.id, { linkedinMemberId: providerId });
  const counterpart = { providerId, name: person.displayName };
  const sent = Date.parse(chat.firstOutreachAt ?? chat.stageEnteredAt);
  await recordLinkedInMessages(user, [
    {
      id: 'walk-jonah-1',
      chatId: 'walk-jonah',
      text: 'Hi Jonah, I am a junior at Cornell and would love to hear about your team.',
      at: new Date(sent + 1000).toISOString(),
      fromMe: true,
      counterpart,
    },
    {
      id: 'walk-jonah-2',
      chatId: 'walk-jonah',
      text: 'Hi Alex, thanks for reaching out. Happy to talk about the team.',
      at: new Date().toISOString(),
      fromMe: false,
      counterpart,
    },
  ]);
}

/** The map as it opens, with nobody faded, however it was left. */
export function everyoneOnMap(): void {
  document.querySelector<HTMLElement>('[data-testid="map-filter-all"]:not([aria-pressed="true"])')?.click();
}

/** Routes through close ties alone, as they are at first. */
export function closeTiesOnly(): void {
  document.querySelector<HTMLElement>('[data-testid="map-pool-close"]:not([aria-checked="true"])')?.click();
}
