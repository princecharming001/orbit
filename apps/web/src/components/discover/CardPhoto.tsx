/**
 * The large photo on a Discover card. LinkedIn often gives a picture only 100 pixels wide, which would be a blur at
 * this size: that one is shown sharp and small in a circle, over a soft copy of itself that fills the space. Someone
 * without a photo gets the plain silhouette the Friends page has, never letters made up from the name.
 */
import { UserRound } from 'lucide-react';
import { useState } from 'react';
import { cx, usePersonPhoto } from '../../ui';

/** The narrowest picture that may fill a card's side, and the wider space at the top of a pick. */
const FILLS = 150;
const FILLS_LARGE = 190;

export function CardPhoto({
  src,
  id,
  large,
  className,
}: {
  src?: string;
  id?: string;
  /** the pick's wide photo, which has a name over its lower part */
  large?: boolean;
  className?: string;
}) {
  const { shown, tries, onError } = usePersonPhoto(id, src);
  const [size, setSize] = useState<{ src: string; width: number }>();
  const width = size && size.src === shown ? size.width : undefined;
  const small = width !== undefined && width < (large ? FILLS_LARGE : FILLS);
  return (
    <span className={cx('relative block overflow-hidden bg-canvas-2', className)} aria-hidden>
      {shown ? (
        <>
          <img
            key={`${shown}-${tries}`}
            src={shown}
            alt=""
            referrerPolicy="no-referrer"
            loading="lazy"
            onLoad={(e) => setSize({ src: shown, width: e.currentTarget.naturalWidth })}
            onError={onError}
            className={cx(
              'absolute inset-0 w-full h-full object-cover object-[50%_22%] transition-opacity duration-200',
              width === undefined && 'opacity-0',
              small && 'scale-150 blur-2xl brightness-90',
            )}
          />
          {small && (
            <img
              src={shown}
              alt=""
              referrerPolicy="no-referrer"
              className={cx(
                'absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full object-cover ring-2 ring-white/70',
                large ? 'top-[38%] w-[104px] h-[104px]' : 'top-1/2 w-[72%] max-w-[92px] aspect-square',
              )}
              data-testid="card-photo-small"
            />
          )}
        </>
      ) : (
        <span
          className={cx(
            'absolute inset-0 flex justify-center',
            // under a pick's name the lower part is dark, so its silhouette stands above that on a deeper ground
            large
              ? 'items-start pt-[14%] bg-[linear-gradient(180deg,#d3cec6,#a49e94)] text-white/75'
              : 'items-end bg-[linear-gradient(180deg,#f3f2ef,#ebe9e5)] text-[#d6d2cb]',
          )}
          data-testid="card-no-photo"
        >
          <UserRound className={large ? 'w-2/5 h-2/5' : 'w-3/5 h-3/5 translate-y-[10%]'} strokeWidth={1} />
        </span>
      )}
    </span>
  );
}
