/**
 * Remembered answers for functions that read one text and always say the same about it (a company's key, a title's
 * words). Ranking a whole network asks the same few thousand titles and companies tens of thousands of times, which
 * was most of the time a page stood still for.
 *
 * Bounded: when `max` answers are held, the older half goes the next time round (two maps, the full one becomes the
 * spare), so nothing grows for ever and what is used often stays.
 */
export function remembered<T>(fn: (text: string) => T, max = 12_000): (text: string) => T {
  let now = new Map<string, T>();
  let before = new Map<string, T>();
  return (text) => {
    let v = now.get(text);
    if (v !== undefined) return v;
    v = before.get(text);
    if (v === undefined) v = fn(text);
    if (now.size >= max) {
      before = now;
      now = new Map();
    }
    now.set(text, v);
    return v;
  };
}

/**
 * One Intl formatter per set of options: making one costs a hundred times what using it does, and the date helpers are
 * called for every person in a network. A zone the browser does not know still throws, each time it is asked for.
 */
const formats = new Map<string, Intl.DateTimeFormat>();
export function dateFormat(
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  // without a zone the formatter keeps the zone the device had when it was made: the device's zone is part of the key
  const key = `${locale ?? ''}|${options.timeZone ? '' : new Date().getTimezoneOffset()}|${JSON.stringify(options)}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, options);
    if (formats.size > 200) formats.clear();
    formats.set(key, f);
  }
  return f;
}

/** `toLocaleString` with these options, without making the formatter again for every date in a list. */
export function dateText(d: Date, locale: string | undefined, options: Intl.DateTimeFormatOptions): string {
  return Number.isNaN(d.getTime()) ? String(d) : dateFormat(locale, options).format(d);
}
