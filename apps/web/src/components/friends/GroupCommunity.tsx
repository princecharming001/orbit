/**
 * The community inside a school group, in the group's drawer: Forums (a track for each kind of recruiting, a thread for
 * each company, replies that members mark helpful) and Bounties (ask for an intro and stake ELO on it; whoever gets it
 * for you is paid the stake). ELO is reputation, never money: it feeds the Connector medal and XP on the Profile.
 * Asking and helping go through the normal friend flow; the friend always forwards.
 */
import {
  BOUNTY_MAX,
  BOUNTY_MIN,
  type Bounty,
  type CommunityMember,
  ELO_FLOOR,
  eloNext,
  type GroupStanding,
  type SchoolGroup,
  type User,
} from '@orbit/core';
import { Check, Plus } from 'lucide-react';
import { type InputHTMLAttributes, useCallback, useEffect, useState } from 'react';
import { companiesWritten, companyNamed, suggestCompanies } from '../../data/companies';
import { type BountyMove, moveBounty, readBounties } from '../../engine/community';
import { Avatar, Button, cx, Input, relDate, Skeleton, Textarea, useToast } from '../../ui';
import { Suggest } from '../../ui/Suggest';
import { keepLinkedInPick, linkedInCompanySuggestions } from '../CompanyChooser';
import { CompanyLogo } from '../CompanyLogo';

const TAP = 'pointer-coarse:min-h-11';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Trusted · 1,062": the level a student has reached, and the points behind it. */
export function LevelPill({ level, elo, testId }: { level: string; elo?: number; testId?: string }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-canvas-2 px-2 py-px text-[11.5px] font-medium leading-snug text-ink-2"
      data-testid={testId}
      title={elo === undefined ? level : `${level}, ${elo} ELO`}
    >
      {level}
      {elo !== undefined && <span className="tabular text-ink-3">{elo}</span>}
    </span>
  );
}

/** The student's own standing: level, points, and what the next level asks. */
export function StandingStrip({ standing }: { standing: GroupStanding | undefined }) {
  if (!standing) return null;
  const next = eloNext(standing.elo);
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] border border-line-2 bg-canvas-2/50 px-3.5 py-2.5"
      data-testid="group-standing"
    >
      <span className="text-[22px] font-semibold leading-none tabular" data-testid="group-elo">
        {standing.elo}
      </span>
      <span className="text-[12px] text-ink-3">ELO</span>
      <LevelPill level={standing.level} testId="group-level" />
      <span className="min-w-0 text-[12.5px] text-ink-3" data-testid="group-standing-line">
        {next ? `${next.away} to ${next.name}` : 'Top level'}
        {standing.helped > 0 && ` · helped with ${plural(standing.helped, 'intro')}`}
      </span>
    </div>
  );
}

function Who({ m, when }: { m: CommunityMember; when?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Avatar name={m.name} src={m.avatarUrl ?? undefined} size={26} lazy />
      <span className="min-w-0 truncate text-[13.5px] font-medium">{m.name}</span>
      <LevelPill level={m.level} />
      {when && <span className="shrink-0 text-[12px] text-ink-3">{when}</span>}
    </div>
  );
}

export const Problem = ({ text }: { text: string }) => (
  <p
    className="rounded-[8px] bg-warn-soft px-3 py-2 text-[12.5px] leading-snug"
    role="alert"
    data-testid="community-problem"
  >
    {text}
  </p>
);

// ---- bounties --------------------------------------------------------------------------------------------------------

