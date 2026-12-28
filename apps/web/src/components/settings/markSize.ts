/**
 * How `AppMark` draws itself inside a tile. The tile hands the drawing in, so the big logos load with the
 * Integrations page and not with every page that shows a small mark.
 */
import { createContext, type ReactNode } from 'react';

export const MarkAsTile = createContext<
  ((logo: string | undefined, children: ReactNode) => ReactNode) | null
>(null);
