/**
 * Asks on the Friends tab (plan 29 §A1), as one card with two tabs, drawn like the outreach card's replies in the
 * chat: the intros friends asked of the student (their note, Forward and Not this one) and the intros the student
 * asked. A forward becomes a draft the student approves here like any draft, with the friend in cc; nothing goes on
 * its own. A row that has nothing left to decide is one line, and opens on its note.
 */
import type { Friend, FriendIntroAsk, ServerDraft, User } from '@orbit/core';
import { Check, ChevronDown } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Act, Foot, Grow, Tabs } from '../../chat/ui/cards/outreach/parts';
import { approveServerDraft } from '../../engine/replies';
import { Avatar, Button, cx, relDate, useToast } from '../../ui';

const TAP = 'pointer-coarse:min-h-11';
const SHOWN = 6;
/** What opens under a row starts where the row's words do: past the photo and its gap. */
const INSET = 'pl-[42px]';

type Respond = (
  ask: FriendIntroAsk,
  action: 'forward' | 'decline',
) => Promise<{ ask: FriendIntroAsk; draft: ServerDraft | null } | undefined>;

const firstOf = (name: string) => name.split(/\s+/)[0] || name;

const STATUS_WORD: Record<FriendIntroAsk['status'], string> = {
  asked: 'Asked',
  forwarded: 'Forwarded',
  declined: 'Not this time',
  expired: 'Expired',
};

/** When it happened, never in the future: the server's clock can run ahead of the student's. */
const ago = (iso: string) => relDate(new Date(Math.min(Date.parse(iso), Date.now())).toISOString());

export function AsksCard({
  received,
  mine,
  friends,
  user,
  onRespond,
  busy,
}: {
  received: FriendIntroAsk[];
  mine: FriendIntroAsk[];
  /** for the photos of who asked */
  friends: Friend[];
  user: User;
  onRespond: Respond;
  busy?: boolean;
}) {
  // it opens on what waits for the student, else on whichever side has something, and stays there once they are in it
  const [at, setAt] = useState<'received' | 'mine'>(() =>
    received.some((a) => a.status === 'asked') || !mine.length ? 'received' : 'mine',
  );
  const [all, setAll] = useState(false);
  const rows = at === 'received' ? received : mine;
  const shown = all ? rows : rows.slice(0, SHOWN);
  return (
    <div className="@container rounded-[14px] border border-line bg-canvas" data-testid="friend-asks">
      <Tabs
        items={[
          { id: 'received', label: `Asked you ${received.length}` },
          { id: 'mine', label: `You asked ${mine.length}` },
        ]}
        at={at}
        onPick={(t) => {
          setAt(t);
          setAll(false);
        }}
        testId="friend-asks-tab"
      />
      {rows.length ? (
        <ul className="divide-y divide-line-2 px-4" data-testid={`friend-asks-${at}`}>
          {shown.map((a) =>
            at === 'received' ? (
              <ReceivedAskRow
                key={a.id}
                ask={a}
                photo={friends.find((f) => f.userId === a.askerUserId)?.avatarUrl ?? undefined}
                user={user}
                onRespond={onRespond}
                busy={busy}
              />
            ) : (
              <MyAskRow key={a.id} ask={a} />
            ),
          )}
        </ul>
      ) : (
        <p className="px-4 py-5 text-[13.5px] text-ink-3" data-testid="friend-asks-empty">
          {at === 'received' ? 'No one yet' : 'Ask from a friend, the Map or a company page'}
        </p>
      )}
      {rows.length > SHOWN && (
        <div className="border-t border-line-2">
          <Foot
            note={
              <Act quiet onClick={() => setAll((v) => !v)}>
                {all ? 'Show fewer' : `Show all ${rows.length}`}
              </Act>
            }
          />
        </div>
      )}
    </div>
  );
}

/** Where an ask stands, at the right of its row. */
function Standing({ ask }: { ask: FriendIntroAsk }) {
  const when = ask.status === 'asked' ? ask.createdAt : ask.answeredAt;
  return (
    <span
      className="flex shrink-0 items-center gap-1.5 text-[12.5px] text-ink-3"
      data-testid="friend-ask-status"
    >
      {ask.status === 'forwarded' && <Check size={13} className="text-good" aria-hidden />}
      {STATUS_WORD[ask.status]}
      {when && ask.status !== 'expired' && ` ${ago(when)}`}
    </span>
  );
}

function Who({
  name,
  photo,
  id,
  tag,
  line,
}: {
  name: string;
  photo?: string;
  id?: string;
  tag?: ReactNode;
  line: string;
}) {
  return (
    <>
      <Avatar name={name} src={photo} id={id} size={32} lazy />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[14px] font-medium text-ink">
          {name}
          {tag}
        </span>
        <span className="block truncate text-[13px] text-ink-3">{line}</span>
      </span>
    </>
  );
}

function Note({ children }: { children: string }) {
  return (
    <p
      className={cx(
        INSET,
        'max-w-[660px] whitespace-pre-wrap pb-4 text-[13.5px] leading-[1.55] text-ink-2 [overflow-wrap:anywhere]',
      )}
      data-testid="friend-ask-note-text"
    >
      {children}
    </p>
  );
}