export function BountiesTab({
  user,
  group,
  standing,
  onStanding,
}: {
  user: User;
  group: SchoolGroup;
  standing: GroupStanding | undefined;
  onStanding: (s: GroupStanding) => void;
}) {
  const toast = useToast();
  const [list, setList] = useState<Bounty[]>();
  const [failed, setFailed] = useState<string>();
  const [composing, setComposing] = useState(false);
  const [offering, setOffering] = useState<string>();
  useEffect(() => {
    void readBounties(user, group.slug).then((r) => {
      if (r.ok) {
        setList(r.value.bounties);
        onStanding(r.value.standing);
      } else setFailed(r.message);
    });
  }, [group.slug]);
  const act = async (b: Bounty, m: BountyMove, said?: string) => {
    const r = await moveBounty(user, group.slug, m);
    if (!r.ok) return void toast.push({ text: r.message, tone: 'bad' });
    setList((all) => all?.map((x) => (x.id === b.id ? r.value.bounty : x)));
    onStanding(r.value.standing);
    setOffering(undefined);
    if (said) toast.push({ text: said, tone: 'good' });
  };
  if (failed) return <Problem text={`The bounties could not be read just now. ${failed}`} />;
  const room = Math.max(0, Math.min(BOUNTY_MAX, (standing?.elo ?? 1000) - ELO_FLOOR));
  return (
    <div data-testid="bounties">
      <div className="mb-4 flex items-center gap-3" data-testid="bounty-head">
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold leading-tight">Intro bounties</h3>
          <p className="mt-0.5 text-balance text-[13px] leading-snug text-ink-2">
            Stake ELO for whoever lands the intro.
          </p>
        </div>
        <Button
          size="sm"
          variant={composing ? 'subtle' : 'secondary'}
          className={cx('shrink-0', TAP)}
          onClick={() => setComposing((c) => !c)}
          data-testid="bounty-new"
        >
          <Plus size={14} aria-hidden /> Ask for an intro
        </Button>
      </div>
      {composing && (
        <NewBounty
          user={user}
          room={room}
          onSubmit={async (v) => {
            const r = await moveBounty(user, group.slug, { move: 'new', ...v });
            if (!r.ok) return r.message;
            setList((all) => [r.value.bounty, ...(all ?? [])]);
            onStanding(r.value.standing);
            setComposing(false);
            return undefined;
          }}
        />
      )}
      {!list ? (
        <Skeleton className="h-28 rounded-[10px]" />
      ) : list.length ? (
        <ul className="space-y-2.5">
          {list.map((b) => (
            <BountyRow
              key={b.id}
              b={b}
              offering={offering === b.id}
              onOffering={() => setOffering((o) => (o === b.id ? undefined : b.id))}
              act={act}
            />
          ))}
        </ul>
      ) : (
        !composing && (
          <div
            className="rounded-[12px] border border-dashed border-line px-4 py-6 text-center"
            data-testid="bounty-empty"
          >
            <div className="text-[14px] font-medium">No open bounties</div>
            <p className="mx-auto mt-1 max-w-[34ch] text-[13px] text-ink-2">
              Need an intro at a company? Ask here and stake some ELO on it.
            </p>
          </div>
        )
      )}
    </div>
  );
}

const STAKES = [10, 20, 30, 50, 100];
/** The company field with room for the picked company's logo. */
const InputWithLogo = (p: InputHTMLAttributes<HTMLInputElement>) => <Input {...p} className="pl-10" />;

