/**
 * The skills a posting names, found without a model: one pass over its text for every skill Orbit knows by name.
 *
 * The names are `skills.ts`'s own table (Python, SQL, Figma, ...) and a wider list below of tools and bodies of
 * knowledge across the fields students apply to (finance, design, marketing, biology, hardware, operations). The list
 * was written by hand for Orbit; it is not taken from ESCO or O*NET. Either taxonomy could be loaded into it later
 * (both are free to use with attribution): add its preferred labels as names and its alternative labels as spellings.
 *
 * Matching is `skills.ts`'s rule: whole words only ("Java" is not in "JavaScript"), and the one and two letter names
 * (C, R, Go) count only with their capital letter. In a posting those three are also everyday words ("Series C",
 * "Go to market"), so there they count only where they stand in a list of skills.
 */
import { canonicalSkill, impliedSkillKeys, knownSkillSpellings } from './skills';

/** key → the ways it is written, beyond skills.ts. Keys are lowercase; the first spelling is how it is shown. */
const MORE: Record<string, string[]> = {
  // software and data
  elixir: ['Elixir'],
  haskell: ['Haskell'],
  perl: ['Perl'],
  dart: ['Dart'],
  flutter: ['Flutter'],
  svelte: ['Svelte', 'SvelteKit'],
  express: ['Express.js', 'ExpressJS'],
  'tailwind css': ['Tailwind', 'Tailwind CSS', 'TailwindCSS'],
  webpack: ['Webpack'],
  jquery: ['jQuery'],
  '.net': ['.NET', 'ASP.NET', 'dotnet'],
  laravel: ['Laravel'],
  grpc: ['gRPC'],
  websockets: ['WebSockets', 'WebSocket'],
  microservices: ['Microservices', 'microservice architecture'],
  'distributed systems': ['Distributed systems'],
  'data structures': ['Data structures'],
  algorithms: ['Algorithms'],
  'object-oriented programming': ['Object-oriented programming', 'OOP', 'object oriented programming'],
  'operating systems': ['Operating systems'],
  'computer networks': ['Computer networks', 'networking protocols', 'TCP/IP'],
  'unit testing': ['Unit testing', 'unit tests', 'test-driven development', 'TDD'],
  selenium: ['Selenium'],
  cypress: ['Cypress'],
  playwright: ['Playwright'],
  jest: ['Jest'],
  pytest: ['pytest'],
  junit: ['JUnit'],
  jenkins: ['Jenkins'],
  'github actions': ['GitHub Actions'],
  ansible: ['Ansible'],
  prometheus: ['Prometheus'],
  grafana: ['Grafana'],
  datadog: ['Datadog'],
  splunk: ['Splunk'],
  elasticsearch: ['Elasticsearch', 'Elastic Search', 'OpenSearch'],
  rabbitmq: ['RabbitMQ'],
  cassandra: ['Cassandra'],
  dynamodb: ['DynamoDB'],
  sqlite: ['SQLite'],
  'sql server': ['SQL Server', 'MSSQL', 'T-SQL'],
  oracle: ['Oracle Database', 'Oracle SQL', 'PL/SQL'],
  bigquery: ['BigQuery'],
  redshift: ['Redshift'],
  databricks: ['Databricks'],
  looker: ['Looker', 'LookML'],
  jupyter: ['Jupyter', 'Jupyter notebooks'],
  matplotlib: ['Matplotlib'],
  xgboost: ['XGBoost'],
  keras: ['Keras'],
  'hugging face': ['Hugging Face', 'HuggingFace', 'transformers library'],
  langchain: ['LangChain'],
  opencv: ['OpenCV'],
  cuda: ['CUDA'],
  mlops: ['MLOps'],
  'reinforcement learning': ['Reinforcement learning'],
  'recommender systems': ['Recommender systems', 'recommendation systems'],
  'time series': ['Time series', 'time-series analysis', 'forecasting models'],
  'regression analysis': ['Regression analysis', 'linear regression', 'logistic regression'],
  'causal inference': ['Causal inference'],
  'experiment design': ['Experiment design', 'experimental design', 'design of experiments'],
  etl: ['ETL', 'ELT', 'data pipelines'],
  'data modeling': ['Data modeling', 'data modelling', 'dimensional modeling'],
  'data warehousing': ['Data warehousing', 'data warehouse'],
  'data engineering': ['Data engineering'],
  'data science': ['Data science'],
  'business intelligence': ['Business intelligence'],
  'prompt engineering': ['Prompt engineering'],
  cybersecurity: ['Cybersecurity', 'cyber security', 'information security', 'infosec'],
  'penetration testing': ['Penetration testing', 'pen testing'],
  blockchain: ['Blockchain', 'smart contracts'],
  ios: ['iOS'],
  android: ['Android'],
  swiftui: ['SwiftUI'],
  firebase: ['Firebase'],
  supabase: ['Supabase'],
  agile: ['Agile', 'Scrum', 'Kanban'],
  // hardware and engineering
  fpga: ['FPGA', 'FPGAs'],
  systemverilog: ['SystemVerilog'],
  'pcb design': ['PCB design', 'PCB layout', 'Altium', 'KiCad'],
  'circuit design': ['Circuit design', 'analog design', 'digital design'],
  microcontrollers: ['Microcontrollers', 'Arduino', 'STM32', 'Raspberry Pi'],
  rtos: ['RTOS', 'FreeRTOS'],
  firmware: ['Firmware'],
  robotics: ['Robotics'],
  ros: ['ROS', 'ROS2', 'Robot Operating System'],
  'control systems': ['Control systems', 'controls engineering'],
  'signal processing': ['Signal processing', 'DSP'],
  simulink: ['Simulink'],
  ansys: ['ANSYS'],
  'finite element analysis': ['Finite element analysis', 'FEA'],
  cfd: ['CFD', 'computational fluid dynamics'],
  'gd&t': ['GD&T'],
  catia: ['CATIA'],
  creo: ['Creo'],
  'fusion 360': ['Fusion 360'],
  nx: ['Siemens NX'],
  '3d printing': ['3D printing', 'additive manufacturing'],
  'lean manufacturing': ['Lean manufacturing', 'Six Sigma', 'lean six sigma'],
  plc: ['PLC', 'PLCs', 'PLC programming'],
  revit: ['Revit'],
  gis: ['GIS', 'ArcGIS', 'QGIS'],
  // finance and accounting
  valuation: ['Valuation', 'valuation models', 'company valuation'],
  'lbo modeling': ['LBO', 'LBO modeling', 'leveraged buyout'],
  'm&a': ['M&A', 'mergers and acquisitions'],
  'financial analysis': ['Financial analysis', 'financial statement analysis'],
  'financial statements': ['Financial statements', 'three-statement model', '3-statement model'],
  accounting: ['Accounting', 'GAAP', 'IFRS'],
  bookkeeping: ['Bookkeeping', 'accounts payable', 'accounts receivable'],
  'fp&a': ['FP&A', 'financial planning and analysis'],
  budgeting: ['Budgeting', 'forecasting and budgeting'],
  'bloomberg terminal': ['Bloomberg Terminal'],
  'capital iq': ['Capital IQ', 'CapIQ', 'S&P Capital IQ'],
  factset: ['FactSet'],
  pitchbook: ['PitchBook'],
  quickbooks: ['QuickBooks'],
  netsuite: ['NetSuite'],
  sap: ['SAP'],
  workday: ['Workday'],
  'equity research': ['Equity research'],
  'fixed income': ['Fixed income'],
  derivatives: ['Derivatives', 'options pricing'],
  'portfolio management': ['Portfolio management'],
  'risk management': ['Risk management', 'risk analysis'],
  'due diligence': ['Due diligence'],
  underwriting: ['Underwriting'],
  auditing: ['Auditing', 'internal audit', 'external audit'],
  tax: ['Tax preparation', 'tax accounting', 'tax compliance'],
  vba: ['VBA', 'Excel macros'],
  'pivot tables': ['Pivot tables', 'VLOOKUP', 'XLOOKUP'],
  // consulting, operations, product
  'market research': ['Market research', 'market sizing', 'competitive analysis'],
  'project management': ['Project management', 'program management'],
  'process improvement': ['Process improvement', 'process optimization'],
  'supply chain': ['Supply chain', 'logistics', 'supply chain management'],
  procurement: ['Procurement', 'sourcing and procurement'],
  'inventory management': ['Inventory management'],
  'business analysis': ['Business analysis', 'requirements gathering'],
  'stakeholder management': ['Stakeholder management'],
  'product strategy': ['Product strategy', 'product roadmap', 'roadmapping'],
  'product analytics': ['Product analytics', 'Amplitude', 'Mixpanel'],
  'user stories': ['User stories', 'product requirements', 'PRD', 'PRDs'],
  'go-to-market': ['Go-to-market', 'GTM strategy'],
  asana: ['Asana'],
  notion: ['Notion'],
  confluence: ['Confluence'],
  airtable: ['Airtable'],
  zapier: ['Zapier'],
  // design and content
  'adobe xd': ['Adobe XD'],
  indesign: ['InDesign'],
  'after effects': ['After Effects'],
  'premiere pro': ['Premiere Pro', 'Adobe Premiere'],
  'final cut pro': ['Final Cut Pro'],
  canva: ['Canva'],
  framer: ['Framer'],
  webflow: ['Webflow'],
  blender: ['Blender'],
  'interaction design': ['Interaction design'],
  'visual design': ['Visual design', 'graphic design'],
  'design systems': ['Design systems', 'design system'],
  wireframing: ['Wireframing', 'wireframes'],
  prototyping: ['Prototyping', 'prototypes'],
  'usability testing': ['Usability testing', 'user testing'],
  'information architecture': ['Information architecture'],
  typography: ['Typography'],
  'motion design': ['Motion design', 'motion graphics', 'animation'],
  'video editing': ['Video editing'],
  photography: ['Photography'],
  copywriting: ['Copywriting'],
  'technical writing': ['Technical writing'],
  'content strategy': ['Content strategy', 'content marketing'],
  // marketing and sales
  seo: ['SEO', 'search engine optimization'],
  sem: ['SEM', 'paid search', 'Google Ads', 'AdWords'],
  'google analytics': ['Google Analytics', 'GA4'],
  'social media marketing': ['Social media marketing', 'social media management', 'paid social'],
  'email marketing': ['Email marketing', 'Mailchimp', 'Klaviyo'],
  'marketing automation': ['Marketing automation', 'Marketo', 'Pardot'],
  hubspot: ['HubSpot'],
  crm: ['CRM'],
  'lead generation': ['Lead generation', 'prospecting', 'cold calling'],
  'account management': ['Account management'],
  'public relations': ['Public relations', 'media relations'],
  'brand strategy': ['Brand strategy', 'brand management'],
  'event planning': ['Event planning', 'event management'],
  'customer support': ['Customer support', 'customer service', 'Zendesk', 'Intercom'],
  // science and health
  pcr: ['PCR', 'qPCR'],
  'cell culture': ['Cell culture', 'tissue culture'],
  crispr: ['CRISPR'],
  'western blot': ['Western blot', 'western blotting'],
  'flow cytometry': ['Flow cytometry'],
  elisa: ['ELISA'],
  hplc: ['HPLC'],
  'mass spectrometry': ['Mass spectrometry', 'LC-MS'],
  microscopy: ['Microscopy'],
  bioinformatics: ['Bioinformatics', 'computational biology'],
  'molecular biology': ['Molecular biology', 'molecular cloning'],
  'clinical research': ['Clinical research', 'clinical trials'],
  'good laboratory practice': ['GLP', 'GMP', 'good laboratory practice'],
  'next-generation sequencing': ['Next-generation sequencing', 'NGS', 'RNA-seq'],
  'literature review': ['Literature review', 'literature reviews'],
  'grant writing': ['Grant writing'],
  // people, law, policy
  recruiting: ['Recruiting', 'talent acquisition', 'sourcing candidates'],
  'legal research': ['Legal research', 'Westlaw', 'LexisNexis'],
  'contract review': ['Contract review', 'contract drafting'],
  'policy analysis': ['Policy analysis'],
  'survey design': ['Survey design', 'Qualtrics', 'SurveyMonkey'],
  'qualitative research': ['Qualitative research', 'user interviews'],
  'quantitative research': ['Quantitative research', 'quantitative analysis'],
  'public speaking': ['Public speaking'],
  // languages people work in
  spanish: ['Spanish'],
  mandarin: ['Mandarin'],
  french: ['French'],
  german: ['German'],
  japanese: ['Japanese'],
  korean: ['Korean'],
  portuguese: ['Portuguese'],
  hindi: ['Hindi'],
  arabic: ['Arabic'],
};

