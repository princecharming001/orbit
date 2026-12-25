/**
 * The community inside a school group, in the group's drawer: Forums (a track for each kind of recruiting, a thread for
 * each company, replies that members mark helpful) and Bounties (ask for an intro and say what it is worth to
 * you, $1 to $50 of play money: nothing is held or paid). ELO is kept for the Profile and never shown here.
 * Asking and helping go through the normal friend flow; the friend always forwards.
 */
import {
  BOUNTY_BIO_MAX,
  BOUNTY_MAX,
  BOUNTY_MIN,
  type Bounty,
  type CommunityMember,
  type SchoolGroup,
  type User,
} from '@orbit/core';
import { Check, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Act, Grow } from '../../chat/ui/cards/outreach/parts';
import { companiesWritten, companyNamed } from '../../data/companies';
import { type BountyMove, moveBounty, readBounties } from '../../engine/community';
import { Avatar, Button, cx, relDate, Skeleton, useToast } from '../../ui';
import { CompanyLogo } from '../CompanyLogo';
import { useFitHeight } from '../useFitHeight';
import { CompanyField } from './CompanyField';

const TAP = 'pointer-coarse:min-h-11';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Trusted": the level a member has reached. */
export function LevelPill({ level }: { level: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-canvas-2 px-2 py-px text-[11.5px] font-medium leading-snug text-ink-2">
      {level}
    </span>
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

/** What to write under a bounty, said the same way when it is posted and after. */
const BIO_HINT = 'Your bio: who you are and why you want this intro';

export function BountiesTab({ user, group }: { user: User; group: SchoolGroup }) {
  const toast = useToast();
  const [list, setList] = useState<Bounty[]>();
  const [failed, setFailed] = useState<string>();
  const [composing, setComposing] = useState(false);
  const [offering, setOffering] = useState<string>();
  useEffect(() => {
    void readBounties(user, group.slug).then((r) => {
      if (r.ok) {
        setList(r.value.bounties);
      } else setFailed(r.message);
    });
  }, [group.slug]);
  const act = async (b: Bounty, m: BountyMove, said?: string) => {
    const r = await moveBounty(user, group.slug, m);
    if (!r.ok) {
      toast.push({ text: r.message, tone: 'bad' });
      return false;
    }
    setList((all) => all?.map((x) => (x.id === b.id ? r.value.bounty : x)));
    setOffering(undefined);
    if (said) toast.push({ text: said, tone: 'good' });
    return true;
  };
  if (failed) return <Problem text={`The bounties could not be read just now. ${failed}`} />;
  return (
    <div data-testid="bounties">
      <div className="mb-4 flex items-center gap-3" data-testid="bounty-head">
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold leading-tight">Intro bounties</h3>
          <p className="mt-0.5 text-balance text-[13px] leading-snug text-ink-2">
            Put a price on how much an intro matters. Play money only.
          </p>
        </div>
        {!composing && (
          <Button
            size="sm"
            variant="secondary"
            className={cx('shrink-0', TAP)}
            onClick={() => setComposing(true)}
            data-testid="bounty-new"
          >
            <Plus size={14} aria-hidden /> Ask for an intro
          </Button>
        )}
      </div>
      {composing && (
        <NewBounty
          user={user}
          onClose={() => setComposing(false)}
          onSubmit={async (v) => {
            const r = await moveBounty(user, group.slug, { move: 'new', ...v });
            if (!r.ok) return r.message;
            setList((all) => [r.value.bounty, ...(all ?? [])]);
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
              Need an intro at a company? Ask here and say what it’s worth to you.
            </p>
          </div>
        )
      )}
    </div>
  );
}

/** What a row of the form is for, in one column. */
const ROW_LABEL = 'w-[68px] shrink-0 text-[13px] text-ink-3';

function NewBounty({
  user,
  onSubmit,
  onClose,
}: {
  user: User;
  onClose: () => void;
  onSubmit: (v: {
    ask: string;
    company?: string;
    bio?: string;
    reward: number;
  }) => Promise<string | undefined>;
}) {
  const [ask, setAsk] = useState('');
  const [company, setCompany] = useState('');
  const [bio, setBio] = useState('');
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
  // opened to be written in
  const first = useRef<HTMLTextAreaElement>(null);
  useEffect(() => first.current?.focus({ preventScroll: true }), []);
  const worth = useId();
  const [reward, setReward] = useState(20);
  const filled = ((reward - BOUNTY_MIN) / (BOUNTY_MAX - BOUNTY_MIN)) * 100;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const go = async () => {
    setBusy(true);
    const p = await onSubmit({
      ask: ask.trim(),
      company: company.trim() || undefined,
      bio: bio.trim() || undefined,
      reward,
    });
    setBusy(false);
    setProblem(p);
  };
  const known = !!picked && picked === company;
  const ready = !busy && !!ask.trim();
  return (
    <div
      className="fade-up mb-3 rounded-[14px] border border-line bg-canvas"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && ready) {
          e.preventDefault();
          void go();
        }
      }}
      data-testid="bounty-composer"
    >
      {/* laid out as the bounty it becomes: who it is about, the ask, and the bio under it */}
      <div className="flex items-start gap-3 p-4">
        {known ? (
          <CompanyLogo name={company} size={40} className="pop-in shrink-0" />
        ) : (
          <Avatar name={user.fullName || 'You'} src={user.avatarUrl} id={user.id} size={40} />
        )}
        <div className="min-w-0 flex-1">
          <Grow
            inputRef={first}
            value={ask}
            onChange={(e) => setAsk(e.target.value)}
            placeholder="Who do you want to meet?"
            aria-label="The intro you want"
            maxLength={200}
            className="text-[15px] font-semibold leading-snug placeholder:font-medium pointer-coarse:text-[16px]"
            data-testid="bounty-ask"
          />
          <Grow
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            placeholder="Who you are and why you want this intro"
            aria-label="Your bio, optional"
            maxLength={BOUNTY_BIO_MAX}
            className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2 pointer-coarse:text-[16px]"
            data-testid="bounty-bio-new"
          />
        </div>
      </div>
      <div className="mx-4 flex items-center gap-x-4 border-t border-line-2">
        <span className={ROW_LABEL} aria-hidden>
          Company
        </span>
        <CompanyField
          user={user}
          value={company}
          picked={picked}
          onChange={(v, p) => {
            setCompany(v);
            setPicked(p);
          }}
          bare
          className="min-w-0 flex-1"
          testId="bounty-company"
        />
        {!company.trim() && offers.length > 0 && (
          <span className="flex min-w-0 shrink-0 items-center gap-4" data-testid="bounty-company-offers">
            {offers.slice(0, 2).map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => {
                  setCompany(name);
                  setPicked(name);
                }}
                aria-label={`Company: ${name}`}
                className={cx(
                  'pop-in inline-flex max-w-[120px] items-center gap-1.5 rounded-[4px] text-[13px] font-medium text-accent outline-none hover:text-accent-2 focus-visible:ring-2 focus-visible:ring-ink/25 focus-visible:ring-offset-2',
                  TAP,
                )}
                data-testid="bounty-company-offer"
              >
                <CompanyLogo name={name} size={18} decorative />
                <span className="min-w-0 truncate">{name}</span>
              </button>
            ))}
          </span>
        )}
      </div>
      <div className="mx-4 flex h-12 items-center gap-4 border-t border-line-2">
        <label htmlFor={worth} className={ROW_LABEL}>
          Worth
        </label>
        <input
          id={worth}
          type="range"
          min={BOUNTY_MIN}
          max={BOUNTY_MAX}
          value={reward}
          onChange={(e) => setReward(Number(e.target.value))}
          aria-valuetext={`$${reward}`}
          className={cx(
            'block h-[3px] min-w-0 flex-1 cursor-pointer appearance-none rounded-full outline-none',
            '[&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:cursor-grab [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-accent [&::-webkit-slider-thumb]:shadow-[0_0_0_3px_var(--color-canvas)] [&:active::-webkit-slider-thumb]:cursor-grabbing',
            '[&:focus-visible::-webkit-slider-thumb]:ring-[4px] [&:focus-visible::-webkit-slider-thumb]:ring-accent/20',
            '[&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-accent',
            'pointer-coarse:[&::-webkit-slider-thumb]:h-6 pointer-coarse:[&::-webkit-slider-thumb]:w-6',
          )}
          // the filled part of the track, up to the handle
          style={{
            background: `linear-gradient(to right, var(--color-accent) ${filled}%, var(--color-line) ${filled}%)`,
          }}
          data-testid="bounty-slider"
        />
        <span
          className="w-9 shrink-0 text-right text-[15px] font-semibold tabular"
          data-testid="bounty-worth"
        >
          ${reward}
        </span>
      </div>
      <div className="flex min-h-[60px] flex-wrap items-center gap-x-4 gap-y-2 border-t border-line-2 px-4 py-3">
        <span
          className="min-w-0 flex-1 basis-[120px] text-[13px] text-warn"
          role="status"
          data-testid="bounty-problem"
        >
          {problem}
        </span>
        <Act quiet onClick={onClose} testId="bounty-new-cancel">
          Cancel
        </Act>
        <Button
          size="sm"
          variant="primary"
          className={TAP}
          disabled={!ready}
          onClick={() => void go()}
          data-testid="bounty-post"
        >
          Post bounty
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
  /** true when it went through */
  act: (b: Bounty, m: BountyMove, said?: string) => Promise<boolean>;
}) {
  const [note, setNote] = useState('');
  /** the bio being written; undefined while it is only read */
  const [bio, setBio] = useState<string>();
  const bioId = useId();
  useFitHeight(bioId, [bio]);
  const [saving, setSaving] = useState(false);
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
  const saveBio = async () => {
    const words = (bio ?? '').trim();
    if (words === (b.bio ?? '')) return setBio(undefined);
    setSaving(true);
    // one that could not be saved stays open with the words in it
    if (await act(b, { move: 'bio', id: b.id, bio: words })) setBio(undefined);
    setSaving(false);
  };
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
        <div
          className={cx('shrink-0 text-right leading-none', done && 'text-ink-3')}
          title={`Worth $${b.reward} to them. Play money, nobody pays`}
        >
          <span className="block text-[17px] font-semibold tabular" data-testid="bounty-reward">
            ${b.reward}
          </span>
        </div>
      </div>
      {bio !== undefined ? (
        <textarea
          id={bioId}
          // biome-ignore lint/a11y/noAutofocus: opened by the student to write in it
          autoFocus
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              // closes the bio, not the panel it is in
              e.stopPropagation();
              setBio(undefined);
            } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void saveBio();
          }}
          placeholder={BIO_HINT}
          aria-label="Your bio"
          rows={1}
          maxLength={BOUNTY_BIO_MAX}
          className="mt-3 block w-full resize-none overflow-hidden bg-transparent text-[13.5px] leading-relaxed text-ink outline-none placeholder:text-ink-3 pointer-coarse:text-[16px]"
          data-testid="bounty-bio-edit"
        />
      ) : (
        b.bio && (
          <p
            className="mt-3 whitespace-pre-line text-[13.5px] leading-relaxed text-ink-2 [overflow-wrap:anywhere]"
            data-testid="bounty-bio"
          >
            {b.bio}
          </p>
        )
      )}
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
      {bio !== undefined ? (
        <div className="mt-3 flex min-h-8 items-center gap-2" data-testid="bounty-bio-foot">
          <span className="flex-1 text-[12.5px] tabular text-ink-3">
            {/* said only when the end is near */}
            {bio.length >= BOUNTY_BIO_MAX - 60 && `${BOUNTY_BIO_MAX - bio.length} left`}
          </span>
          <Button size="sm" variant="ghost" className={TAP} onClick={() => setBio(undefined)}>
            Discard
          </Button>
          <Button
            size="sm"
            variant="primary"
            className={TAP}
            loading={saving}
            disabled={bio.trim() === (b.bio ?? '')}
            onClick={() => void saveBio()}
            data-testid="bounty-bio-save"
          >
            Save
          </Button>
        </div>
      ) : (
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
              onClick={() => void act(b, { move: 'cancel', id: b.id }, 'Cancelled.')}
              data-testid="bounty-cancel"
            >
              Cancel
            </Button>
          )}
          {/* last, so a second press on Save lands here and never on Cancel */}
          {b.mine && open && (
            <Button
              size="sm"
              variant="ghost"
              // the words end where the card's other words do
              className={cx('-mr-3', TAP)}
              onClick={() => setBio(b.bio ?? '')}
              data-testid="bounty-bio-open"
            >
              {b.bio ? 'Edit bio' : 'Add a bio'}
            </Button>
          )}
          {b.mine && b.status === 'claimed' && (
            <Button
              size="sm"
              variant="primary"
              className={TAP}
              onClick={() => void act(b, { move: 'done', id: b.id }, 'Nice. Remember to thank them.')}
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
      )}
      {offering && (
        <div className="mt-3 border-t border-line-2 pt-3.5" data-testid="bounty-offer-box">
          <Grow
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="How you can help, like: my roommate leads a team there"
            aria-label="How you can help"
            maxLength={200}
            className="text-[13.5px] leading-relaxed pointer-coarse:text-[16px]"
            data-testid="bounty-offer-note"
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-[12.5px] text-ink-3">
              If they choose you, forward the intro the normal way.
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
