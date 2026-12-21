/**
 * The picture on each medal: a small scene in flat layered shapes, like an enamel pin. Drawn on a 100 by 100 field and
 * cut to the medal's face (a circle of 40 around the middle) by MedalBadge, which also gives the rim. `bg` is the
 * face's two colours, top to bottom.
 */
import type { ReactNode } from 'react';

interface Art {
  bg: [string, string];
  art: ReactNode;
}

const NIGHT: [string, string] = ['#16213f', '#4b5fa0'];
const DUSK: [string, string] = ['#35355f', '#f0a07c'];
const SKY: [string, string] = ['#8fc3d9', '#e6f1ec'];
const ROAST: [string, string] = ['#e9cfae', '#c99a6b'];
const FOREST: [string, string] = ['#0f3d2e', '#5d9c80'];
const PLUM: [string, string] = ['#2d2350', '#8a6fb5'];
const GOLD: [string, string] = ['#f6dc93', '#d79f3c'];
const CORAL: [string, string] = ['#f3b79a', '#d9694f'];

const Stars = ({ at }: { at: [number, number, number][] }) => (
  <>
    {at.map(([x, y, r]) => (
      <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill="#fff" opacity={0.85} />
    ))}
  </>
);
const Spark = ({ x, y, r, fill = '#fff' }: { x: number; y: number; r: number; fill?: string }) => (
  <path
    d={`M${x} ${y - r}Q${x + r * 0.16} ${y - r * 0.16} ${x + r} ${y}Q${x + r * 0.16} ${y + r * 0.16} ${x} ${y + r}Q${x - r * 0.16} ${y + r * 0.16} ${x - r} ${y}Q${x - r * 0.16} ${y - r * 0.16} ${x} ${y - r}Z`}
    fill={fill}
  />
);
const Cloud = ({
  x,
  y,
  s = 1,
  fill = '#fff',
  o = 1,
}: {
  x: number;
  y: number;
  s?: number;
  fill?: string;
  o?: number;
}) => (
  <path
    transform={`translate(${x} ${y}) scale(${s})`}
    d="M0 10a6 6 0 0 1 1-11.9A8.5 8.5 0 0 1 17-5a7 7 0 0 1 10 5.5A5 5 0 0 1 26 10Z"
    fill={fill}
    opacity={o}
  />
);
const Flame = ({ x, y, s = 1 }: { x: number; y: number; s?: number }) => (
  <g transform={`translate(${x} ${y}) scale(${s})`}>
    <path
      d="M0-26C3-15 15-10 15 5A15 15 0 0 1-15 5C-15-3-10-7-8-13-6-9-5-8-3-7-4-14-3-20 0-26Z"
      fill="#e8583a"
    />
    <path d="M1-13C3-6 10-3 10 7A10 10 0 0 1-10 7C-10 1-6-1-5-5-3-2-2-2-1-1-1-6 0-10 1-13Z" fill="#f79a3e" />
    <path d="M0 0C2 4 5.5 6 5.5 11A5.5 5.5 0 0 1-5.5 11C-5.5 7-2 5 0 0Z" fill="#ffe08a" />
  </g>
);
const Cup = ({
  x,
  y,
  s = 1,
  body = '#fffaf2',
  shade = '#ead9c2',
}: {
  x: number;
  y: number;
  s?: number;
  body?: string;
  shade?: string;
}) => (
  <g transform={`translate(${x} ${y}) scale(${s})`}>
    <path d="M15-6h5a7 7 0 0 1 0 14h-6" fill="none" stroke={shade} strokeWidth={4} />
    <path d="M-17-9H17V3A14 14 0 0 1 3 17H-3A14 14 0 0 1-17 3Z" fill={body} />
    <path d="M8-9h9V3A14 14 0 0 1 3 17H0C6 14 8 8 8 2Z" fill={shade} />
    <ellipse cx={0} cy={-9} rx={17} ry={3.6} fill="#fff" />
    <ellipse cx={0} cy={-8.6} rx={14} ry={2.5} fill="#6b4028" />
  </g>
);