/** A row with nothing to decide: one line that opens on the note. */
function QuietRow({ who, ask }: { who: ReactNode; ask: FriendIntroAsk }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="group/row flex h-[60px] w-full items-center gap-2.5 rounded-[6px] text-left outline-none focus-visible:ring-2 focus-visible:ring-ink/25"
        data-testid="friend-ask-open"
      >
        {who}
        <Standing ask={ask} />
        <ChevronDown
          size={14}
          className={cx(
            'shrink-0 text-[#c9c7c2] transition-transform duration-200 group-hover/row:text-ink-2',
            open && 'rotate-180',
          )}
          aria-hidden
        />
      </button>
      {open && <Note>{ask.note}</Note>}
    </>
  );
}

/** One of the student's own asks: who they want to meet, and through whom. */
function MyAskRow({ ask }: { ask: FriendIntroAsk }) {
  const friend = firstOf(ask.friendName);
  return (
    <li data-testid="friend-ask-mine" data-status={ask.status}>
      <QuietRow
        ask={ask}
        who={
          <Who
            name={ask.targetName}
            photo={ask.targetPhotoUrl ?? undefined}
            id={ask.askerPersonId ?? undefined}
            line={
              ask.status === 'forwarded'
                ? `Thank ${friend} when ${firstOf(ask.targetName)} replies`
                : ask.targetCompany
                  ? `${ask.targetCompany}, through ${friend}`
                  : `Through ${friend}`
            }
          />
        }
      />
    </li>
  );
}

/** An ask a friend made of the student: the note, Forward (a draft to approve) and Not this one. */
function ReceivedAskRow({
  ask,
  photo,
  user,
  onRespond,
  busy,
}: {
  ask: FriendIntroAsk;
  photo?: string;
  user: User;
  onRespond: Respond;
  busy?: boolean;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState<ServerDraft | null>(null);
  const [body, setBody] = useState('');
  const [approving, setApproving] = useState(false);
  const [approved, setApproved] = useState<string>();
  const askerFirst = firstOf(ask.askerName);
  const targetFirst = firstOf(ask.targetName);
  const forward = async () => {
    const r = await onRespond(ask, 'forward');
    if (r?.draft) {
      setDraft(r.draft);
      setBody(r.draft.body);
    }
  };
  /**
   * Approve and send reads as sent the moment it is pressed; the email goes out behind. A refusal brings the draft
   * back with the reason (a toast says it too, on whatever page the student is on). A send held for a later time says
   * so once the server answers.
   */
  const approve = async () => {
    if (!draft || approving) return;
    setApproving(true);
    const sent = `Sent to ${targetFirst}, with ${askerFirst} in cc.`;
    setApproved(sent);
    toast.push({ text: sent, tone: 'good' });
    try {
      const r = await approveServerDraft(user, draft, { body }).catch((e: unknown) => ({
        ok: false as const,
        message: e instanceof Error ? e.message : 'Try again.',
      }));
      if (!r.ok) {
        setApproved(undefined);
        toast.push({
          text: `The intro to ${ask.targetName} did not go. ${r.message}`,
          tone: 'bad',
          ttl: 12_000,
        });
        return;
      }
      if (
        r.draft.status === 'scheduled' &&
        r.draft.sendAt &&
        Date.parse(r.draft.sendAt) - Date.now() > 60_000
      )
        setApproved(r.text);
    } finally {
      setApproving(false);
    }
  };
  const who = (
    <Who
      name={ask.askerName}
      photo={photo}
      tag={
        ask.group && (
          <span className="font-normal text-ink-3" data-testid="friend-ask-group">
            {' '}
            {ask.group}
          </span>
        )
      }
      line={`Wants to meet ${ask.targetName}${ask.targetCompany ? ` at ${ask.targetCompany}` : ''}`}
    />
  );
  const open = ask.status === 'asked' && !draft;
  return (
    <li data-testid="friend-ask-received" data-status={ask.status}>
      {open ? (
        <>
          <div className="flex min-h-[60px] flex-wrap items-center gap-x-4 gap-y-2.5 py-3">
            <span className="flex min-w-0 flex-1 basis-[230px] items-center gap-2.5">{who}</span>
            <span className="ml-auto flex items-center gap-4">
              <Act quiet onClick={() => void onRespond(ask, 'decline')} disabled={busy}>
                Not this one
              </Act>
              <Button
                size="sm"
                variant="primary"
                className={TAP}
                onClick={() => void forward()}
                loading={busy}
              >
                Forward
              </Button>
            </span>
          </div>
          <Note>{ask.note}</Note>
        </>
      ) : draft && !approved ? (
        // the note is on its way to being a message below: it is not forwarded until that is approved
        <div className="flex h-[60px] items-center gap-2.5">{who}</div>
      ) : (
        <QuietRow ask={ask} who={who} />
      )}
      {draft && !approved && (
        <div className={cx(INSET, 'fade-up pb-4')} data-testid="friend-forward-draft">
          <div className="text-[12.5px] text-ink-3">
            To {ask.targetName}, {askerFirst} in cc
          </div>
          {draft.subject && <div className="mt-2 text-[14px] font-medium">{draft.subject}</div>}
          <Grow
            value={body}
            onChange={(e) => setBody(e.target.value)}
            aria-label="The note to forward"
            className="mt-1.5 max-w-[620px] text-[14px] leading-[1.6] pointer-coarse:text-[16px]"
            data-testid="draft-body"
          />
          <div className="mt-3 flex items-center">
            <Button
              size="sm"
              variant="primary"
              className={cx('ml-auto', TAP)}
              onClick={() => void approve()}
              data-testid="draft-approve"
            >
              Approve and send
            </Button>
          </div>
        </div>
      )}
      {approved && (
        <p className={cx(INSET, 'pb-4 text-[13px] text-ink-2')} data-testid="friend-forward-approved">
          {approved}
        </p>
      )}
    </li>
  );
}
