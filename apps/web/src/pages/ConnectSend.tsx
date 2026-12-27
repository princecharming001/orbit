import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useBecomeMember } from '../components/useBecomeMember';
import { type ApiFailure, type ApiResult, callApi, type SendBox } from '../integrations/orbitApi';
import { useAccount } from '../state/useAccount';
import { Button, Input, Spinner, Textarea } from '../ui';
import { ConnectFrame, ConnectSignIn, ConnectTitle, hereInOrbit } from './Connect';

const POLL_MS = 2_500;
type Card = SendBox['cards'][number];

type Result = SendBox['results'][number];
const went = (r: Result | undefined) => r?.status === 'sent' || r?.status === 'scheduled';
/** said as done from the press on; a refusal takes the word's place */
const refused = (r: Result) => !went(r) && r.status !== 'sending';

/** Where one message stands: the words the card in the chat uses (apps/mcp/src/cards/ui/messages.ts). */
function stand(box: SendBox, c: Card): string {
  const r = box.results.find((x) => x.draftId === c.draftId);
  if (r ? r.status === 'sending' : box.state === 'sending') return box.sendAt ? 'Scheduled' : 'Sent';
  if (!r) return c.channel === 'linkedin' ? 'LinkedIn' : 'Email';
  if (r.status === 'sent') return 'Sent';
  if (r.status === 'scheduled') return r.message ?? 'Scheduled';
  if (r.past) return 'Past today’s safe amount';
  if (r.status === 'changed') return 'Not sent. It changed since this opened.';
  return `Not sent. ${r.message ?? ''}`.trim();
}

