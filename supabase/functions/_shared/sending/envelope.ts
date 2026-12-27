/**
 * Who a message goes to and what goes with it, as one hash: the address (or the LinkedIn profile and conversation), the
 * copy, the files. An approval given outside the app holds it (connect/sends.ts), and a message whose own no longer
 * matches at the moment it would go is not sent: approving the words is not approving another address.
 */
import { sha256Hex } from '../crypto.ts';

export interface Receiver {
  primary_email: string | null;
  linkedin_slug: string | null;
  linkedin_member_id: string | null;
}

interface Sent {
  channel: string;
  kind: string;
  via?: unknown;
  attachments?: unknown;
  thread_external_id: string | null;
}

/** The copy a friend's intro carries; nothing else has one. */
export const copyOf = (d: Pick<Sent, 'kind' | 'via'>): string | null =>
  (d.kind === 'forward_intro' && (d.via as { cc?: string } | null)?.cc) || null;

export const filesOf = (d: Pick<Sent, 'attachments'>): { id: string; name: string }[] =>
  Array.isArray(d.attachments) ? (d.attachments as { id: string; name: string }[]) : [];

export function envelopeHash(d: Sent, p: Receiver): Promise<string> {
  const email = d.channel === 'gmail';
  return sha256Hex(
    JSON.stringify([
      d.channel,
      (email ? p.primary_email : p.linkedin_slug || p.linkedin_member_id)?.trim().toLowerCase() ?? '',
      email ? (copyOf(d)?.trim().toLowerCase() ?? '') : (d.thread_external_id ?? ''),
      filesOf(d).map((f) => f.id),
    ]),
  );
}
