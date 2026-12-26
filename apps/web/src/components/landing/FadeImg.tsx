import { type ImgHTMLAttributes, useCallback, useState } from 'react';
import { cx } from '../../ui';

/** A picture that fades in over its grey ground once it has arrived, `wait` ms after the ones before it. */
export function FadeImg({
  wait = 0,
  className,
  style,
  ...img
}: ImgHTMLAttributes<HTMLImageElement> & { wait?: number }) {
  const [ready, setReady] = useState(false);
  // one that is in the cache can be done before React listens for it
  const ref = useCallback((el: HTMLImageElement | null) => {
    if (el?.complete) setReady(true);
  }, []);
  return (
    <img
      alt=""
      {...img}
      ref={ref}
      onLoad={() => setReady(true)}
      onError={() => setReady(true)}
      className={cx(
        'transition-[opacity,scale] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
        ready ? 'opacity-100' : 'opacity-0',
        className,
      )}
      style={{ ...style, transitionDelay: wait ? `${wait}ms, 0ms` : undefined }}
    />
  );
}
