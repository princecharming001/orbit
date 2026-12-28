/**
 * The mascot itself: a clear glass ball, a face drawn on it that can change, and the black ring, which is its own
 * layer so it can swing by itself.
 */
import type { CSSProperties } from 'react';
import ball from './ball.webp';
import ring from './ring.webp';

export type Mood =
  | 'sleep'
  | 'peek'
  | 'idle'
  | 'look'
  | 'nudge'
  | 'think'
  | 'happy'
  | 'stuck'
  | 'ask'
  | 'talk'
  // how it feels (engine/orbiFeelings.ts)
  | 'cheerful'
  | 'bright'
  | 'grumpy'
  | 'groggy'
  | 'yawn'
  | 'proud'
  | 'excited'
  | 'touched'
  | 'hurt'
  | 'sheepish'
  | 'dizzy';

const Eye = ({ x, y }: { x: number; y: number }) => (
  <>
    <ellipse className="k" cx={x} cy={y} rx="33" ry="50" />
    <ellipse cx={x - 9} cy={y - 20} rx="9" ry="12" fill="#fff" opacity=".85" />
  </>
);

/** Every part is drawn once; the mood says which ones show, so a change of face is a fade and never a redraw. */
export function Face({
  mood,
  share,
}: {
  mood: Mood /** how much of today's goal is done; without one the ring is just its ring */;
  share?: number;
}) {
  return (
    <span className={`mascot-face m-${mood}`} aria-hidden>
      <img src={ball} alt="" draggable={false} />
      <svg viewBox="0 0 804 620" focusable="false">
        <g className="gaze">
          <g className="e-open eyes">
            <Eye x={290} y={292} />
            <Eye x={476} y={273} />
          </g>
          <g className="e-up eyes">
            <Eye x={300} y={268} />
            <Eye x={478} y={248} />
          </g>
          <g className="e-peek">
            <path className="s" d="M252 296q38 38 78-8" />
            <ellipse className="k" cx="476" cy="280" rx="31" ry="30" />
            <ellipse cx="467" cy="269" rx="8" ry="9" fill="#fff" opacity=".85" />
          </g>
          <g className="e-sleep">
            <path className="s" d="M252 296q38 38 78-8M438 277q38 38 78-8" />
          </g>
          <g className="e-happy">
            <path className="s" d="M252 306q32-52 76-8M440 287q32-52 76-8" />
          </g>
          <g className="e-half">
            <path className="k" d="M257 290A33 48 0 0 0 323 284zM443 271A33 48 0 0 0 509 265z" />
            <path className="s" d="M252 291l76-7M438 272l76-7" />
          </g>
          <g className="e-slope">
            <path className="k" d="M257 276A33 56 0 0 0 323 302zM443 285A33 56 0 0 0 509 250z" />
            <path className="s" d="M250 272l76 30M440 287l72-38" />
          </g>
          <g className="e-down">
            <Eye x={284} y={314} />
            <Eye x={468} y={295} />
          </g>
          <g className="e-side eyes">
            <Eye x={272} y={288} />
            <Eye x={456} y={270} />
          </g>
          <g className="e-cross">
            <path className="s" d="M262 266l50 27-46 31M504 243l-46 34 52 24" />
          </g>
          <path className="s brow" d="M252 214q26-28 62-22M452 192q34-14 60 10" />
          <path className="s worry" d="M250 226q30-6 54-30M462 190q26 14 56 10" />
          <path className="s m-smile" d="M348 330q38 46 78-8" />
          <path className="s m-tiny" d="M366 338q20 20 42-4" />
          <path className="s m-flat" d="M362 338l44-5" />
          <path className="s m-wob" d="M350 350q16-24 34-6t40-10" />
          <path className="k m-open" d="M352 326q34 10 68-7q0 46-32 48q-32 0-36-41z" />
          <path className="k m-big" d="M334 322q52 14 106-11q-2 66-50 70q-48 0-56-59z" />
          <path className="s m-frown" d="M352 354q32-34 72-7" />
          <path className="s m-grin" d="M338 326q50 58 98-10" />
          <ellipse className="k m-round" cx="389" cy="348" rx="27" ry="35" />
          <ellipse className="k m-say" cx="387" cy="342" rx="24" ry="20" />
        </g>
      </svg>
      <span
        className="mascot-ringed"
        data-part="ring"
        data-goal={share !== undefined || undefined}
        style={{ '--done': share ?? 1 } as CSSProperties}
      >
        <img src={ring} alt="" draggable={false} />
        <img src={ring} alt="" draggable={false} className="filled" />
      </span>
    </span>
  );
}
