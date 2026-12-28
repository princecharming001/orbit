/**
 * The large photo on a Discover card and a person's page: it always fills its space. LinkedIn's lists often give a
 * picture only 100 pixels wide, so one that is too small here is reported (engine/photoSignals photoSmall) and the
 * photo queue brings the larger one. Someone without a photo gets the plain silhouette the Friends page has, never
 * letters made up from the name.
 */
import { UserRound } from 'lucide-react';
import { useState } from 'react';
import { photoSmall } from '../../engine/photoSignals';
import { cx, usePersonPhoto } from '../../ui';

/** Whether a picture has to be stretched past its own size to fill its space: it looks blurry there. */
export function tooSmall(img: {
  naturalWidth: number;
  naturalHeight: number;
  clientWidth: number;
  clientHeight: number;
}) {
  if (!img.naturalWidth || !img.naturalHeight) return false;
  return Math.max(img.clientWidth / img.naturalWidth, img.clientHeight / img.naturalHeight) > 1;
}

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
  const [loaded, setLoaded] = useState<string>();
  return (
    <span className={cx('relative block overflow-hidden bg-canvas-2', className)} aria-hidden>
      {shown ? (
        <img
          key={`${shown}-${tries}`}
          src={shown}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          onLoad={(e) => {
            setLoaded(shown);
            if (id && tooSmall(e.currentTarget)) photoSmall(id, shown);
          }}
          onError={onError}
          className={cx(
            'absolute inset-0 w-full h-full object-cover object-[50%_22%] transition-opacity duration-200',
            loaded !== shown && 'opacity-0',
          )}
          data-testid="card-photo"
        />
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
