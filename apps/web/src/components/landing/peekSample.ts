import type { PeekResponse } from '@orbit/core';
import { peekIn, peekTags, readPeek } from '@orbit/core/search';
import { PEEK_ROWS } from './peek';
import { routesTo, SAMPLE_PEOPLE } from './sampleNetwork';

const LIST = SAMPLE_PEOPLE.map((p) => ({
  p,
  tags: new Set(
    peekTags({ title: p.currentTitle, company: p.currentOrganizationRaw, school: p.school }),
  ) as ReadonlySet<string>,
}));

/** The same question asked of the page's made-up network, answered in the browser: what shows until there is a real one. */
export function peekSample(text: string): PeekResponse {
  const { exact, hits } = peekIn(LIST, readPeek(text));
  return {
    on: true,
    exact,
    total: hits.length,
    more: false,
    people: hits.slice(0, PEEK_ROWS).map(({ p }) => ({
      title: p.currentTitle!,
      company: p.currentOrganizationRaw!,
      domain: null,
      ways: Math.max(1, routesTo(p.id).length),
    })),
  };
}

/** The one person in the made-up network who fits a question best: who the map goes to for "designers at figma". */
export function sampleBest(text: string): string | undefined {
  const { exact, hits } = peekIn(LIST, readPeek(text));
  return exact ? hits[0]?.p.displayName : undefined;
}
