/** After the send: who answered and what they said, who has not, and who is left (docs/plan/47-outreach-commands.md §8). */
import type { EmailMessage, Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { conversationHref } from '../../../../components/ConversationPeek';
import { db } from '../../../../db/schema';
import { latestReply, newer } from '../../../../engine/conversation';
import { summarize } from '../../../../engine/outreachSend';
import { Avatar, Button, relDate } from '../../../../ui';
import { wordsOf } from './Letter';
import { Act, Foot, Tabs } from './parts';
import type { OutreachView } from './useOutreach';

const SHOWN = 6;
type Tab = 'replied' | 'waiting' | 'notAccepted' | 'notSent';

/** The newest thing each of them wrote back, on any of the student's cards with them. */
async function repliesOf(ids: string[]): Promise<Map<string, EmailMessage>> {
  const out = new Map<string, EmailMessage>();
  for (const c of await db.chats.where('personId').anyOf(ids).toArray()) {
    const said = newer(out.get(c.personId), await latestReply(c));
    if (said) out.set(c.personId, said);
  }
  return out;
}

export function RepliesStep({
  view,
  about,
  onMore,
}: {
  view: OutreachView;
  about: string;
  onMore: () => void;
}) {
  const s = summarize(view.standing);
  const li = view.batch.outreach.channel === 'linkedin';
  const tabs: { id: Tab; label: string; ids: string[] }[] = [
    { id: 'replied', label: 'Replied', ids: s.replied },
    { id: 'waiting', label: 'Waiting', ids: s.waiting },
    ...(li ? [{ id: 'notAccepted' as const, label: 'Not accepted', ids: s.notAccepted }] : []),
    ...(!li || s.notSent.length ? [{ id: 'notSent' as const, label: 'Not sent', ids: s.notSent }] : []),
  ];
  const [picked, setPicked] = useState<Tab>();
  const [all, setAll] = useState(false);
  // it opens on what there is to read: the replies once there are any
  const at = tabs.find((t) => t.id === picked) ?? tabs.find((t) => t.ids.length) ?? tabs[0]!;
  const said = useLiveQuery(() => repliesOf(s.replied), [s.replied.join()]);
  const rows = at.ids.flatMap((id) => view.people.get(id) ?? []);
  return (
    <div
      className="my-3 rounded-[14px] border border-line bg-canvas @container"
      data-testid="result-outreach"
      data-step="replies"
    >
      <Tabs
        items={tabs.map((t) => ({ id: t.id, label: `${t.label} ${t.ids.length}` }))}
        at={at.id}
        onPick={(t) => {
          setPicked(t);
          setAll(false);
        }}
        aside={about}
      />
      {rows.length === 0 && (
        <p className="px-4 py-5 text-[13.5px] text-ink-3">
          {at.id === 'replied' ? 'No replies yet' : 'No one here'}
        </p>
      )}
      <ul className="divide-y divide-line-2 px-4">
        {(all ? rows : rows.slice(0, SHOWN)).map((p) => (
          <ReplyRow key={p.id} p={p} tab={at.id} view={view} said={said?.get(p.id)} />
        ))}
      </ul>
      {(rows.length > SHOWN || at.id === 'notSent') && rows.length > 0 && (
        <div className="border-t border-line-2">
          <Foot
            note={
              rows.length > SHOWN ? (
                <Act quiet onClick={() => setAll((v) => !v)}>
                  {all ? 'Show fewer' : `Show all ${rows.length}`}
                </Act>
              ) : undefined
            }
          >
            {at.id === 'notSent' && (
              <Button variant="primary" onClick={onMore} data-testid="outreach-more">
                Send more
              </Button>
            )}
          </Foot>
        </div>
      )}
    </div>
  );
}

function ReplyRow({ p, tab, view, said }: { p: Person; tab: Tab; view: OutreachView; said?: EmailMessage }) {
  const d = view.drafts.get(p.id);
  const s = view.standing.get(p.id);
  const line =
    tab === 'replied'
      ? said?.bodyText.replace(/\s+/g, ' ').trim()
      : tab === 'notSent' && s === 'no_address'
        ? 'No address found'
        : tab === 'notSent' && s === 'accepted'
          ? 'Accepted your request'
          : d && (d.channel === 'linkedin' || !d.subject ? wordsOf(d).replace(/\s+/g, ' ') : d.subject);
  const when = tab === 'waiting' ? d?.sentAt : undefined;
  return (
    <li className="flex h-[60px] items-center gap-2.5" data-testid="outreach-after-row">
      <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={32} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[14px] font-medium">{p.displayName}</span>
        <span className={`block truncate text-[13px] ${tab === 'replied' ? 'text-ink-2' : 'text-ink-3'}`}>
          {line ?? 'No message yet'}
        </span>
      </span>
      {when && <span className="shrink-0 text-[12.5px] text-ink-3">{relDate(when)}</span>}
      {tab === 'replied' && (
        <Link
          to={conversationHref(p.id)}
          className="shrink-0 rounded-[4px] text-[13px] font-medium text-accent outline-none hover:text-accent-2 focus-visible:ring-2 focus-visible:ring-ink/25"
          aria-label={`Reply to ${p.displayName}`}
          data-testid="outreach-reply"
        >
          Reply
        </Link>
      )}
    </li>
  );
}