function NewBounty({
  user,
  room,
  onSubmit,
}: {
  user: User;
  room: number;
  onSubmit: (v: { ask: string; company?: string; reward: number }) => Promise<string | undefined>;
}) {
  const [ask, setAsk] = useState('');
  const [company, setCompany] = useState('');
  /** the company chosen from a list, so its logo stands in the field (never one for half a name) */
  const [picked, setPicked] = useState<string>();
  /** companies the ask so far points at */
  const [offers, setOffers] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      void companiesWritten(ask)
        .catch(() => [])
        .then((o) => live && setOffers(o));
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [ask]);
  const more = useCallback(
    (q: string, current: () => boolean) => linkedInCompanySuggestions(user, q, current),
    [user.id],
  );
  const known = picked === company ? picked : undefined;
  const [reward, setReward] = useState(20);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const stake = Math.min(reward, Math.max(BOUNTY_MIN, room));
  const go = async () => {
    setBusy(true);
    const p = await onSubmit({ ask: ask.trim(), company: company.trim() || undefined, reward: stake });
    setBusy(false);
    setProblem(p);
  };
  return (
    <div className="mb-3 space-y-2.5 rounded-[10px] border border-line-2 p-3" data-testid="bounty-composer">
      <Textarea
        value={ask}
        onChange={(e) => setAsk(e.target.value)}
        placeholder="Who do you want to meet? Like: someone on the Stripe payments team"
        aria-label="The intro you want"
        rows={2}
        maxLength={200}
        data-testid="bounty-ask"
      />
      <div>
        <div className="relative">
          {known && (
            <span className="pointer-events-none absolute left-2.5 top-1/2 z-10 -translate-y-1/2">
              <CompanyLogo name={known} size={20} decorative />
            </span>
          )}
          <Suggest
            value={company}
            onChange={(v) => {
              setCompany(v);
              setPicked(undefined);
            }}
            suggest={suggestCompanies}
            more={more}
            onPick={(o) => {
              setPicked(o.value);
              void keepLinkedInPick(user, o);
            }}
            highlightFirst={false}
            input={known ? InputWithLogo : Input}
            placeholder="Company (optional)"
            aria-label="Company"
            maxLength={80}
            data-testid="bounty-company"
          />
        </div>
        {!company.trim() && offers.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5" data-testid="bounty-company-offers">
            {offers.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => {
                  setCompany(name);
                  setPicked(name);
                }}
                aria-label={`Company: ${name}`}
                className={cx(
                  'pop-in inline-flex h-8 max-w-full items-center gap-2 rounded-full border border-line bg-canvas pl-1.5 pr-3 text-[13px] font-medium transition-colors hover:border-ink-3 hover:bg-canvas-2',
                  TAP,
                )}
                data-testid="bounty-company-offer"
              >
                <CompanyLogo name={name} size={20} decorative />
                <span className="min-w-0 truncate">{name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div>
        <div className="mb-1.5 text-[12.5px] text-ink-3">
          Stake ({room >= BOUNTY_MIN ? `up to ${room} now` : 'earn more ELO first'}) · points, never money
        </div>
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Stake">
          {STAKES.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={stake === n}
              disabled={n > room}
              onClick={() => setReward(n)}
              className={cx(
                'h-8 rounded-full border px-3 text-[13px] tabular transition-colors disabled:opacity-40',
                TAP,
                stake === n ? 'border-ink bg-ink text-canvas' : 'border-line text-ink-2 hover:border-ink-3',
              )}
              data-testid="bounty-stake"
              data-stake={n}
            >
              {n}
            </button>
          ))}
        </div>
      </div>
      {problem && <Problem text={problem} />}
      <div className="flex justify-end">
        <Button
          size="sm"
          variant="primary"
          className={TAP}
          disabled={busy || !ask.trim() || room < BOUNTY_MIN}
          onClick={() => void go()}
          data-testid="bounty-post"
        >
          Stake {stake} and ask
        </Button>
      </div>
    </div>
  );
}

