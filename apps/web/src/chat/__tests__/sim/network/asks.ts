/**
 * What students with small networks ask, as the flat `search_network` input the chat model would send: each part of
 * the sentence in its own field, by the tool's own descriptions, and the sentence itself in `ask`.
 *
 * The first thirteen are the ones the small-networks plan is measured on, in its order. The rest are other asks a
 * student with a few hundred people types.
 */
import type { FlatSearch } from '../../../tools/search';

export interface Ask {
  id: string;
  /** what the student typed */
  said: string;
  input: FlatSearch;
  /** reach: new people would be welcome. lookup: "who do I know", about the student's own people */
  about: 'reach' | 'lookup';
  /** one of the thirteen in the plan */
  plan?: true;
}

const ask = (
  id: string,
  about: Ask['about'],
  said: string,
  filters: Omit<FlatSearch, 'ask'>,
  plan?: true,
): Ask => ({ id, said, about, input: { ask: said, ...filters }, ...(plan ? { plan } : {}) });

/** The asks for a student at `school`. */
export function makeAsks({ school }: { school: string }): Ask[] {
  return [
    ask('ai', 'reach', 'find me people in AI', { industries: ['AI'] }, true),
    ask('swe', 'reach', 'software engineers', { roles: ['software engineers'] }, true),
    ask('eng-sf', 'reach', 'engineers in SF', { roles: ['engineers'], places: ['SF'] }, true),
    ask('data-sci', 'reach', 'data scientists', { roles: ['data scientists'] }, true),
    ask('founders', 'reach', 'founders', { roles: ['founders'] }, true),
    ask(
      'eng-bigtech',
      'reach',
      'engineers at big tech',
      { roles: ['engineers'], companyKinds: ['big_tech'] },
      true,
    ),
    ask('recruiters', 'reach', 'recruiters', { roles: ['recruiters'] }, true),
    ask(
      'founders-startup',
      'reach',
      'founders at startups',
      { roles: ['founders'], companyKinds: ['startup'] },
      true,
    ),
    ask(
      'mix-startup',
      'reach',
      'founders, engineers or data scientists at startups',
      { roles: ['founders', 'engineers', 'data scientists'], companyKinds: ['startup'] },
      true,
    ),
    ask('people-startup', 'reach', 'people at startups', { companyKinds: ['startup'] }, true),
    ask('investors', 'reach', 'investors', { roles: ['investors'] }, true),
    ask('at-google', 'lookup', 'people at Google', { companies: ['Google'] }, true),
    ask('pms', 'reach', 'product managers', { roles: ['product managers'] }, true),

    ask('know-amazon', 'lookup', 'who do I know at Amazon', { companies: ['Amazon'] }),
    ask('alumni-google', 'reach', 'alumni of my school at Google', {
      companies: ['Google'],
      alumOfMySchool: true,
    }),
    ask('went-to-school', 'lookup', `people who went to ${school}`, { schools: [school] }),
    ask('recruiters-amazon', 'reach', 'recruiters at Amazon', {
      roles: ['recruiters'],
      companies: ['Amazon'],
    }),
    ask('founders-sf', 'reach', 'founders in SF', { roles: ['founders'], places: ['SF'] }),
    ask('pms-startup', 'reach', 'product managers at startups', {
      roles: ['product managers'],
      companyKinds: ['startup'],
    }),
    ask('vc', 'reach', 'people in venture capital', { companyKinds: ['vc_firm'] }),
    ask('mle', 'reach', 'machine learning engineers', { roles: ['machine learning engineers'] }),
    ask('designers', 'reach', 'designers', { roles: ['designers'] }),
    ask('yc', 'reach', 'people at YC companies', { yc: [] }),
    ask('consulting', 'lookup', 'do I know someone in consulting', { roles: ['consultants'] }),
    ask('interns-google', 'reach', 'interns at Google', { roles: ['interns'], companies: ['Google'] }),
    ask('hiring', 'reach', 'anyone who is hiring', { criteria: ['Is hiring right now'] }),
  ];
}
