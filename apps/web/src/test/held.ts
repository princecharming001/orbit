import { setOrbitApiFetchForTests } from '../integrations/orbitApi';
import type { FakeOrbitApi } from './fakeOrbitApi';

/**
 * The fake server with every answer held back until `release()`: what a page shows before the server has answered is
 * then only what it kept. `asked()` is the routes that are waiting or were let through since the hold began.
 */
export function holdAnswers(api: FakeOrbitApi): { release: () => void; asked: () => string[] } {
  let open!: () => void;
  const gate = new Promise<void>((r) => {
    open = r;
  });
  const asked: string[] = [];
  setOrbitApiFetchForTests(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    asked.push(new URL(url).pathname.replace(new URL(api.base).pathname, ''));
    await gate;
    return api.fetch(input, init);
  });
  return {
    release: () => {
      open();
      setOrbitApiFetchForTests(api.fetch);
    },
    asked: () => [...asked],
  };
}
