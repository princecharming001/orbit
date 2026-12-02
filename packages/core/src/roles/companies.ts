/**
 * Plan 48: companies with careers sites of their own, which no job board Orbit reads carries (Google, Apple, Meta,
 * Amazon, Microsoft and the like). The Roles search box knows these as companies whatever the student's network says,
 * and the server finds their current postings with a web search kept to their own sites (`domains`), taking only a
 * posting's own page (`posting`), never a search page or a landing page. A company here whose board Orbit can read
 * says so (`board`), and that board is read instead.
 */
import type { BoardService } from './types';

export interface CareersSite {
  name: string;
  /** the sites its postings are on */
  domains: string[];
  /** a posting's own page on those sites */
  posting: RegExp;
  /** a public board Orbit reads for it, when it has one */
  board?: { service: BoardService; token: string };
}

export const OWN_CAREERS: Record<string, CareersSite> = {
  google: {
    name: 'Google',
    domains: ['google.com'],
    posting: /google\.com\/about\/careers\/applications\/jobs\/results\/\d+/i,
  },
  apple: { name: 'Apple', domains: ['jobs.apple.com'], posting: /jobs\.apple\.com\/[a-z-]+\/details\/\d+/i },
  meta: {
    name: 'Meta',
    domains: ['metacareers.com'],
    posting: /metacareers\.com\/(?:v2\/)?(?:jobs|profile\/job_details)\/\d+/i,
  },
  amazon: { name: 'Amazon', domains: ['amazon.jobs'], posting: /amazon\.jobs\/(?:[a-z-]+\/)?jobs\/\d+/i },
  microsoft: {
    name: 'Microsoft',
    domains: ['jobs.careers.microsoft.com', 'careers.microsoft.com', 'apply.careers.microsoft.com'],
    posting: /careers\.microsoft\.com\/.*(?:job|jobs)\/\d{5,}/i,
  },
  netflix: {
    name: 'Netflix',
    domains: ['explore.jobs.netflix.net', 'jobs.netflix.com'],
    posting: /(?:explore\.jobs\.netflix\.net\/careers\/job\/\d+|jobs\.netflix\.com\/jobs\/\d+)/i,
  },
  tesla: {
    name: 'Tesla',
    domains: ['tesla.com'],
    posting: /tesla\.com\/(?:[a-z_-]+\/)?careers\/search\/job\/[\w-]+/i,
  },
  uber: { name: 'Uber', domains: ['uber.com'], posting: /uber\.com\/(?:[a-z-]+\/)*careers\/list\/\d+/i },
  ibm: { name: 'IBM', domains: ['careers.ibm.com'], posting: /careers\.ibm\.com\/(?:[a-z-]+\/)*job\/\d+/i },
  oracle: { name: 'Oracle', domains: ['careers.oracle.com'], posting: /careers\.oracle\.com\/.*\/job\/\d+/i },
  'goldman sachs': {
    name: 'Goldman Sachs',
    domains: ['higher.gs.com'],
    posting: /higher\.gs\.com\/roles\/\d+/i,
  },
  bloomberg: {
    name: 'Bloomberg',
    domains: ['bloomberg.avature.net'],
    posting: /bloomberg\.avature\.net\/careers\/JobDetail\/[\w-]+\/\d+/i,
  },
  nvidia: {
    name: 'NVIDIA',
    domains: ['nvidia.wd5.myworkdayjobs.com'],
    posting: /nvidia\.wd5\.myworkdayjobs\.com\/.*\/job\//i,
    board: { service: 'workday', token: 'nvidia.wd5.myworkdayjobs.com/nvidia/NVIDIAExternalCareerSite' },
  },
};

/** Other names the same companies go by. */
const ALIASES: Record<string, string> = {
  alphabet: 'google',
  'google llc': 'google',
  facebook: 'meta',
  'meta platforms': 'meta',
  instagram: 'meta',
  aws: 'amazon',
  'amazon web services': 'amazon',
  goldman: 'goldman sachs',
  gs: 'goldman sachs',
};

/** The careers site of a company by its name or key, when it is one of these. */
export function ownCareers(name: string): (CareersSite & { key: string }) | undefined {
  const k = name
    .trim()
    .toLowerCase()
    .replace(/[.,]|\b(inc|llc|corp|corporation|company|co)\b\.?/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const key = OWN_CAREERS[k] ? k : ALIASES[k];
  return key ? { ...OWN_CAREERS[key]!, key } : undefined;
}

// own keys only: a word like "constructor" or "toString" typed in the search box must not find a built-in
Object.setPrototypeOf(OWN_CAREERS, null);
Object.setPrototypeOf(ALIASES, null);