const fold = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Names that are also everyday words in a posting ("Series C", "Go to market", "Spring 2027"): counted only in a list
 * of skills.
 */
const EVERYDAY = new Set(['C', 'R', 'Go', 'Spring', 'Sheets']);
/**
 * Names that are also plain words ("excel at", "a swift reply", "spark ideas"): they count only written with their
 * capital letter. A name written all in capitals (SQL, AWS, SAS, CAD) likewise counts only in capitals.
 */
const CAPITAL = new Set(
  [
    'Excel',
    'Swift',
    'Rust',
    'Ruby',
    'Scala',
    'Spark',
    'Flask',
    'Unity',
    'Unreal',
    'Notion',
    'Blender',
    'Sketch',
    'Sheets',
    'Spring',
    'Oracle',
    'Looker',
    'Canva',
    'Framer',
    'Jest',
    'Cypress',
    'Playwright',
    'Illustrator',
    'Workday',
  ].map((x) => x.toLowerCase()),
);

interface Vocabulary {
  /** folded spelling → key; a one or two letter name is kept by its own spelling, as `=Go` */
  keyOf: Map<string, string>;
  /** key → how it is shown */
  shown: Map<string, string>;
  /** folded spelling → the exact ways it must be written to count (a name in capitals, a name that is also a word) */
  exact: Map<string, string[]>;
  /** every spelling of several words cut short after each of its words: "natural", "natural language" */
  starts: Set<string>;
}

