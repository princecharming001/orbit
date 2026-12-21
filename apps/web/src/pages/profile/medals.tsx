/**
 * The medal itself: a circle with an icon. Earned: filled, with a ring in its tier's muted metal. Locked: a grey
 * outline. Hidden and not earned: a "?". One component for the trophy case, the grid, Next up and the toast.
 */
import { MEDAL_BY_ID, type MedalProgress, type MedalTier } from '@orbit/core/profile';
import {
  Activity,
  Award,
  Building2,
  CalendarCheck,
  CalendarDays,
  CircleDot,
  Coffee,
  Crosshair,
  FileText,
  Flame,
  GraduationCap,
  Handshake,
  Heart,
  Hourglass,
  Inbox,
  KeyRound,
  type LucideIcon,
  Mic,
  Orbit,
  RefreshCcw,
  Repeat,
  Reply,
  Rocket,
  Send,
  Sparkles,
  Target,
  Ticket,
  Timer,
  Waypoints,
  Zap,
} from 'lucide-react';
import { cx } from '../../ui';

export const MEDAL_ICON: Record<string, LucideIcon> = {
  lift_off: Rocket,
  mission_set: Target,
  first_contact: Send,
  know_thyself: FileText,
  heard_back: Reply,
  sharpshooter: Crosshair,
  the_bump: Repeat,
  cold_to_warm: Flame,
  target_acquired: Building2,
  first_coffee: Coffee,
  regular: CalendarCheck,
  full_calendar: CalendarDays,
  gracious: Heart,
  inside_track: KeyRound,
  inner_circle: CircleDot,
  rekindled: Sparkles,
  long_game: Hourglass,
  bridge: Waypoints,
  connector: Handshake,
  wide_orbit: Orbit,
  streak: Zap,
  steady_hand: Activity,
  clean_inbox: Inbox,
  got_referral: Ticket,
  landed_interview: Mic,
  signed_offer: Award,
  full_circle: RefreshCcw,
  same_day: Timer,
  home_team: GraduationCap,
};

/** Muted metals: the ring, and a faint wash of the same inside. */
export const TIER_COLOR: Record<MedalTier, { ring: string; wash: string; ink: string }> = {
  bronze: { ring: '#b48a5a', wash: '#f6efe7', ink: '#7a5a36' },
  silver: { ring: '#9aa0a8', wash: '#f1f2f4', ink: '#5d636b' },
  gold: { ring: '#c4a04a', wash: '#f8f2e1', ink: '#7d6420' },
};

export const TIER_LABEL: Record<MedalTier, string> = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold' };

export function MedalBadge({ medal, size = 56 }: { medal: MedalProgress; size?: number }) {
  const def = MEDAL_BY_ID.get(medal.id);
  const Icon = MEDAL_ICON[medal.id] ?? Award;
  const mystery = !!def?.hidden && !medal.earned;
  const tone = medal.earned ? TIER_COLOR[medal.tier ?? 'bronze'] : undefined;
  const ring = Math.max(2, Math.round(size / 22));
  return (
    <span
      className={cx(
        'relative inline-flex shrink-0 items-center justify-center rounded-full',
        !medal.earned && 'border-[1.5px] border-[#dcd8d2] bg-canvas',
      )}
      style={
        tone
          ? {
              width: size,
              height: size,
              background: tone.wash,
              boxShadow: `inset 0 0 0 ${ring}px ${tone.ring}`,
            }
          : { width: size, height: size }
      }
      data-earned={medal.earned ? 'true' : 'false'}
      data-tier={medal.earned ? (medal.tier ?? 'bronze') : undefined}
      aria-hidden
    >
      {mystery ? (
        <span className="font-medium text-[#b9b4ad]" style={{ fontSize: size * 0.36 }}>
          ?
        </span>
      ) : (
        <Icon
          size={Math.round(size * 0.4)}
          strokeWidth={1.6}
          style={{ color: tone ? tone.ink : '#bdb8b1' }}
        />
      )}
      {def?.rare && medal.earned && (
        <span
          className="absolute -inset-1 rounded-full border"
          style={{ borderColor: `${TIER_COLOR.gold.ring}66` }}
        />
      )}
    </span>
  );
}

/** "Heard back", "Heard back · Silver" for a ladder. */
export function medalTitle(m: MedalProgress): string {
  const def = MEDAL_BY_ID.get(m.id);
  if (!def) return m.id;
  if (def.hidden && !m.earned) return 'Hidden';
  return def.tiers && m.earned ? `${def.name} · ${TIER_LABEL[m.tier ?? 'bronze']}` : def.name;
}
