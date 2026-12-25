import { cx } from './index';

/**
 * Folded to nothing or opened, with a smooth height and fade. For a wrapper with one child that hides what does not
 * fit (`overflow-hidden`); give the wrapper `inert` while it is folded.
 */
export const fold = (open: boolean) =>
  cx(
    'grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none',
    open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
  );
