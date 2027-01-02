import type { ReactNode } from 'react';
import './mascot.css';

export const Words = ({ text, from = 0 }: { text: string; from?: number }) => (
  <>
    {text.split(' ').map((w, i) => (
      <span key={i} className="w" style={{ '--i': i + from } as React.CSSProperties}>
        {w}{' '}
      </span>
    ))}
  </>
);

/** One message of Orbi's: the glass and the words in it. Everywhere Orbi says something uses this, so it looks the same. */
export function Say({
  text,
  quote,
  face,
  acts,
  side,
  id,
}: {
  text: string;
  quote?: string;
  /** the photo of who it is about */
  face?: ReactNode;
  /** the buttons under it */
  acts?: ReactNode;
  /** which side of Orbi it is on, where nothing moves it (useMotion sets it otherwise) */
  side?: 'left';
  id: string;
}) {
  return (
    <div className="mascot-glass mascot-say" data-face={!!face} data-side={side} data-testid={id}>
      {face}
      <span className="words">
        <Words text={text} />
        {quote && (
          <span className="quote">
            <Words text={quote} from={text.split(' ').length} />
          </span>
        )}
      </span>
      {acts && <span className="acts">{acts}</span>}
    </div>
  );
}