let vocabulary: Vocabulary | undefined;

function build(): Vocabulary {
  const keyOf = new Map<string, string>();
  const shown = new Map<string, string>();
  const exact = new Map<string, string[]>();
  const starts = new Set<string>();
  const add = (key: string, spellings: string[]) => {
    if (!shown.has(key)) shown.set(key, spellings[0] ?? key);
    for (const sp of spellings) {
      const s = sp.trim();
      if (!s) continue;
      const f = fold(s);
      // a short name keeps its capital letters ("Go", "R"), so it is kept by its own spelling, not folded
      if (/^[A-Za-z]{1,2}$/.test(s)) {
        if (!keyOf.has(`=${s}`)) keyOf.set(`=${s}`, key);
        continue;
      }
      if (keyOf.has(f)) continue;
      keyOf.set(f, key);
      const parts = f.split(' ');
      for (let n = 1; n < parts.length; n++) starts.add(parts.slice(0, n).join(' '));
      const caps = /^[A-Z0-9&+#./-]{2,}$/.test(s) && /[A-Z]/.test(s);
      if (caps) exact.set(f, [s]);
      else if (CAPITAL.has(f)) exact.set(f, [s, s.toUpperCase()]);
    }
  };
  for (const [key, spellings] of knownSkillSpellings()) add(key, spellings);
  for (const [key, spellings] of Object.entries(MORE)) add(canonicalSkill(key) || key, spellings);
  return { keyOf, shown, exact, starts };
}

const vocab = () => (vocabulary ??= build());

/** The key of a skill however it is written, the wider list included: "Postgres" → "postgresql", "CapIQ" → "capital iq". */
export function skillKey(name: string): string {
  const key = canonicalSkill(name);
  const v = vocab();
  return v.keyOf.get(fold(name)) ?? v.keyOf.get(`=${name.trim()}`) ?? v.keyOf.get(key) ?? key;
}

/** How a skill key is shown ("postgresql" → "PostgreSQL"); the key itself when Orbit does not know it. */
export function skillKeyName(key: string): string {
  return vocab().shown.get(key) ?? key;
}

/** One word of a line as written, and what stands around it. */
interface Word {
  /** the word itself, the marks around it taken off ("(Go," is "Go"), and in lower case */
  core: string;
  low: string;
  /** a comma, semicolon or slash follows it */
  comma: boolean;
  /** a stop, colon or closing bracket follows it */
  stop: boolean;
  /** an opening bracket or a slash comes before it */
  before: boolean;
}

const PLAIN = /^[A-Za-z0-9]+$/;

/** A line's words. "Python/R/SQL" and "Go,Rust" are their parts, each in a list; "CI/CD" and "A/B" stay whole. */
function wordsOf(line: string, v: Vocabulary): Word[] {
  const out: Word[] = [];
  for (const m of line.matchAll(/\S+/g)) {
    const raw = m[0];
    // most words have no mark around them and nothing to split
    if (PLAIN.test(raw)) {
      out.push({ core: raw, low: raw.toLowerCase(), comma: false, stop: false, before: false });
      continue;
    }
    const core = raw.replace(/^[("'“‘[{<*_-]+/, '').replace(/[)"'”’\]}>.,;:!?*_]+$/, '');
    if (!core) continue;
    const low = core.toLowerCase();
    if (/[/,|]/.test(core) && !v.keyOf.has(low) && !v.keyOf.has(`=${core}`)) {
      // "Python/R/SQL": each part a word of a list
      for (const part of core.split(/[/,|]+/).filter(Boolean))
        out.push({ core: part, low: part.toLowerCase(), comma: true, stop: false, before: true });
      continue;
    }
    out.push({
      core,
      low,
      comma: /[,;/][)"'”’\]]*$/.test(raw),
      stop: /[.!?:)\]][)"'”’\]]*$/.test(raw),
      before: /^[("'“‘]*[(/[]/.test(raw),
    });
  }
  return out;
}

/**
 * Whether a short everyday name stands in a list of skills: "Python, R and SQL", "C/C++", "(Go, Rust)", "written in
 * Go.", "the Go programming language". Never "Go to market", "Series C" or "a C-level sponsor".
 */
function inAList(words: Word[], i: number): boolean {
  const w = words[i]!;
  const prev = words[i - 1];
  const next = words[i + 1];
  if (/^series$/i.test(prev?.core ?? '')) return false;
  if (/^(?:programming|language|lang)/i.test(next?.core ?? '')) return true;
  if (w.comma || w.before || prev?.comma) return true;
  // "Python and R.", "Java, Kotlin or Go"; not "our Series C and Go to market"
  if (/^(?:and|or)$/i.test(prev?.core ?? '')) return w.stop || !next || !!words[i - 2]?.comma;
  if (/^(?:in|with|using)$/i.test(prev?.core ?? ''))
    return w.stop || !next || /^(?:and|or)$/i.test(next.core);
  return false;
}

/**
 * Every skill each line of a text names, in order: one pass over its words, the longest name first ("React Native"
 * is not also "React"). A skill that plainly includes another is itself only ("PostgreSQL" is not also "SQL").
 */
export function skillsByLine(text: string | undefined | null): { line: number; key: string }[] {
  const out: { line: number; key: string }[] = [];
  if (!text) return out;
  const v = vocab();
  const lines = text.split('\n');
  /** The key a name of `n` words from `i` has, as written there; undefined when it is not a skill there. */
  const keyAt = (words: Word[], i: number, n: number, low: string): string | undefined => {
    const first = words[i]!;
    if (n === 1 && first.core.length <= 2 && /^[A-Za-z]{1,2}$/.test(first.core)) {
      const k = v.keyOf.get(`=${first.core}`);
      return k && (!EVERYDAY.has(first.core) || inAList(words, i)) ? k : undefined;
    }
    let f = low;
    let key = v.keyOf.get(f);
    // a longer name may be written in the plural ("data pipelines", "three-statement models")
    if (!key && f.length >= 7 && f.endsWith('s')) {
      f = f.slice(0, -1);
      key = v.keyOf.get(f);
    }
    if (!key) return undefined;
    const exact = v.exact.get(f);
    if (exact || (n === 1 && EVERYDAY.has(first.core))) {
      const written =
        n === 1
          ? first.core
          : words
              .slice(i, i + n)
              .map((w) => w.core)
              .join(' ');
      if (exact && !exact.some((x) => written === x || written === `${x}s`)) return undefined;
      if (EVERYDAY.has(written) && !inAList(words, i)) return undefined;
    }
    return key;
  };
  for (let line = 0; line < lines.length; line++) {
    const words = wordsOf(lines[line]!, v);
    for (let i = 0; i < words.length; ) {
      // the longest name that starts here ("React Native" is not also "React"); a mark inside ends a name
      let low = words[i]!.low;
      let best = keyAt(words, i, 1, low);
      let took = best ? 1 : 0;
      for (let n = 2; i + n <= words.length && v.starts.has(low); n++) {
        const prev = words[i + n - 2]!;
        if (prev.comma || prev.stop) break;
        low = `${low} ${words[i + n - 1]!.low}`;
        const k = keyAt(words, i, n, low);
        if (k) {
          best = k;
          took = n;
        }
      }
      if (best) out.push({ line, key: best });
      else {
        // "Python-based", "SQL-heavy": the name before the hyphen, when it is a name of three letters or more
        const w = words[i]!.core;
        if (w.includes('-'))
          for (const part of w.split('-')) {
            if (part.length < 3) continue;
            const f = part.toLowerCase();
            const key = v.keyOf.get(f);
            const exact = v.exact.get(f);
            if (key && (!exact || exact.includes(part)) && !EVERYDAY.has(part)) out.push({ line, key });
          }
      }
      i += took || 1;
    }
  }
  return out;
}

/** Every skill the text names, by key, with how many times. */
export function skillsNamedIn(text: string | undefined | null): Map<string, number> {
  const out = new Map<string, number>();
  for (const { key } of skillsByLine(text)) out.set(key, (out.get(key) ?? 0) + 1);
  return out;
}

/** The keys a set of skill keys shows: themselves, and what each plainly includes ("postgresql" shows "sql"). */
export function withImplied(keys: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const k of keys) {
    out.add(k);
    for (const i of impliedSkillKeys(k)) out.add(skillKey(i));
  }
  return out;
}
