import type { Ref } from 'react';
import { Face, type Mood } from './Face';
import './mascot.css';

/** The mascot drawn where it only shows the way and is not pressed (the walkthrough, setup). `useMotion` moves it. */
export function Body({ ref, mood, id }: { ref: Ref<HTMLSpanElement>; mood: Mood; id: string }) {
  return (
    <span
      ref={ref}
      aria-hidden
      className="mascot-bot mascot-shown"
      data-awake="true"
      data-mood={mood}
      data-testid={id}
    >
      <span className="mascot-breath">
        <span className="mascot-body" data-part="body">
          <Face mood={mood} />
        </span>
      </span>
    </span>
  );
}