export const MEDAL_ART: Record<string, Art> = {
  // ---- getting started
  lift_off: {
    bg: NIGHT,
    art: (
      <>
        <Stars
          at={[
            [26, 32, 1],
            [36, 22, 0.8],
            [74, 40, 1.1],
            [68, 24, 0.7],
            [22, 50, 0.7],
            [79, 55, 0.7],
          ]}
        />
        <circle cx={50} cy={112} r={38} fill="#cfd6ea" />
        <circle cx={38} cy={83} r={4} fill="#aab4d2" />
        <circle cx={62} cy={81} r={2.6} fill="#aab4d2" />
        <path d="M44 62 50 86 56 62Z" fill="#f79a3e" />
        <path d="M47 62 50 76 53 62Z" fill="#ffe9a8" />
        <path d="M41 48 32 62 42 60ZM59 48 68 62 58 60Z" fill="#c9462f" />
        <path d="M50 16C60 26 61 44 58 62H42C39 44 40 26 50 16Z" fill="#fbf7ef" />
        <path d="M50 16C60 26 61 44 58 62H51C55 44 55 28 50 16Z" fill="#dcd6cc" />
        <path d="M50 16C54 20 56.5 25 57.7 30H42.3C43.5 25 46 20 50 16Z" fill="#e8583a" />
        <circle cx={50} cy={41} r={5.4} fill="#33467f" />
        <circle cx={50} cy={41} r={3.7} fill="#8fd0e6" />
        <path
          d="M48 39.5a2.5 2.5 0 0 1 2.5-1.5"
          stroke="#fff"
          strokeWidth={1}
          fill="none"
          strokeLinecap="round"
        />
      </>
    ),
  },
  mission_set: {
    bg: ['#f3b48a', '#fbe6c6'],
    art: (
      <>
        <circle cx={66} cy={38} r={10} fill="#fff3d3" />
        <path d="M4 92 32 50 62 92Z" fill="#8aa9a3" />
        <path d="M22 96 54 34 96 96Z" fill="#2f5d58" />
        <path d="M54 34 96 96H62L58 62Z" fill="#234944" />
        <path d="M54 34 43 55 49 52 53 58 58 52 66 53Z" fill="#fff" />
        <path d="M54 34 58 52 66 53Z" fill="#dfe8e6" />
        <path d="M54 35V17" stroke="#3b2a20" strokeWidth={1.8} strokeLinecap="round" />
        <path d="M54.5 17.5C60 14.5 64 20.5 71 17.5V27C64 30 60 24 54.5 27Z" fill="#d9442f" />
      </>
    ),
  },
  first_contact: {
    bg: SKY,
    art: (
      <>
        <Cloud x={12} y={70} s={1.2} />
        <Cloud x={58} y={78} s={1.1} o={0.9} />
        <Cloud x={56} y={26} s={0.7} o={0.7} />
        <path
          d="M18 62C28 74 42 66 38 57S24 54 30 64"
          fill="none"
          stroke="#4d8ba3"
          strokeWidth={1.6}
          strokeDasharray="2.5 3"
          strokeLinecap="round"
        />
        <path d="M80 26 28 46 45 54Z" fill="#fff" />
        <path d="M80 26 45 54 48 70Z" fill="#c4d6db" />
        <path d="M80 26 48 70 56 58Z" fill="#9db8c0" />
        <path d="M80 26 54 57 68 64Z" fill="#f4f8f8" />
      </>
    ),
  },
  know_thyself: {
    bg: ['#2f6b6a', '#a9d1c0'],
    art: (
      <>
        <rect
          x={34}
          y={27}
          width={38}
          height={50}
          rx={3}
          fill="#1f4c4b"
          opacity={0.35}
          transform="rotate(7 52 52)"
        />
        <g transform="rotate(-5 50 50)">
          <rect x={30} y={24} width={40} height={52} rx={3} fill="#fffaf0" />
          <rect x={30} y={24} width={40} height={17} rx={3} fill="#f2c57c" />
          <circle cx={42} cy={41} r={8.5} fill="#fffaf0" />
          <circle cx={42} cy={38.5} r={3.4} fill="#7a4a34" />
          <path d="M35.5 47a6.5 6.5 0 0 1 13 0Z" fill="#d9694f" />
          <path
            d="M54 47h11M36 56h28M36 62h28M36 68h16"
            stroke="#cbbfae"
            strokeWidth={2.2}
            strokeLinecap="round"
          />
        </g>
        <path d="M62 68 59 84 65 80 71 84 68 68Z" fill="#c9462f" />
        <circle cx={65} cy={66} r={7.5} fill="#e8583a" />
        <Spark x={65} y={66} r={5} fill="#fff3d3" />
      </>
    ),
  },
  // ---- outreach
  heard_back: {
    bg: CORAL,
    art: (
      <>
        <path
          d="M24 30h30a7 7 0 0 1 7 7v11a7 7 0 0 1-7 7H36L26 64V55h-2a7 7 0 0 1-7-7V37a7 7 0 0 1 7-7Z"
          fill="#8e3526"
          opacity={0.35}
          transform="translate(2 3)"
        />
        <path
          d="M24 28h30a7 7 0 0 1 7 7v11a7 7 0 0 1-7 7H36L26 62V53h-2a7 7 0 0 1-7-7V35a7 7 0 0 1 7-7Z"
          fill="#fffaf2"
        />
        <path d="M26 37h25M26 44h17" stroke="#e3c4b3" strokeWidth={3} strokeLinecap="round" />
        <path
          d="M49 47h28a7 7 0 0 1 7 7v9a7 7 0 0 1-7 7h-3v9L63 70H49a7 7 0 0 1-7-7v-9a7 7 0 0 1 7-7Z"
          fill="#17473a"
        />
        <path
          d="M63 66C56 61 55 58 55.5 55.5 56.3 52 61 51.5 63 55 65 51.5 69.7 52 70.5 55.5 71 58 70 61 63 66Z"
          fill="#ffd98a"
        />
      </>
    ),
  },
  sharpshooter: {
    bg: ['#9ecbb0', '#e9f0d4'],
    art: (
      <>
        <path d="M0 74C25 66 75 66 100 74V100H0Z" fill="#6fa583" />
        <path d="M37 66 30 86M61 66 68 86" stroke="#7a4e31" strokeWidth={4} strokeLinecap="round" />
        <circle cx={49} cy={50} r={25} fill="#fffaf2" />
        <circle cx={49} cy={50} r={20} fill="#d9442f" />
        <circle cx={49} cy={50} r={14.5} fill="#fffaf2" />
        <circle cx={49} cy={50} r={9} fill="#d9442f" />
        <circle cx={49} cy={50} r={3.8} fill="#ffd98a" />
        <path d="M49 50 73 27" stroke="#4b2e1e" strokeWidth={2.4} strokeLinecap="round" />
        <path d="M69 31 70 22 78 15 78.5 22 85 22.5 78 30Z" fill="#17473a" />
        <path d="M70 30 78.5 22 85 22.5 78 30Z" fill="#2f7a63" />
      </>
    ),
  },
  the_bump: {
    bg: ['#f7d58d', '#e78a4e'],
    art: (
      <>
        <path
          d="M21 40a16 16 0 0 1 8-12M79 40a16 16 0 0 0-8-12M15 45a24 24 0 0 1 5-15M85 45a24 24 0 0 0-5-15"
          fill="none"
          stroke="#fff6dc"
          strokeWidth={2.6}
          strokeLinecap="round"
        />
        <g transform="rotate(9 50 30)">
          <circle cx={50} cy={72} r={6} fill="#7a3d1f" />
          <circle cx={50} cy={24} r={4} fill="none" stroke="#a8691f" strokeWidth={3} />
          <path
            d="M50 27C62 27 67 36 67 47 67 58 70 62 74 66H26C30 62 33 58 33 47 33 36 38 27 50 27Z"
            fill="#ffe9ae"
          />
          <path d="M50 27C62 27 67 36 67 47 67 58 70 62 74 66H56C59 52 58 36 50 27Z" fill="#edbb58" />
          <rect x={24} y={64} width={52} height={6} rx={3} fill="#c98631" />
          <path d="M40 40c1-4 3-6 6-7" stroke="#fff" strokeWidth={2.4} fill="none" strokeLinecap="round" />
        </g>
      </>
    ),
  },
  cold_to_warm: {
    bg: ['#f8d9b8', '#ee9f73'],
    art: (
      <>
        <rect x={0} y={0} width={50} height={100} fill="#2e5f8c" />
        <rect x={0} y={50} width={50} height={50} fill="#4f8bb5" />
        <g stroke="#e4f4fb" strokeWidth={3} strokeLinecap="round">
          <path d="M50 24V76M27.5 37 50 50M27.5 63 50 50M50 34 43 28M50 66 43 72M35 41.5 34 33M35 41.5 27 45M35 58.5 34 67M35 58.5 27 55" />
        </g>
        <svg x={50} y={0} width={50} height={100} viewBox="50 0 50 100">
          <Flame x={50} y={55} s={1.45} />
        </svg>
        <path d="M50 10V90" stroke="#fff" strokeWidth={1.2} opacity={0.8} />
      </>
    ),
  },
  target_acquired: {
    bg: DUSK,
    art: (
      <>
        <circle cx={31} cy={44} r={8} fill="#ffe3b8" />
        <path d="M10 92V60h14v-8h12v40ZM66 92V54h12v8h12v30Z" fill="#6b4a72" />
        <path d="M38 92V34l12-8 12 8v58Z" fill="#241f43" />
        <path d="M50 26 62 34v58H50Z" fill="#1a1633" />
        <path d="M50 26V13" stroke="#fff" strokeWidth={1.5} strokeLinecap="round" />
        <path d="M50.5 13.5 61 17 50.5 21Z" fill="#ffd98a" />
        {[40, 48, 56, 64, 72].flatMap((y, i) =>
          [41.5, 46, 52.5, 57].map((x, j) => (
            <rect
              key={`${x}-${y}`}
              x={x}
              y={y}
              width={2.8}
              height={4}
              fill={(i * 3 + j * 2) % 5 === 1 ? '#5b5387' : '#ffd98a'}
            />
          )),
        )}
        <rect x={17} y={65} width={3} height={4} fill="#f3b48a" />
        <rect x={27} y={58} width={3} height={4} fill="#f3b48a" />
        <rect x={72} y={60} width={3} height={4} fill="#f3b48a" />
        <rect x={82} y={68} width={3} height={4} fill="#f3b48a" />
      </>
    ),
  },
  // ---- coffee chats
  first_coffee: {
    bg: ROAST,
    art: (
      <>
        <path d="M0 72H100V100H0Z" fill="#8a5a3a" />
        <ellipse cx={49} cy={73} rx={29} ry={5.5} fill="#5f3a24" opacity={0.45} />
        <ellipse cx={49} cy={71} rx={27} ry={5} fill="#fffaf2" />
        <ellipse cx={49} cy={70.5} rx={18} ry={2.8} fill="#ead9c2" />
        <Cup x={48} y={53} s={1.15} />
        <path
          d="M41 36c-4-5 4-7 0-13M50 34c-4-5 4-8 0-15M59 36c-4-5 4-7 0-13"
          fill="none"
          stroke="#fff"
          strokeWidth={2.6}
          strokeLinecap="round"
          opacity={0.85}
        />
      </>
    ),
  },
  regular: {
    bg: ['#c7dcd0', '#7fae99'],
    art: (
      <>
        <path d="M0 78H100V100H0Z" fill="#2b5a4a" />
        <Cup x={48} y={67} s={0.85} body="#d9694f" shade="#b34c36" />
        <Cup x={51} y={48} s={0.85} body="#f6dc93" shade="#dcb65a" />
        <Cup x={47} y={29} s={0.85} />
      </>
    ),
  },
  full_calendar: {
    bg: ['#f0a68c', '#fae0c8'],
    art: (
      <>
        <rect x={25} y={29} width={52} height={50} rx={5} fill="#a34b36" opacity={0.3} />
        <rect x={24} y={26} width={52} height={50} rx={5} fill="#fffaf2" />
        <path d="M29 26H71a5 5 0 0 1 5 5v9H24v-9a5 5 0 0 1 5-5Z" fill="#17473a" />
        <path d="M37 21v9M63 21v9" stroke="#f2c57c" strokeWidth={3.4} strokeLinecap="round" />
        {[47, 57, 67].flatMap((y, r) =>
          [32, 41, 50, 59, 68].map((x, c) => {
            const on = (r === 1 && (c === 0 || c === 2 || c === 3)) || (r === 0 && c === 4);
            return (
              <circle key={`${x}-${y}`} cx={x} cy={y} r={on ? 3.9 : 2.2} fill={on ? '#e8583a' : '#e0d5c6'} />
            );
          }),
        )}
      </>
    ),
  },
  gracious: {
    bg: ['#f6d3c4', '#e39a8c'],
    art: (
      <>
        <rect x={21} y={36} width={60} height={40} rx={4} fill="#8c3e33" opacity={0.3} />
        <path d="M27 52V24a3 3 0 0 1 3-3H70a3 3 0 0 1 3 3V52Z" fill="#fff" />
        <path d="M34 30h32M34 36h24" stroke="#e8c9bd" strokeWidth={2.4} strokeLinecap="round" />
        <path d="M20 40 50 60 80 40V71a4 4 0 0 1-4 4H24a4 4 0 0 1-4-4Z" fill="#fff3e4" />
        <path d="M20 73 44 56M80 73 56 56" stroke="#e5cdb4" strokeWidth={1.6} />
        <circle cx={50} cy={60} r={9.5} fill="#b5302a" />
        <circle cx={50} cy={60} r={7.3} fill="#d9442f" />
        <path
          d="M50 65C45.5 61.5 45 59.5 45.3 58 46 55.5 49 55.5 50 57.8 51 55.5 54 55.5 54.7 58 55 59.5 54.5 61.5 50 65Z"
          fill="#ffd9c9"
        />
      </>
    ),
  },
  inside_track: {
    bg: ['#1c2b4d', '#33497c'],
    art: (
      <>
        <path d="M34 80V28a16 16 0 0 1 32 0V80Z" fill="#ffe29a" />
        <path d="M34 80H66L84 100H16Z" fill="#ffe29a" opacity={0.5} />
        <Spark x={57} y={42} r={5} />
        <Spark x={60} y={60} r={3} />
        <path d="M34 80V28A16 16 0 0 1 48 12.2L50 90Z" fill="#a34b36" />
        <path d="M38 40V29a10 10 0 0 1 7-9l.6 20ZM38 46h7.8l.8 30L38 73Z" fill="#8a3b29" />
        <circle cx={46} cy={52} r={1.9} fill="#ffd98a" />
        <path d="M30 80V28a20 20 0 0 1 40 0V80h-4V28a16 16 0 0 0-32 0V80Z" fill="#dfe5f3" />
      </>
    ),
  },
  // ---- relationships
  inner_circle: {
    bg: FOREST,
    art: (
      <>
        <circle cx={50} cy={50} r={30} fill="#fff" opacity={0.07} />
        <circle cx={50} cy={50} r={18} fill="#ffe29a" opacity={0.22} />
        <circle
          cx={50}
          cy={50}
          r={25}
          fill="none"
          stroke="#cfe6da"
          strokeWidth={1.2}
          strokeDasharray="1.5 3"
        />
        {['#f2c57c', '#e8583a', '#8fd0e6', '#f7d9c4', '#d9a3c7', '#fff3d3'].map((c, i) => {
          const a = (i * Math.PI) / 3 - Math.PI / 2;
          const x = 50 + Math.cos(a) * 25;
          const y = 50 + Math.sin(a) * 25;
          return (
            <g key={c}>
              <path d={`M${x - 7} ${y + 8}a7 7 0 0 1 14 0Z`} fill={c} />
              <circle cx={x} cy={y - 3} r={4.2} fill={c} />
            </g>
          );
        })}
        <Flame x={50} y={51} s={0.62} />
      </>
    ),
  },
  rekindled: {
    bg: ['#1f1a2e', '#6d3b3f'],
    art: (
      <>
        <circle cx={55} cy={38} r={25} fill="#f79a3e" opacity={0.18} />
        <circle cx={55} cy={38} r={16} fill="#ffd98a" opacity={0.2} />
        <path d="M29 88 53 46" stroke="#e0b98a" strokeWidth={5} strokeLinecap="round" />
        <path d="M31 88 54 48" stroke="#b98c5c" strokeWidth={1.6} strokeLinecap="round" />
        <path d="M50 51 55 43" stroke="#4b1f1a" strokeWidth={7} strokeLinecap="round" />
        <Flame x={56} y={35} s={0.9} />
        <Stars
          at={[
            [30, 34, 0.9],
            [76, 60, 0.9],
            [72, 24, 0.7],
            [36, 24, 0.7],
          ]}
        />
      </>
    ),
  },
  long_game: {
    bg: ['#f7e2b4', '#a9cba0'],
    art: (
      <>
        <circle cx={70} cy={32} r={8} fill="#fff6dc" />
        <path d="M0 78C28 66 70 66 100 78V100H0Z" fill="#3f7a5a" />
        <path d="M47 76C48 66 46 58 44 52L50 56 56 50C54 58 53 66 55 76Z" fill="#6b4028" />
        <circle cx={38} cy={44} r={13} fill="#2f6b4c" />
        <circle cx={62} cy={43} r={13} fill="#24573d" />
        <circle cx={50} cy={32} r={15} fill="#3f8560" />
        <circle cx={46} cy={43} r={11} fill="#4f9870" />
        <circle cx={43} cy={29} r={1.8} fill="#e8583a" />
        <circle cx={57} cy={36} r={1.8} fill="#e8583a" />
        <circle cx={37} cy={45} r={1.8} fill="#e8583a" />
        <circle cx={65} cy={47} r={1.8} fill="#e8583a" />
        <circle cx={50} cy={47} r={1.8} fill="#e8583a" />
      </>
    ),
  },
  bridge: {
    bg: ['#f5a77c', '#fce3bf'],
    art: (
      <>
        <circle cx={50} cy={50} r={13} fill="#fff3d3" />
        <path d="M0 64C16 52 26 60 34 64ZM66 64C76 56 88 54 100 64Z" fill="#7d8f8a" />
        <path d="M0 68H100V100H0Z" fill="#2f6b7a" />
        <path
          d="M40 75h20M34 81h14M55 82h12M44 87h14"
          stroke="#fce3bf"
          strokeWidth={1.5}
          strokeLinecap="round"
          opacity={0.7}
        />
        <path
          d="M4 36C14 58 22 52 30 28 40 62 60 62 70 28 78 52 86 58 96 36"
          fill="none"
          stroke="#b5382a"
          strokeWidth={1.8}
        />
        <path
          d="M36 44V63M42 51V63M50 54V63M58 51V63M64 44V63M22 48V63M78 48V63"
          stroke="#b5382a"
          strokeWidth={1}
        />
        <path d="M27.5 26h5V76h-5ZM67.5 26h5V76h-5Z" fill="#c9402c" />
        <path d="M27 34h6M27 44h6M67 34h6M67 44h6" stroke="#8f2a1c" strokeWidth={1.6} />
        <path d="M0 62H100v3.6H0Z" fill="#a83322" />
      </>
    ),
  },
  connector: {
    bg: ['#24485e', '#7fb0b5'],
    art: (
      <>
        <circle
          cx={39}
          cy={50}
          r={16}
          fill="none"
          stroke="#143040"
          strokeWidth={8}
          opacity={0.3}
          transform="translate(1 3)"
        />
        <circle
          cx={61}
          cy={50}
          r={16}
          fill="none"
          stroke="#143040"
          strokeWidth={8}
          opacity={0.3}
          transform="translate(1 3)"
        />
        <circle cx={39} cy={50} r={16} fill="none" stroke="#f2c57c" strokeWidth={8} />
        <circle cx={61} cy={50} r={16} fill="none" stroke="#fffaf2" strokeWidth={8} />
        <path d="M50 38.4A16 16 0 0 1 55 50" fill="none" stroke="#f2c57c" strokeWidth={8} />
        <path
          d="M27 44a13 13 0 0 1 7-6.5"
          fill="none"
          stroke="#fff3d3"
          strokeWidth={2}
          strokeLinecap="round"
        />
        <path
          d="M69 62.5a15 15 0 0 0 6-7"
          fill="none"
          stroke="#c9d6d6"
          strokeWidth={2}
          strokeLinecap="round"
        />
        <Spark x={50} y={24} r={5} fill="#ffe29a" />
        <Spark x={70} y={28} r={2.8} />
        <Spark x={32} y={75} r={2.8} />
      </>
    ),
  },
  wide_orbit: {
    bg: ['#0f1c33', '#2b5c6b'],
    art: (
      <>
        <Stars
          at={[
            [28, 26, 1],
            [72, 72, 1],
            [40, 18, 0.7],
            [20, 60, 0.8],
            [80, 40, 0.8],
            [58, 82, 0.7],
          ]}
        />
        <g transform="rotate(-20 50 50)">
          <path d="M17 50a33 10 0 0 1 66 0" fill="none" stroke="#9cc7c0" strokeWidth={2.6} />
          <circle cx={50} cy={50} r={18} fill="#e9a15f" />
          <path
            d="M33 45c12 4 24 4 34 0M32.5 53c12 5 24 5 35 0"
            stroke="#c97b3e"
            strokeWidth={3.6}
            fill="none"
          />
          <path d="M50 32a18 18 0 0 1 0 36C60 60 60 40 50 32Z" fill="#8a4a27" opacity={0.35} />
          <path d="M17 50a33 10 0 0 0 66 0" fill="none" stroke="#e2f3ee" strokeWidth={3.4} />
        </g>
        <circle cx={73} cy={30} r={4.5} fill="#f4efe4" />
        <circle cx={26} cy={70} r={3} fill="#8fd0e6" />
      </>
    ),
  },
  // ---- consistency
  streak: {
    bg: PLUM,
    art: (
      <>
        <Stars
          at={[
            [30, 28, 0.9],
            [44, 20, 0.7],
            [76, 58, 0.9],
            [66, 76, 0.8],
            [24, 46, 0.7],
          ]}
        />
        <path d="M14 88 58 34 70 46Z" fill="#f79a3e" opacity={0.55} />
        <path d="M26 92 60 38 71 48Z" fill="#ffd98a" opacity={0.6} />
        <path d="M22 78 62 38 67 43Z" fill="#fff" opacity={0.75} />
        <circle cx={66} cy={38} r={12} fill="#ffd98a" />
        <circle cx={66} cy={38} r={8} fill="#fff6dc" />
      </>
    ),
  },
  steady_hand: {
    bg: ['#2a3563', '#e58c7a'],
    art: (
      <>
        <path d="M50 31 4 16V44ZM50 31 96 18V44Z" fill="#ffe9ae" opacity={0.55} />
        <path d="M0 74H100V100H0Z" fill="#26476b" />
        <path d="M28 80C32 70 68 70 74 80Z" fill="#3a2d3a" />
        <path d="M43 40H57L61 74H39Z" fill="#fffaf2" />
        <path d="M50 40h7l4 34H51Z" fill="#e3dccf" />
        <path d="M42.3 46H57.7L58.7 54H41.3ZM40.4 62H59.6L60.6 70H39.4Z" fill="#d9442f" />
        <rect x={40} y={36} width={20} height={4} rx={1} fill="#26213f" />
        <rect x={44} y={26} width={12} height={10} fill="#ffe29a" />
        <path d="M42 26 50 18 58 26Z" fill="#d9442f" />
        <path d="M22 84h16M58 87h18M40 91h14" stroke="#9cc0d6" strokeWidth={1.6} strokeLinecap="round" />
      </>
    ),
  },
  clean_inbox: {
    bg: ['#bfe0e0', '#f3efdc'],
    art: (
      <>
        <path d="M0 76C30 70 70 70 100 76V100H0Z" fill="#7fae7a" />
        <rect x={46} y={58} width={6} height={28} fill="#7a4e31" />
        <path d="M34 32H64A14 14 0 0 1 78 46V60H34Z" fill="#2f6b9a" />
        <path d="M34 32A14 14 0 0 1 48 46V60H20V46A14 14 0 0 1 34 32Z" fill="#4a8dc0" />
        <path d="M34 36A10 10 0 0 1 44 46V56H24V46A10 10 0 0 1 34 36Z" fill="#173a57" />
        <path d="M62 46V26" stroke="#fffaf2" strokeWidth={2.6} strokeLinecap="round" />
        <path d="M62 24h11v8H62Z" fill="#e8583a" />
        <Spark x={34} y={47} r={6} fill="#ffe29a" />
        <Spark x={25} y={26} r={3.5} />
        <Spark x={78} y={70} r={3.5} />
      </>
    ),
  },
  // ---- big moments
  got_referral: {
    bg: ['#17473a', '#4f9478'],
    art: (
      <g transform="rotate(-14 50 50)">
        <path
          d="M18 36H82V44a6 6 0 0 0 0 12V64H18V56a6 6 0 0 0 0-12Z"
          fill="#0b2a20"
          opacity={0.35}
          transform="translate(1 4)"
        />
        <path d="M18 36H82V44a6 6 0 0 0 0 12V64H18V56a6 6 0 0 0 0-12Z" fill="#f6cf6d" />
        <path d="M64 36H82V44a6 6 0 0 0 0 12V64H64Z" fill="#e0a93f" />
        <path d="M64 38V62" stroke="#a8741d" strokeWidth={1.5} strokeDasharray="2 2.5" />
        <path d="M24 40.5H60V59.5H24Z" fill="none" stroke="#c58f2c" strokeWidth={1.2} />
        <Spark x={42} y={50} r={8} fill="#fffaf0" />
        <Spark x={73} y={50} r={4} fill="#fff3d3" />
      </g>
    ),
  },
  landed_interview: {
    bg: ['#7a2f3a', '#e58c7a'],
    art: (
      <>
        <circle cx={50} cy={42} r={27} fill="#fff" opacity={0.12} />
        <path d="M50 66V82M38 83H62" stroke="#3a1720" strokeWidth={4} strokeLinecap="round" />
        <path
          d="M31 46a19 19 0 0 0 38 0"
          fill="none"
          stroke="#3a1720"
          strokeWidth={3.6}
          strokeLinecap="round"
        />
        <rect x={37} y={18} width={26} height={42} rx={13} fill="#f4efe4" />
        <path d="M50 18a13 13 0 0 1 13 13V47A13 13 0 0 1 50 60C56 54 56 24 50 18Z" fill="#cfc6b8" />
        <path
          d="M38 28h11M37 34h13M37 40h13M38 48h12"
          stroke="#a89d8c"
          strokeWidth={1.8}
          strokeLinecap="round"
        />
        <rect x={35} y={42} width={30} height={4.5} rx={2} fill="#e0a93f" />
      </>
    ),
  },
  signed_offer: {
    bg: GOLD,
    art: (
      <>
        <g transform="rotate(-6 50 50)">
          <rect x={28} y={24} width={42} height={54} rx={3} fill="#8a5a17" opacity={0.3} />
          <rect x={27} y={21} width={42} height={54} rx={3} fill="#fffdf6" />
          <path
            d="M34 31h16M34 39h28M34 45h28M34 51h20"
            stroke="#d8ccb4"
            strokeWidth={2.4}
            strokeLinecap="round"
          />
          <path
            d="M34 66c3-7 6-7 5-1s5-5 7-3-1 5 3 3 4-3 7-1"
            fill="none"
            stroke="#17473a"
            strokeWidth={2}
            strokeLinecap="round"
          />
        </g>
        <g transform="rotate(38 66 56)">
          <rect x={62.5} y={24} width={8} height={30} rx={3} fill="#17473a" />
          <rect x={62.5} y={46} width={8} height={4} fill="#f6cf6d" />
          <path d="M62.5 54h8L67 67h-1Z" fill="#dfe5e2" />
          <path d="M66.5 58V67" stroke="#17473a" strokeWidth={0.9} />
        </g>
      </>
    ),
  },
  // ---- hidden
  full_circle: {
    bg: ['#141a35', '#51407a'],
    art: (
      <>
        <Stars
          at={[
            [50, 50, 1],
            [44, 43, 0.6],
            [57, 56, 0.6],
            [56, 43, 0.7],
          ]}
        />
        <circle cx={50} cy={50} r={24} fill="none" stroke="#fff" strokeWidth={0.9} opacity={0.35} />
        {Array.from({ length: 8 }, (_, i) => {
          const a = (i * Math.PI) / 4 - Math.PI / 2;
          const x = 50 + Math.cos(a) * 24;
          const y = 50 + Math.sin(a) * 24;
          // full at the top, through the waning moons to new at the bottom, and back
          const r = 6.5;
          const wane = i < 4;
          const lit = [0, 4, 0.01, 3, 0, 3, 0.01, 4][i]!;
          const fat = i === 1 || i === 7;
          const half = `M${x} ${y - r}A${r} ${r} 0 0 ${wane ? 0 : 1} ${x} ${y + r}`;
          return (
            <g key={i}>
              <circle cx={x} cy={y} r={r} fill={i === 0 ? '#fff0c9' : '#262b52'} />
              {i % 4 !== 0 && (
                <path d={`${half}A${lit} ${r} 0 0 ${wane === fat ? 0 : 1} ${x} ${y - r}Z`} fill="#fff0c9" />
              )}
            </g>
          );
        })}
      </>
    ),
  },
  same_day: {
    bg: ['#f3c777', '#f9ead0'],
    art: (
      <>
        <rect x={46} y={17} width={8} height={8} rx={2} fill="#8a5a17" />
        <path d="M69 28 74 33" stroke="#8a5a17" strokeWidth={4} strokeLinecap="round" />
        <circle cx={50} cy={53} r={27} fill="#8a5a17" opacity={0.25} transform="translate(0 2)" />
        <circle cx={50} cy={52} r={27} fill="#17473a" />
        <circle cx={50} cy={52} r={22} fill="#fffaf2" />
        <path d="M50 52V30A22 22 0 0 1 71 45.5Z" fill="#e8583a" />
        <path d="M50 33v3M50 68v3M31 52h3M66 52h3" stroke="#b9ab95" strokeWidth={2} strokeLinecap="round" />
        <path d="M50 52 62 48" stroke="#17473a" strokeWidth={2.6} strokeLinecap="round" />
        <circle cx={50} cy={52} r={2.8} fill="#17473a" />
      </>
    ),
  },
  home_team: {
    bg: ['#1c3a66', '#6f9bc9'],
    art: (
      <>
        <Spark x={28} y={30} r={4} fill="#ffe29a" />
        <Spark x={75} y={28} r={3} fill="#ffe29a" />
        <path d="M33 50V64C38 71 62 71 67 64V50Z" fill="#12233f" />
        <path d="M50 60V69C58 69 64.5 67.5 67 64V50Z" fill="#0c1830" />
        <path d="M50 30 86 46 50 62 14 46Z" fill="#26395c" />
        <path d="M50 30 86 46 50 62Z" fill="#1b2a47" />
        <path
          d="M50 46C62 48 74 49 76 52V66"
          fill="none"
          stroke="#f6cf6d"
          strokeWidth={2.2}
          strokeLinecap="round"
        />
        <path d="M73 65h6l1.5 11h-9Z" fill="#f6cf6d" />
        <circle cx={50} cy={46} r={2.2} fill="#f6cf6d" />
      </>
    ),
  },
};
