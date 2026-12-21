/**
 * The medal itself, like an enamel pin: its picture (medalArt.tsx) in a rim of its tier's metal. Not earned: the same
 * picture in pale grey, so it is plain what is still to come. Hidden and not earned: a "?". One component for the
 * shelf, the grid, Next up, the sheet and the toast.
 */
import { MEDAL_BY_ID, type MedalProgress, type MedalTier } from '@orbit/core/profile';
import { useId } from 'react';
import { MEDAL_ART } from './medalArt';

/** Muted metals: the ring, and a faint wash of the same inside. */
export const TIER_COLOR: Record<MedalTier, { ring: string; wash: string; ink: string }> = {
  bronze: { ring: '#b48a5a', wash: '#f6efe7', ink: '#7a5a36' },
  silver: { ring: '#9aa0a8', wash: '#f1f2f4', ink: '#5d636b' },
  gold: { ring: '#c4a04a', wash: '#f8f2e1', ink: '#7d6420' },
};

export const TIER_LABEL: Record<MedalTier, string> = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold' };

/** Real metal: light at the top left, dark at the bottom right. */
const METAL: Record<MedalTier, [string, string, string]> = {
  bronze: ['#f0c9a0', '#b87b48', '#7b4a24'],
  silver: ['#fbfcfd', '#aeb6bf', '#6f7883'],
  gold: ['#fff0b8', '#d9a93c', '#94691a'],
};

export function MedalBadge({ medal, size = 56 }: { medal: MedalProgress; size?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const def = MEDAL_BY_ID.get(medal.id);
  const a = MEDAL_ART[medal.id];
  const mystery = !!def?.hidden && !medal.earned;
  const metal = METAL[medal.tier ?? 'bronze'];
  return (
    <span
      className="relative inline-flex shrink-0"
      style={{
        width: size,
        height: size,
        filter: medal.earned ? 'drop-shadow(0 1.5px 2px rgb(40 30 15 / 0.22))' : undefined,
      }}
      data-earned={medal.earned ? 'true' : 'false'}
      data-tier={medal.earned ? (medal.tier ?? 'bronze') : undefined}
      aria-hidden
    >
      <svg viewBox="0 0 100 100" width={size} height={size}>
        <defs>
          <clipPath id={`${uid}c`}>
            <circle cx={50} cy={50} r={41} />
          </clipPath>
          <linearGradient id={`${uid}b`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={a?.bg[0]} />
            <stop offset="1" stopColor={a?.bg[1]} />
          </linearGradient>
          <linearGradient id={`${uid}m`} x1="0.15" y1="0" x2="0.85" y2="1">
            <stop offset="0" stopColor={metal[0]} />
            <stop offset="0.5" stopColor={metal[1]} />
            <stop offset="1" stopColor={metal[2]} />
          </linearGradient>
        </defs>
        {mystery || !a ? (
          <>
            <circle
              cx={50}
              cy={50}
              r={46}
              fill="#f1efeb"
              stroke="#dcd8d2"
              strokeWidth={1.5}
              strokeDasharray="3 4"
            />
            <text
              x={50}
              y={52}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize={34}
              fontWeight={500}
              fill="#b9b4ad"
            >
              ?
            </text>
          </>
        ) : medal.earned ? (
          <>
            <circle cx={50} cy={50} r={48} fill={`url(#${uid}m)`} />
            <circle cx={50} cy={50} r={43} fill={metal[2]} />
            <g clipPath={`url(#${uid}c)`}>
              <rect width={100} height={100} fill={`url(#${uid}b)`} />
              {a.art}
              {/* the light on the enamel */}
              <ellipse
                cx={36}
                cy={16}
                rx={44}
                ry={24}
                fill="#fff"
                opacity={0.1}
                transform="rotate(-24 36 16)"
              />
            </g>
            <path
              d="M12.500 32A41.500 41.500 0 0 1 32 12.500"
              fill="none"
              stroke="#fff"
              strokeWidth={2.4}
              strokeLinecap="round"
              opacity={0.75}
            />
          </>
        ) : (
          <>
            <circle cx={50} cy={50} r={47} fill="#e9e6e1" />
            <g
              clipPath={`url(#${uid}c)`}
              style={{ filter: 'grayscale(1) contrast(0.55) brightness(1.32)' }}
              opacity={0.6}
            >
              <rect width={100} height={100} fill={`url(#${uid}b)`} />
              {a.art}
            </g>
          </>
        )}
      </svg>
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
