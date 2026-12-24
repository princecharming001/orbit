/**
 * A part of the app that is downloaded after the first page (the search, the watchers, what opens over a page), asked
 * for so that a connection that drops never breaks the page it belongs to. With no connection it waits for one. A
 * download that failed is tried again a few times; until it is here, its place stays empty. `part` names its file, so
 * one kept on this device (keepFiles.ts) opens without a connection.
 *
 * (A file a deploy replaced loads the new version, as for the pages: main.tsx. The handler there leaves the import
 * answering with nothing, which is why "nothing" counts as failed here.)
 */
import { whenOnline } from '../state/useOnline';

const TRIES = 5;

export function arrives<T>(load: () => Promise<T>, part?: string, waitMs = 1500): () => Promise<T> {
  const get = whenOnline(load, part);
  return async () => {
    for (let i = 1; ; i++) {
      const got = await get().catch((e) => {
        if (i >= TRIES) console.error('[orbit] a part of the page did not download', e);
        return undefined;
      });
      if (got) return got;
      if (i >= TRIES) return new Promise<T>(() => undefined);
      await new Promise((r) => setTimeout(r, waitMs * i));
    }
  };
}
