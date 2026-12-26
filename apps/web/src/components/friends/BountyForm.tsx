/**
 * The words of a bounty (plan 52): who you want to meet, why, the company, what it is worth to you and how urgent it
 * is, laid out as the bounty it becomes. The same rows ask for one and change one. Once someone offered on the wording
 * the ask and the company stand as they are.
 */
import { ASK_MAX, BOUNTY_BIO_MAX, BOUNTY_MAX, BOUNTY_MIN, type Bounty, type User } from '@orbit/core';
import { useEffect, useId, useRef, useState } from 'react';
import { Act, Grow } from '../../chat/ui/cards/outreach/parts';
import { companiesWritten, companyNamed } from '../../data/companies';
import type { BountyWords } from '../../engine/community';
import { Avatar, Button, cx } from '../../ui';
import { CompanyLogo } from '../CompanyLogo';
import { CompanyField } from './CompanyField';
import { UrgencyPicker, urgencyOf } from './Urgency';

const TAP = 'pointer-coarse:min-h-11';

/** What a row of the form is for, in one column. */
const ROW_LABEL = 'w-[68px] shrink-0 text-[13px] text-ink-3';

export function BountyForm({
  user,
  initial,
  start,
  problem: given,
  onSubmit,
  onClose,
}: {
  user: User;
  /** the bounty being changed; without one, a new one is asked for */
  initial?: Pick<Bounty, 'ask' | 'company' | 'bio' | 'reward' | 'urgency' | 'claims' | 'offerCount'>;
  /** words refused a moment ago, to be put right */
  start?: BountyWords;
  problem?: string;
  onClose: () => void;
  /** Answers why it was refused, or nothing. */
  onSubmit: (v: BountyWords) => Promise<string | undefined>;
}) {
  const from = start ?? initial;
  const locked = !!initial && ((initial.claims?.length ?? 0) > 0 || initial.offerCount > 0);
  const [ask, setAsk] = useState(from?.ask ?? '');
  const [company, setCompany] = useState(from?.company ?? '');
  const [bio, setBio] = useState(from?.bio ?? '');
  const [urgency, setUrgency] = useState(urgencyOf(from ?? {}));
  /** the company chosen from a list, so its logo stands in the field (never one for half a name) */
  const [picked, setPicked] = useState<string | undefined>(from?.company);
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
  // opened to be written in: the ask, or the bio once the ask is locked
  const first = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = first.current;
    el?.focus({ preventScroll: true });
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const worth = useId();
  const [reward, setReward] = useState(from?.reward ?? 20);
  const filled = ((reward - BOUNTY_MIN) / (BOUNTY_MAX - BOUNTY_MIN)) * 100;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(given);
  const go = async () => {
    setBusy(true);
    const p = await onSubmit({
      ask: ask.trim(),
      company: company.trim() || undefined,
      bio: bio.trim() || undefined,
      reward,
      urgency,
    });
    setBusy(false);
    setProblem(p);
  };
  const known = !!picked && picked === company;
  const logo = known ? company : locked ? companyNamed(ask) : undefined;
  const ready = !busy && !!ask.trim();
  return (
    <div
      className={cx('@container rounded-[14px] border border-line bg-canvas', !initial && 'fade-up mb-3')}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && ready) {
          e.preventDefault();
          void go();
        } else if (e.key === 'Escape' && !e.defaultPrevented) {
          // closes the form, not the panel it is in
          e.stopPropagation();
          onClose();
        }
      }}
      data-testid={initial ? 'bounty-edit-form' : 'bounty-composer'}
    >
      {/* laid out as the bounty it becomes: who it is about, the ask, and the bio under it */}
      <div className="flex items-start gap-3.5 p-5">
        {logo ? (
          <CompanyLogo name={logo} size={40} className={cx('shrink-0', !initial && 'pop-in')} />
        ) : (
          <Avatar name={user.fullName || 'You'} src={user.avatarUrl} id={user.id} size={40} />
        )}
        <div className="min-w-0 flex-1">
          {locked ? (
            <>
              <p className="text-[15px] font-semibold leading-snug [overflow-wrap:anywhere]">{ask}</p>
              <p className="mt-0.5 text-[12.5px] text-ink-3" data-testid="bounty-locked">
                Locked once someone offers
              </p>
            </>
          ) : (
            <Grow
              inputRef={first}
              value={ask}
              onChange={(e) => setAsk(e.target.value)}
              placeholder="Who do you want to meet?"
              aria-label="The intro you want"
              maxLength={ASK_MAX}
              className="text-[15px] font-semibold leading-snug placeholder:font-medium pointer-coarse:text-[16px]"
              data-testid="bounty-ask"
            />
          )}
          <Grow
            inputRef={locked ? first : undefined}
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
      {!locked && (
        <div className="mx-5 flex items-center gap-x-4 border-t border-line-2">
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
      )}
      <div className="mx-5 flex h-12 items-center gap-4 border-t border-line-2">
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
          className="w-14 shrink-0 text-right text-[15px] font-semibold tabular"
          data-testid="bounty-worth"
        >
          ${reward}
        </span>
      </div>
      <div className="mx-5 flex h-12 items-center gap-4 border-t border-line-2">
        <span className={ROW_LABEL} aria-hidden>
          Urgency
        </span>
        <UrgencyPicker value={urgency} onChange={setUrgency} />
      </div>
      <div className="mx-5 flex min-h-[60px] flex-wrap items-center gap-x-4 gap-y-2 border-t border-line-2 py-3">
        <span
          className="min-w-0 flex-1 basis-[120px] text-[13px] text-warn"
          role="status"
          data-testid="bounty-problem"
        >
          {problem}
        </span>
        <Act quiet onClick={onClose} testId={initial ? 'bounty-edit-cancel' : 'bounty-new-cancel'}>
          Cancel
        </Act>
        <Button
          size="sm"
          variant="primary"
          className={TAP}
          disabled={!ready}
          onClick={() => void go()}
          data-testid={initial ? 'bounty-save' : 'bounty-post'}
        >
          {initial ? 'Save' : 'Post bounty'}
        </Button>
      </div>
    </div>
  );
}
