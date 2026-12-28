/**
 * The medal itself: a small thing made of one colour of string. Not earned: the same thing in pale grey, so it is
 * plain what is still to come. One component for the Profile page and the morning brief.
 */
import { MEDAL_BY_ID, type MedalProgress, type MedalTier } from '@orbit/core/profile';
import { cx } from '../../ui';
import { medalArt } from './art';

const TIER_LABEL: Record<MedalTier, string> = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold' };

export function MedalBadge({
  medal,
  size,
  className,
}: {
  medal: MedalProgress;
  size?: number;
  className?: string;
}) {
  return (
    <img
      src={medalArt(medal.id)}
      alt=""
      width={size}
      height={size}
      draggable={false}
      className={cx('shrink-0 aspect-square', !medal.earned && 'grayscale opacity-30', className)}
      data-earned={medal.earned ? 'true' : 'false'}
      data-tier={medal.earned ? (medal.tier ?? 'bronze') : undefined}
    />
  );
}

/** "Heard back", "Heard back · Silver" for a ladder. */
export function medalTitle(m: MedalProgress): string {
  const def = MEDAL_BY_ID.get(m.id);
  if (!def) return m.id;
  if (def.hidden && !m.earned) return 'Hidden';
  return def.tiers && m.earned ? `${def.name} · ${TIER_LABEL[m.tier ?? 'bronze']}` : def.name;
}
