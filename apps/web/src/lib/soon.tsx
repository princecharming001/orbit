import { type ComponentProps, type ComponentType, useEffect, useState } from 'react';

/**
 * A component whose code is downloaded when it is first shown, like React's `lazy`, but on screen the moment the code
 * is here. `lazy` works through Suspense, and React holds what comes after a Suspense placeholder back until 300 ms
 * after the placeholder was drawn: the first page of every opening was ready and waited out the rest of that time.
 *
 * `Waiting` is what shows meanwhile (nothing, when left out). A download that failed is thrown to the page's own error
 * boundary, and is asked for again the next time the component is shown.
 */
// biome-ignore lint/suspicious/noExplicitAny: the same bound React's own `lazy` puts on a component
export function soon<C extends ComponentType<any>>(
  load: () => Promise<{ default: C }>,
  Waiting?: ComponentType,
): ComponentType<ComponentProps<C>> {
  let Here: C | undefined;
  let coming: Promise<void> | undefined;
  const get = () => {
    coming ??= load().then(
      (m) => {
        Here = m.default;
      },
      (e) => {
        coming = undefined;
        throw e;
      },
    );
    return coming;
  };
  return function Soon(props: ComponentProps<C>) {
    const [, look] = useState(0);
    const [failed, setFailed] = useState<{ error: unknown }>();
    // asked for while drawing, so the download does not wait for the placeholder to be on screen
    const came = Here || failed ? undefined : get();
    came?.catch(() => undefined);
    useEffect(() => {
      if (!came) return;
      let shown = true;
      came.then(
        () => shown && look((n) => n + 1),
        (error) => shown && setFailed({ error }),
      );
      return () => {
        shown = false;
      };
    }, [came]);
    if (failed) throw failed.error;
    // biome-ignore lint/suspicious/noExplicitAny: the props are the component's own
    const Now = Here as ComponentType<any> | undefined;
    return Now ? <Now {...props} /> : Waiting ? <Waiting /> : null;
  };
}
