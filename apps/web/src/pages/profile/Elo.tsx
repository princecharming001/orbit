/**
 * The personal ELO on Profile: the level's picture with the number under it on the left, four months of the score on
 * the right. Pressing the picture (or how far the next level is) opens all six levels above, smoothly.
 */
import { dateText } from '@orbit/core';
import { ELO_LEVELS, type EloDay, type PersonalElo } from '@orbit/core/profile';
import { useState } from 'react';
import { EloChart } from '../../components/EloChart';
import { cx } from '../../ui';
import { LEVEL_ART } from './art';
import { BigNumber } from './Growth';
import { Section } from './Section';
import { useWidth } from './useWidth';

const fmt = new Intl.NumberFormat('en-US');
/** the size a level is drawn at, before it is scaled into place */
const DRAWN = 176;
const CHART = 200;
/** the line and the months under it */
const GRAPH = CHART + 32;

export function Elo({ elo }: { elo: PersonalElo }) {
  const [open, setOpen] = useState(false);
  const [ref, W] = useWidth<HTMLDivElement>(712);
  const now = ELO_LEVELS.findIndex((l) => l.name === elo.level.name);
  const phone = W < 560;
  const cols = phone ? 3 : 6;
  const cell = W / cols;
  const size = Math.min(cell * 0.92, 118);
  const rowHeight = size + 60;
  const alone = phone ? 68 : 156;
  const left = phone ? 0 : 216;
  const under = phone ? 86 : 0;
  const top = open ? Math.ceil(ELO_LEVELS.length / cols) * rowHeight + 20 : 0;
  const next = elo.level.next;
  const toggle = () => setOpen((o) => !o);
  return (
    <Section
      title="ELO"
      aside={
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="rounded-md text-[15px] text-ink-3 hover:text-ink"
          data-testid="elo-levels"
        >
          {next ? `${fmt.format(next.at - elo.elo)} to ${next.name}` : 'All levels'}
        </button>
      }
    >
      <div
        ref={ref}
        className={cx('pf-elo', open && 'pf-open')}
        style={{ height: top + GRAPH + under }}
        data-testid="elo"
      >
        {ELO_LEVELS.map((l, i) => {
          const x = (i % cols) * cell + (cell - size) / 2;
          const y = Math.floor(i / cols) * rowHeight;
          const shown = open || i === now;
          return (
            <button
              key={l.name}
              type="button"
              className="pf-level"
              onClick={toggle}
              aria-label={i === now ? (open ? 'Close the levels' : 'See all levels') : l.name}
              aria-hidden={!shown}
              tabIndex={shown ? 0 : -1}
              data-testid={`elo-level-${i}`}
              style={{
                width: DRAWN,
                height: DRAWN,
                zIndex: i === now ? 2 : 1,
                transitionDelay: open ? `${Math.abs(i - now) * 35}ms` : '0ms',
                transform: open
                  ? `translate(${x}px, ${y}px) scale(${size / DRAWN})`
                  : `translate(0px, ${phone ? 0 : -6}px) scale(${(i === now ? alone : alone / 2) / DRAWN})`,
                opacity: open ? (i > now ? 0.38 : 1) : i === now ? 1 : 0,
                pointerEvents: shown ? 'auto' : 'none',
              }}
            >
              <img src={LEVEL_ART[l.name]} alt="" draggable={false} />
            </button>
          );
        })}
        {ELO_LEVELS.map((l, i) => (
          <div
            key={l.name}
            className={cx('pf-level-name', i === now && 'font-semibold')}
            aria-hidden={!open}
            style={{
              left: (i % cols) * cell,
              top: Math.floor(i / cols) * rowHeight + size + 8,
              width: cell,
            }}
          >
            {l.name}
            <span className="block font-normal tabular-nums text-ink-3">{fmt.format(l.floor)}</span>
          </div>
        ))}
        <div
          className="pf-moves"
          style={{
            left: phone && !open ? alone + 16 : 0,
            top: open ? top : phone ? 2 : GRAPH - 66,
          }}
        >
          <BigNumber value={fmt.format(elo.elo)} gain={elo.elo - (elo.days[0]?.elo ?? elo.elo)} />
          <div className="mt-[5px] text-[16px] text-ink-2">{elo.level.name}</div>
        </div>
        <div className="pf-moves" style={{ left, top: top + under, width: W - left }}>
          <EloChart
            days={elo.days}
            over="the last four months"
            testId="profile-elo-line"
            className="h-[200px]"
            footer={<MonthsOf days={elo.days} />}
          />
        </div>
      </div>
    </Section>
  );
}

/** Each month's name where it starts, and Today at the end. */
function MonthsOf({ days }: { days: EloDay[] }) {
  const n = Math.max(1, days.length - 1);
  const marks = days
    .map((d, i) => ({ i, day: d.day }))
    .filter((d) => d.day.endsWith('-01') && d.i / n > 0.12 && d.i / n < 0.86);
  if (days[0]) marks.unshift({ i: 0, day: days[0].day });
  return (
    <div className="relative mt-2.5 h-[18px] text-[13px] text-ink-3" aria-hidden>
      {marks.map((m) => (
        <span key={m.day} className="absolute" style={{ left: `${(m.i / n) * 100}%` }}>
          {dateText(new Date(`${m.day}T12:00:00`), 'en-US', { month: 'short' })}
        </span>
      ))}
      <span className="absolute right-0">Today</span>
    </div>
  );
}