function BountyRow({
  b,
  offering,
  onOffering,
  act,
}: {
  b: Bounty;
  offering: boolean;
  onOffering: () => void;
  act: (b: Bounty, m: BountyMove, said?: string) => Promise<void>;
}) {
  const [note, setNote] = useState('');
  const open = b.status === 'open';
  const done = b.status === 'done';
  const helper = b.helper?.name.split(' ')[0];
  const status = done
    ? helper
      ? `${helper} got the intro`
      : 'Done'
    : b.status === 'claimed'
      ? helper
        ? `${helper} is helping`
        : 'Claimed'
      : !b.mine && b.offered
        ? undefined
        : b.offerCount
          ? plural(b.offerCount, 'offer')
          : 'No offers yet';
  // the company picked, else the one the ask names: "PM @ Stripe" needs no second field
  const company = b.company || companyNamed(b.ask);
  const who = b.mine ? 'You' : b.author.name;
  return (
    <li
      className="rounded-[14px] border border-line-2 bg-canvas p-4"
      data-testid="bounty"
      data-status={b.status}
    >
      <div className="flex items-start gap-3">
        {company ? (
          <CompanyLogo name={company} size={40} className="shrink-0" />
        ) : (
          <Avatar name={b.author.name} src={b.author.avatarUrl ?? undefined} size={40} lazy />
        )}
        <div className="min-w-0 flex-1">
          <p
            className="text-[15px] font-semibold leading-snug [overflow-wrap:anywhere]"
            data-testid="bounty-text"
          >
            {b.ask}
          </p>
          <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[12.5px] text-ink-3">
            {company && <Avatar name={b.author.name} src={b.author.avatarUrl ?? undefined} size={16} lazy />}
            <span
              className="min-w-0 truncate"
              title={b.mine ? undefined : `${b.author.name}, ${b.author.level}`}
            >
              {[who, b.company && !b.ask.toLowerCase().includes(b.company.toLowerCase()) && b.company]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <span className="shrink-0">· {relDate(b.createdAt)}</span>
          </div>
        </div>
        <div className={cx('shrink-0 text-right leading-none', done && 'text-ink-3')} title="ELO staked">
          <span className="block text-[17px] font-semibold tabular" data-testid="bounty-reward">
            +{b.reward}
          </span>
          <span className="mt-1 block text-[11px] text-ink-3">ELO</span>
        </div>
      </div>
      {b.mine && open && b.offers.length > 0 && (
        <ul className="mt-3 space-y-2.5 border-t border-line-2 pt-3" data-testid="bounty-offers">
          {b.offers.map((o) => (
            <li key={o.member.userId} className="flex items-center gap-2.5">
              <div className="min-w-0 flex-1">
                <Who m={o.member} />
                {o.note && <div className="mt-0.5 truncate pl-8 text-[12.5px] text-ink-2">{o.note}</div>}
              </div>
              <Button
                size="sm"
                variant="secondary"
                className={cx('shrink-0', TAP)}
                onClick={() =>
                  void act(
                    b,
                    { move: 'pick', id: b.id, helperUserId: o.member.userId },
                    `${o.member.name.split(' ')[0]} is helping.`,
                  )
                }
                data-testid="bounty-pick"
              >
                Choose
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex min-h-8 items-center gap-2">
        {status && (
          <span
            className={cx(
              'inline-flex min-w-0 flex-1 items-center gap-1.5 truncate text-[13px]',
              open ? 'text-ink-3' : 'font-medium text-ink-2',
            )}
            data-testid="bounty-status"
          >
            {done && <Check size={14} className="shrink-0 text-accent" aria-hidden />}
            {status}
          </span>
        )}
        {b.mine && (open || b.status === 'claimed') && (
          <Button
            size="sm"
            variant="ghost"
            className={TAP}
            onClick={() => void act(b, { move: 'cancel', id: b.id }, 'Cancelled. Your stake is back.')}
            data-testid="bounty-cancel"
          >
            Cancel
          </Button>
        )}
        {b.mine && b.status === 'claimed' && (
          <Button
            size="sm"
            variant="primary"
            className={TAP}
            onClick={() => void act(b, { move: 'done', id: b.id }, `Paid ${b.reward} ELO. Thank them.`)}
            data-testid="bounty-done"
          >
            Got the intro
          </Button>
        )}
        {!b.mine && open && !b.offered && (
          <Button
            size="sm"
            variant="secondary"
            className={TAP}
            onClick={onOffering}
            data-testid="bounty-help"
          >
            I can help
          </Button>
        )}
        {!b.mine && b.offered && open && (
          <span className="flex-1 text-[13px] text-ink-3" data-testid="bounty-offered">
            You offered to help
          </span>
        )}
      </div>
      {offering && (
        <div className="mt-3 space-y-2 border-t border-line-2 pt-3" data-testid="bounty-offer-box">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="How you can help, like: my roommate leads a team there"
            aria-label="How you can help"
            maxLength={200}
            data-testid="bounty-offer-note"
          />
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12px] text-ink-3">
              If they choose you, forward the intro the normal way. The stake is yours when you do.
            </span>
            <Button
              size="sm"
              variant="primary"
              className={cx('shrink-0', TAP)}
              onClick={() => void act(b, { move: 'offer', id: b.id, note: note.trim() }, 'Offer sent.')}
              data-testid="bounty-offer-send"
            >
              Offer
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
