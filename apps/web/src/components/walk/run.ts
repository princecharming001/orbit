/** Waiting for the page, for the walkthroughs that go through it by themselves. */
export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** True once `ok` is; false when it took too long or `live` is over. */
export async function until(ok: () => unknown, live: () => boolean, ms = 8000): Promise<boolean> {
  const began = performance.now();
  while (live()) {
    if (ok()) return true;
    if (performance.now() - began > ms) return false;
    await wait(50);
  }
  return false;
}

/** The thing `on` finds, once it is there and has stopped moving. */
export async function settled(
  on: () => HTMLElement | undefined,
  live: () => boolean,
  ms = 5000,
): Promise<HTMLElement | undefined> {
  let el: HTMLElement | undefined;
  let last = '';
  let still = 0;
  await until(
    () => {
      el = on();
      const r = el?.getBoundingClientRect();
      const now = r
        ? `${Math.round(r.x)} ${Math.round(r.y)} ${Math.round(r.width)} ${Math.round(r.height)}`
        : '';
      still = now && now === last ? still + 1 : 0;
      last = now;
      return still >= 4;
    },
    live,
    ms,
  );
  return el;
}

/** The chat at its start, with nothing asked yet. */
export const newChat = () =>
  document.querySelector<HTMLElement>('[data-tour="new-chat"], [data-testid="mobile-new-chat"]')?.click();
