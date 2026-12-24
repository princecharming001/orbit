/**
 * "I've talked to them" and "We haven't talked" in the person's quiet menu (plan 48): for a call or a coffee Orbit
 * cannot see, or a thread it read wrong. Only the one that would change something is offered.
 */
import type { CoffeeChat, Person } from '@orbit/core';
import { contactOf, markContact, setContactMark } from '../../engine/contact';
import { useToast } from '../../ui';
import type { RowMenuItem } from '../../ui/RowMenu';

export function useContactMarkItem(person: Person, chats: readonly CoffeeChat[] = []): RowMenuItem {
  const toast = useToast();
  const talked = contactOf(person, chats).state === 'talked';
  // saying what Orbit already sees on its own needs no mark: the old one is taken off instead
  const seen = contactOf({ ...person, contactMark: undefined }, chats).state === 'talked';
  const verdict = talked ? (seen ? 'not' : undefined) : seen ? undefined : 'talked';
  const first = person.firstName || person.displayName;
  return {
    label: talked ? 'We haven’t talked' : 'I’ve talked to them',
    title: talked
      ? 'Searches count them as someone you haven’t talked to, until you do'
      : 'For a call or a chat Orbit cannot see. Searches count them as someone you’ve talked to',
    testId: talked ? 'person-mark-not-talked' : 'person-mark-talked',
    onSelect: () => {
      void markContact(person.id, verdict).then((before) =>
        toast.push({
          text: talked ? `Noted. You haven’t talked to ${first}.` : `Noted. You’ve talked to ${first}.`,
          action: { label: 'Undo', onClick: () => void setContactMark(person.id, before) },
          ttl: 8000,
        }),
      );
    },
  };
}