function Message({
  box,
  card,
  onSave,
}: {
  box: SendBox;
  card: Card;
  onSave: (c: Card, body: string, subject?: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(card.body);
  const [subject, setSubject] = useState(card.subject ?? '');
  const [saving, setSaving] = useState(false);
  const edit = () => {
    setBody(card.body);
    setSubject(card.subject ?? '');
    setEditing(true);
  };
  const save = async () => {
    setSaving(true);
    const ok = await onSave(card, body, card.channel === 'gmail' ? subject : undefined);
    setSaving(false);
    if (ok) setEditing(false);
  };
  return (
    <li className="py-5" data-testid="connect-message">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="font-medium">{card.name}</p>
          {card.about && <p className="truncate text-[13.5px] text-ink-3">{card.about}</p>}
          {/* where it goes, always in full: this is what the student approves */}
          {[
            card.to,
            card.cc && `Copy to ${card.cc}`,
            card.files.length > 0 && `With ${card.files.join(', ')}`,
          ]
            .filter((x) => !!x)
            .map((x) => (
              <p key={`${x}`} className="text-[13.5px] text-ink-3 [overflow-wrap:anywhere]">
                {x}
              </p>
            ))}
        </div>
        <p className="max-w-[55%] shrink-0 text-right text-[13.5px] text-ink-3">{stand(box, card)}</p>
      </div>
      {editing ? (
        <div className="mt-3 space-y-2">
          {card.channel === 'gmail' && (
            <Input
              aria-label="Subject"
              maxLength={200}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
          )}
          <Textarea
            aria-label="Message"
            rows={Math.min(16, body.split('\n').length + 4)}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <div className="flex gap-2">
            <Button variant="dark" loading={saving} disabled={!body.trim()} onClick={() => void save()}>
              Save
            </Button>
            <Button variant="ghost" disabled={saving} onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 text-[14.5px] leading-relaxed">
          {card.subject && <p className="font-medium">{card.subject}</p>}
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{card.body}</p>
          {box.state === 'open' && (
            <button
              type="button"
              onClick={edit}
              className="mt-2 inline-flex min-h-8 items-center text-[13.5px] font-medium underline-offset-4 hover:underline"
            >
              Edit
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Messages an assistant wrote, waiting for the student's press: for an app that cannot show Orbit's Send box in its
 * chat (Claude Code and others). The same box, the same rules and the same words as the one in the chat.
 */
export function ConnectSendPage() {
  const { id = '' } = useParams();
  const { signedIn } = useAccount();
  const becomeMember = useBecomeMember();
  const [box, setBox] = useState<SendBox>();
  const [failure, setFailure] = useState<ApiFailure>();
  const [busy, setBusy] = useState(false);

  const take = useCallback((r: ApiResult<SendBox>) => {
    if (r.ok) {
      setBox(r.value);
      setFailure(undefined);
    } else setFailure(r);
    return r.ok;
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again once the student is signed in
  useEffect(() => {
    void callApi('/connect/sends/get', { id }).then(take);
  }, [id, signedIn, take]);
  // each answer (or failure) while messages are going out asks for the next
  useEffect(() => {
    if (box?.state !== 'sending' || busy) return;
    const t = setTimeout(
      () => void callApi('/connect/sends/get', { id }).then(take),
      failure ? POLL_MS * 2 : POLL_MS,
    );
    return () => clearTimeout(t);
  }, [box, busy, failure, id, take]);

  if (failure?.reason === 'signed_out')
    return (
      <ConnectFrame>
        <ConnectSignIn title="Sign in to review and send" />
      </ConnectFrame>
    );
  if (!box)
    return (
      <ConnectFrame>
        {failure ? <ConnectTitle note={failure.message}>This did not open</ConnectTitle> : <Spinner />}
      </ConnectFrame>
    );

  const press = async (pastSafe: boolean) => {
    // done the moment it is pressed; what Orbit answers takes its place, and a press that did not reach it is undone
    setBusy(true);
    setFailure(undefined);
    setBox({ ...box, state: 'sending', results: box.results.filter((r) => !r.past) });
    const ok = take(await callApi('/connect/sends/approve', { id, ...(pastSafe ? { pastSafe: true } : {}) }));
    if (!ok) setBox(box);
    setBusy(false);
  };
  const close = async () => {
    setBusy(true);
    take(await callApi('/connect/sends/cancel', { id }));
    setBusy(false);
  };
  const save = async (c: Card, body: string, subject?: string) =>
    take(
      await callApi('/connect/sends/edit', {
        id,
        draftId: c.draftId,
        body,
        ...(subject !== undefined ? { subject } : {}),
      }),
    );

  const n = box.cards.length;
  const sent =
    box.state === 'sending' ? n - box.results.filter(refused).length : box.results.filter(went).length;
  const past = box.results.filter((r) => r.past).length;
  const goes = box.sendAt
    ? new Date(box.sendAt).toLocaleString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : undefined;
  const messages = `${n} ${n === 1 ? 'message' : 'messages'}`;
  const count = `${sent === n ? messages : `${sent} of ${n}`} ${goes ? 'scheduled' : 'sent'}`;
  const title = {
    open: goes ? `Schedule ${messages}` : `Send ${messages}`,
    sending: count,
    done: count,
    cancelled: 'Closed. Nothing was sent.',
    expired: 'This has closed. Nothing was sent.',
  }[box.state];
  const note = {
    open: goes ? `Goes ${goes}` : undefined,
    sending: undefined,
    done: undefined,
    cancelled: undefined,
    expired: 'Your drafts are saved. Ask your assistant to open them again.',
  }[box.state];
  return (
    <ConnectFrame>
      <div aria-live="polite">
        <ConnectTitle note={note}>{title}</ConnectTitle>
      </div>
      <ul className="mt-4 divide-y divide-line-2">
        {box.cards.map((c) => (
          <Message key={c.draftId} box={box} card={c} onSave={save} />
        ))}
      </ul>
      {(failure || box.state === 'open' || past > 0) && (
        <div className="sticky bottom-0 border-t border-line-2 bg-page py-4">
          {failure && (
            <p className="mb-3 text-[14px] text-bad" role="alert">
              {failure.message}{' '}
              {failure.code === 'membership_required' && (
                <button
                  type="button"
                  onClick={() => becomeMember(hereInOrbit())}
                  className="font-medium text-ink underline underline-offset-4"
                >
                  Become a member
                </button>
              )}
            </p>
          )}
          {box.state === 'open' && (
            <div className="flex gap-2">
              <Button
                size="lg"
                variant="dark"
                loading={busy}
                onClick={() => void press(false)}
                data-testid="connect-send"
              >
                {goes ? 'Schedule' : n === 1 ? 'Send' : `Send ${n}`}
              </Button>
              <Button size="lg" variant="ghost" disabled={busy} onClick={() => void close()}>
                Don’t send
              </Button>
            </div>
          )}
          {box.state === 'done' && past > 0 && (
            <Button size="lg" variant="dark" loading={busy} onClick={() => void press(true)}>
              Send {past} more anyway
            </Button>
          )}
        </div>
      )}
    </ConnectFrame>
  );
}
