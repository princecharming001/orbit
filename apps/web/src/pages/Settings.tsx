import type { OwnWordsKey, Resume, TargetCompany, User, RecruitingGoals as UserGoals } from '@orbit/core';
import {
  currentJobInput,
  OWN_WORDS_MAX,
  OWN_WORDS_QUESTIONS,
  ownWordsOf,
  parseCurrentJob,
  yearLabel,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Blocks,
  Check,
  ChevronDown,
  FileText,
  Link2,
  type LucideIcon,
  PenLine,
  ShieldCheck,
  Target,
  Telescope,
  Upload,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Navigate, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { settingById } from '../chat/settingsMap';
import { AccountSection, ResumeProfileOffer } from '../components/account/AccountSettings';
import { SettingsBackLink } from '../components/BackLink';
import { MeetingLinkRow, MeetRow, ZoomRow } from '../components/CallAppRows';
import { keepLinkedInPick, linkedInCompanySuggestions } from '../components/CompanyChooser';
import { CompanyLogo } from '../components/CompanyLogo';
import { LinkedInLiveCard } from '../components/ConnectorCards';
import { AppMark, IntegrationRow, RowStatus } from '../components/IntegrationRow';
import { openMorningBrief } from '../components/MorningBrief';
import { BookingLinkRow, CalcomRow, CalendlyRow, FathomRow, MeetingAppRow } from '../components/NotesAppRows';
import { ResumeFacetList } from '../components/ResumeFacets';
import { INSTAGRAM_PRIVACY, InstagramRow, X_PRIVACY, XRow } from '../components/SocialRows';
import {
  ConnectorPanels,
  ConnectorRow,
  PanelBody,
  PanelRow,
  PanelSection,
  TextAction,
  useConnectorPanel,
  useConnectorReport,
  useConnectorReports,
} from '../components/settings/Connector';
import {
  CardFields,
  FLAT_ROWS,
  SectionHead,
  SettingsCard,
  SettingsHeader,
  SettingsRow,
  SettingsStack,
} from '../components/settings/kit';
import { OutreachCoach } from '../components/settings/OutreachCoach';
import { PhoneSetting } from '../components/settings/PhoneSetting';
import { TextsRow, textsPrivacyLine, useTextsOffered } from '../components/TextsRow';
import { useWeeklyLimits, WeeklyTargetSlider } from '../components/WeeklyTargetSlider';
import { suggestCompanies } from '../data/companies';
import {
  cycleOptions,
  INDUSTRY_OPTIONS,
  LOCATION_OPTIONS,
  listField,
  MAJOR_OPTIONS,
  ROLE_OPTIONS,
  suggestFrom,
} from '../data/options';
import { schoolDomainFor, suggestSchools } from '../data/schools';
import { db, type IntegrationAccount } from '../db/schema';
import { deleteAllData, exportAllData, exportFilename } from '../engine/account';
import { type Allowance, readAllowance, researchSpend } from '../engine/deepResearch';
import { demoResetPrompt, loadDemo } from '../engine/demo';
import { connectAndSyncGoogle, disconnectGoogleAccount, markGoogleNeedsReauth } from '../engine/integrations';
import { setMorningBrief } from '../engine/morning';
import { saveOwnWords } from '../engine/ownWords';
import { saveResume } from '../engine/resume';
import {
  googleSignedOut,
  googleStatus,
  pullNow,
  refreshSyncStatus,
  subscribeSyncStatus,
  syncStatusNow,
} from '../engine/serverSync';
import {
  LIMIT_RANGES,
  removeTargetCompany,
  restoreTargetCompany,
  saveGoals,
  setReadReplyTone,
  setSchedulingLink,
  splitList,
  updateLimits,
  updateProfile,
} from '../engine/settings';
import { useSocialOffered } from '../engine/social';
import { addTargetCompanies } from '../engine/targets';
import { tickDemoWarmUps } from '../engine/warmupAuto';
import { fmtFailureTime } from '../integrations/anthropic';
import { usesMockConnectors } from '../integrations/connectorsMock';
import { currentGoogleToken, googleClientId } from '../integrations/google';
import { isAccountMode, isServerUser, startGoogleSignIn } from '../integrations/orbitApi';
import {
  dailyLlmCaps,
  envGoogleClientId,
  readPrefs,
  subscribePrefs,
  todaysLlmUsage,
  writePrefs,
} from '../integrations/prefs';
import { useAccount } from '../state/account';
import { useSession } from '../state/session';
import {
  Button,
  cx,
  FunctionPicker,
  Input,
  Label,
  PageHeader,
  relDate,
  Select,
  Skeleton,
  SkeletonRows,
  Spinner,
  Switch,
  Textarea,
  useToast,
  useWorking,
  Working,
} from '../ui';
import { ChipsField } from '../ui/ChipsField';
import { Suggest } from '../ui/Suggest';
import { CostsSection } from './settings/Costs';
import { VoiceSection } from './settings/Voice';

/** The section with the LinkedIn import, the resume and the Claude key (its route keeps the older name). */
const INTEGRATIONS_LABEL = 'Integrations';

/**
 * Five sections, one job each. Settings hold what Orbit cannot decide for the student (who they are, what they are
 * going for and at what pace, what is connected, how they write, their account); everything else is a default. Goals
 * holds the pace (first messages a week, the daily limits, follow-ups) and the morning brief; Integrations holds the
 * LinkedIn warm-ups in LinkedIn's panel; Writing holds how drafts sound and what Orbit learned of their voice. What Orbit
 * remembers from chats works behind the scenes and is not a page here. Orbit never sends on its own, so there is
 * nothing to set about it.
 */
const BASE_SECTIONS = [
  ['profile', 'Profile'],
  ['goals', 'Goals'],
  ['integrations', INTEGRATIONS_LABEL],
  ['style', 'Writing style'],
  ['privacy', 'Data & privacy'],
] as const;

const SECTION_ICONS: Record<string, LucideIcon> = {
  profile: UserRound,
  goals: Target,
  integrations: Blocks,
  style: PenLine,
  privacy: ShieldCheck,
};

function sections(): readonly (readonly [string, string])[] {
  if (!isAccountMode()) return BASE_SECTIONS;
  return BASE_SECTIONS.map(([k, l]) => (k === 'privacy' ? ([k, 'Account'] as const) : ([k, l] as const)));
}

const SECTION_ALIASES: Record<string, string> = {
  writing: 'style',
  tone: 'style',
  // sections folded into others keep their old addresses
  voice: 'style',
  'voice-notes': 'style',
  // the pace, the daily limits and the morning brief live with the goals; autopilot itself is gone. Every old address
  // that leads to Goals lands on its Pace and limits card, not the top of the page
  autopilot: 'goals',
  limits: 'goals',
  outreach: 'goals',
  autonomy: 'goals',
  sending: 'goals',
  schedule: 'goals',
  pace: 'goals',
  account: 'privacy',
  data: 'privacy',
  'warm-ups': 'integrations',
  warmups: 'integrations',
  linkedin: 'integrations',
  google: 'integrations',
  connectors: 'integrations',
  // pages that are gone: what Orbit remembers works behind the scenes, and the owner's launch switches moved off
  // Settings; their old addresses open the profile
  memory: 'profile',
  launch: 'profile',
};

/** An old address that named one setting opens at it: the warm-ups open in LinkedIn's panel. */
const ALIAS_SPOT: Record<string, string> = { 'warm-ups': 'warm-ups', warmups: 'warm-ups' };

/**
 * A link from the chat lands on one setting (`/settings/profile#resume`): once that spot is on the page it is
 * scrolled into the middle and lit for a moment, and a field takes the cursor, so the student never hunts for it.
 */
function useSettingFocus(section: string) {
  const { hash } = useLocation();
  useEffect(() => {
    const spot = settingById(decodeURIComponent(hash.replace(/^#/, '')));
    if (!spot?.target || spot.section !== section) return;
    let tries = 0;
    let lit: Element | undefined;
    let clear: ReturnType<typeof setTimeout> | undefined;
    const settle: ReturnType<typeof setTimeout>[] = [];
    // the section draws after its data loads: look until it is there, for a few seconds
    const look = setInterval(() => {
      const el = document.querySelector(spot.target!);
      if (!el && ++tries < 40) return;
      clearInterval(look);
      if (!el) return;
      lit = el;
      // a setting kept under More controls: open the fold it is in
      el.closest('details')?.setAttribute('open', '');
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.setAttribute('data-setting-flash', spot.id);
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement
      )
        el.focus({ preventScroll: true });
      clear = setTimeout(() => el.removeAttribute('data-setting-flash'), 2600);
      // rows above can still be loading and push the spot off screen after the scroll: bring it back if they do
      for (const ms of [400, 900, 1500])
        settle.push(
          setTimeout(() => {
            const r = el.getBoundingClientRect();
            if (r.bottom <= 0 || r.top >= window.innerHeight) el.scrollIntoView({ block: 'center' });
          }, ms),
        );
    }, 100);
    return () => {
      clearInterval(look);
      if (clear) clearTimeout(clear);
      for (const t of settle) clearTimeout(t);
      lit?.removeAttribute('data-setting-flash');
    };
  }, [hash, section]);
}

export function SettingsPage() {
  const { section = 'profile' } = useParams();
  const nav = useNavigate();
  const { search, hash } = useLocation();
  // a link to a setting in a section that was folded into another lands on it all the same
  useSettingFocus(SECTION_ALIASES[section] ?? section);
  const SECTIONS = sections();
  // back from Instagram's, X's or Zoom's sign-in (/settings?x=connected): the rows that say how it went are under
  // Integrations
  if (section !== 'integrations' && /[?&](x|instagram|zoom)=/.test(search))
    return <Navigate to={`/settings/integrations${search}`} replace />;
  // the owner's cost view (plan 34 E3) is not listed: it opens at /settings/costs in account mode
  const hidden = section === 'costs' && isAccountMode();
  if (!hidden && !SECTIONS.some(([k]) => k === section))
    // the words a student might guess ("writing", "tone") go to the section that has them
    return (
      <Navigate
        to={`/settings/${SECTION_ALIASES[section] ?? 'profile'}${search}${hash || (ALIAS_SPOT[section] ? `#${ALIAS_SPOT[section]}` : SECTION_ALIASES[section] === 'goals' ? '#sending-limits' : '')}`}
        replace
      />
    );
  return (
    <div>
      {/* back to the page Settings was opened from, whichever section was read on the way */}
      <SettingsBackLink />
      <PageHeader title="Settings" />
      <div className="grid grid-cols-1 @3xl:grid-cols-[208px_minmax(0,1fr)] gap-x-10 gap-y-6 items-start">
        {/* on a phone the six sections are one menu, not three rows of buttons */}
        <label className="@3xl:hidden">
          <span className="sr-only">Settings section</span>
          <Select
            value={section}
            onChange={(e) => nav(`/settings/${e.target.value}`, { replace: true })}
            className="w-full"
            data-testid="settings-section-select"
          >
            {SECTIONS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
        </label>
        <nav
          className="hidden @3xl:flex @3xl:flex-col @3xl:gap-0.5 min-w-0 sticky top-4"
          aria-label="Settings sections"
        >
          {SECTIONS.map(([k, l]) => {
            const Icon = SECTION_ICONS[k] ?? UserRound;
            return (
              <NavLink
                key={k}
                to={`/settings/${k}`}
                // one entry for Settings, whichever sections are read: Back leaves it in one step
                replace
                className={({ isActive }) =>
                  cx(
                    'group h-9 px-2.5 rounded-[9px] flex items-center gap-2.5 text-[13.5px] whitespace-nowrap transition-colors',
                    isActive
                      ? 'bg-canvas-2 text-ink font-medium'
                      : 'text-ink-2 hover:bg-canvas-2 hover:text-ink',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon
                      size={15}
                      strokeWidth={1.75}
                      className={isActive ? 'text-ink' : 'text-ink-3 group-hover:text-ink-2'}
                      aria-hidden
                    />
                    {l}
                  </>
                )}
              </NavLink>
            );
          })}
        </nav>
        <div className="settings-flat min-w-0 @container max-w-[760px]" key={section}>
          <div className="page-in">
            {section === 'profile' && <Profile />}
            {section === 'goals' && <Goals />}
            {section === 'integrations' && <Integrations />}
            {section === 'style' && <StyleCoach />}
            {section === 'privacy' && <Privacy />}
            {hidden && <CostsSection />}
          </div>
        </div>
      </div>
    </div>
  );
}

type ProfileForm = {
  fullName: string;
  email: string;
  school: string;
  schoolDomain: string;
  graduationYear: number;
  degree: string;
  majors: string;
  currentCity: string;
  linkedinUrl: string;
  timezone: string;
};

/**
 * Settings save as they are made, like Limits and schedule: an edit is written a moment after the typing stops, and
 * at once when the section closes or the tab hides, so leaving the page or reloading never loses it. `valid` holds a
 * save back (an empty name) and the page says why.
 */
function useAutosave<T>(
  value: T,
  save: (v: T) => Promise<unknown>,
  valid = true,
): 'saved' | 'saving' | 'held' {
  const json = JSON.stringify(value);
  const [savedJson, setSavedJson] = useState(json);
  const latest = useRef({ value, json, save, valid, savedJson });
  latest.current = { value, json, save, valid, savedJson };
  const flush = () => {
    const l = latest.current;
    if (!l.valid || l.json === l.savedJson) return;
    latest.current.savedJson = l.json;
    l.save(l.value)
      .then(() => setSavedJson(l.json))
      .catch(() => undefined);
  };
  useEffect(() => {
    if (!valid || json === savedJson) return;
    const t = setTimeout(flush, 500);
    return () => clearTimeout(t);
  });
  useEffect(() => {
    const hidden = () => document.visibilityState === 'hidden' && flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
      flush();
    };
  }, []);
  return !valid ? 'held' : json === savedJson ? 'saved' : 'saving';
}

/**
 * How an autosaving section stands: a word while it saves, and a short line when it cannot ("Add your name to
 * save."). Once saved it shows nothing; screen readers still hear that changes save as they are made. `quiet`: a
 * second one on the page says only "Saved" to them.
 */
function SaveState({
  state,
  held,
  quiet,
}: {
  state: 'saved' | 'saving' | 'held';
  held?: string;
  quiet?: boolean;
}) {
  return (
    <p
      className={cx(
        'inline-flex h-7 items-center gap-1.5 text-[12.5px]',
        state === 'held' ? 'text-warn' : 'text-ink-3',
        state === 'saved' && 'sr-only',
      )}
      aria-live="polite"
      data-testid="autosave"
      data-state={state}
    >
      {state === 'held' ? (
        (held ?? 'Not saved yet.')
      ) : state === 'saving' ? (
        <>
          <Spinner className="h-3 w-3 border-[1.5px]" /> Saving…
        </>
      ) : quiet ? (
        'Saved'
      ) : (
        'Changes save as you make them'
      )}
    </p>
  );
}

function Profile() {
  const user = useSession().user!;
  const [f, setF] = useState<ProfileForm>(() => ({
    fullName: user.fullName,
    email: user.email,
    school: user.school,
    schoolDomain: user.schoolDomain ?? '',
    graduationYear: user.graduationYear ?? 0,
    degree: user.degree ?? '',
    majors: user.majors.join(', '),
    currentCity: user.currentCity ?? '',
    linkedinUrl: user.linkedinUrl ?? '',
    timezone: user.timezone,
  }));
  // a profile link or photo LinkedIn fills in while this page is open shows up without a reload
  useEffect(() => {
    if (user.linkedinUrl && !f.linkedinUrl) setF((cur) => ({ ...cur, linkedinUrl: user.linkedinUrl! }));
  }, [user.linkedinUrl]);
  const nameMissing = !f.fullName.trim();
  const state = useAutosave(
    f,
    (v) =>
      updateProfile(user.id, {
        ...v,
        majors: splitList(v.majors),
        schoolDomain: v.schoolDomain || undefined,
        linkedinUrl: v.linkedinUrl || undefined,
        graduationYear: v.graduationYear || undefined,
        degree: v.degree || undefined,
      }),
    !nameMissing,
  );
  const zones = timeZones(f.timezone);
  const now = new Date();
  const firstYear = now.getMonth() >= 7 ? now.getFullYear() + 1 : now.getFullYear();
  const grad = /\b(MBA|MS|MENG|PHD)\b/i.test(f.degree);
  const years = Array.from({ length: /PHD/i.test(f.degree) ? 6 : grad ? 2 : 4 }, (_, i) => firstYear + i);
  if (f.graduationYear && !years.includes(f.graduationYear)) years.unshift(f.graduationYear);
  return (
    <>
      <SettingsHeader title="Profile" aside={<SaveState state={state} held="Add your name to save." />} />
      <SettingsStack>
        <SettingsCard title="You">
          <CardFields>
            <div className="@[40rem]:col-span-2">
              <Label htmlFor="profile-name-input">Full name</Label>
              <Input
                id="profile-name-input"
                value={f.fullName}
                onChange={(e) => setF({ ...f, fullName: e.target.value })}
                aria-invalid={nameMissing}
                aria-describedby={nameMissing ? 'profile-name-error' : undefined}
                data-testid="profile-name"
              />
              {nameMissing && (
                <p id="profile-name-error" className="text-[12px] text-bad mt-1">
                  Your name is used to sign every message. Add it to save.
                </p>
              )}
            </div>
            <div>
              <Label htmlFor="profile-email">Email</Label>
              <Input
                id="profile-email"
                value={f.email}
                onChange={(e) => setF({ ...f, email: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="profile-linkedin">LinkedIn profile link</Label>
              <Input
                id="profile-linkedin"
                value={f.linkedinUrl}
                onChange={(e) => setF({ ...f, linkedinUrl: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="profile-city">City</Label>
              <Input
                id="profile-city"
                value={f.currentCity}
                onChange={(e) => setF({ ...f, currentCity: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="profile-tz">Time zone</Label>
              <Select
                id="profile-tz"
                value={f.timezone}
                onChange={(e) => setF({ ...f, timezone: e.target.value })}
                className="w-full"
              >
                {/* the zones most students are in first, by the name people use; every other zone below */}
                <optgroup label="United States">
                  {COMMON_ZONES.map(([z, l]) => (
                    <option key={z} value={z}>
                      {l}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Other time zones">
                  {zones
                    .filter((z) => !COMMON_ZONES.some(([c]) => c === z))
                    .sort((x, y) => zoneLabel(x).localeCompare(zoneLabel(y)))
                    .map((z) => (
                      <option key={z} value={z}>
                        {zoneLabel(z)}
                      </option>
                    ))}
                </optgroup>
              </Select>
            </div>
            <PhoneSetting user={user} />
          </CardFields>
        </SettingsCard>
        <SettingsCard title="School">
          <CardFields>
            <div>
              <Label htmlFor="profile-school">School</Label>
              <Suggest
                id="profile-school"
                value={f.school}
                onChange={(school) => setF({ ...f, school })}
                suggest={suggestSchools}
                minChars={2}
                onPick={(s) =>
                  void schoolDomainFor(s.value).then(
                    (d) => d && !f.schoolDomain && setF((cur) => ({ ...cur, schoolDomain: d })),
                  )
                }
                placeholder="Start typing your school"
                data-testid="profile-school"
              />
            </div>
            <div>
              <Label htmlFor="profile-domain">School email domain</Label>
              <Input
                id="profile-domain"
                value={f.schoolDomain}
                onChange={(e) => setF({ ...f, schoolDomain: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="profile-year">Graduation year</Label>
              {/* the same choice as in setup, with the year it makes you now */}
              <Select
                id="profile-year"
                value={f.graduationYear ? String(f.graduationYear) : ''}
                onChange={(e) => setF({ ...f, graduationYear: Number(e.target.value) })}
                className="w-full"
              >
                <option value="">Choose your year</option>
                {years.map((y) => (
                  <option key={y} value={String(y)}>
                    {y} ({yearLabel(y, f.degree || undefined, now)} now)
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="profile-degree">Degree</Label>
              <Select
                id="profile-degree"
                value={f.degree}
                onChange={(e) => setF({ ...f, degree: e.target.value })}
                className="w-full"
                data-testid="profile-degree"
              >
                <option value="">Not set</option>
                {['BS', 'BA', 'BBA', 'MS', 'MBA', 'MEng', 'PhD', 'Other'].map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="profile-majors">Majors</Label>
              <ChipsField
                id="profile-majors"
                values={splitList(f.majors)}
                onChange={(v) => setF((cur) => ({ ...cur, majors: v.join(', ') }))}
                options={MAJOR_OPTIONS}
                placeholder="e.g. Computer Science, Economics"
                testId="profile-majors"
              />
            </div>
          </CardFields>
        </SettingsCard>
        <ResumeSection user={user} />
      </SettingsStack>
    </>
  );
}

/**
 * The resume lives with the rest of who you are: drafts, intros and Roles all read it from here. When it names a
 * school, majors or a year the profile does not, the offer to use them sits with it.
 */
function ResumeSection({ user }: { user: User }) {
  const resume = useLiveQuery(
    async () =>
      // "on file" once it is read too: the lines and the profile offer are written before parsedAt
      (await db.resumes.where('userId').equals(user.id).toArray())
        .filter((r) => r.isCurrent && r.parsedAt)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0],
    [user.id],
  );
  return (
    <SettingsCard title="Resume" id="resume">
      <ResumeRow user={user} resume={resume} />
      <ResumeProfileOffer userId={user.id} />
    </SettingsCard>
  );
}

/** "London (Europe)" rather than "Europe/London": the city first, the way people look for it. */
function zoneLabel(z: string): string {
  const parts = z.split('/');
  if (parts.length < 2) return z.replace(/_/g, ' ');
  const city = parts.slice(1).reverse().join(', ').replace(/_/g, ' ');
  return `${city} (${parts[0]!.replace(/_/g, ' ')})`;
}

/** Every time zone the browser knows, with the current one first if it is not in the list (an old "UTC"). */
const COMMON_ZONES: [string, string][] = [
  ['America/New_York', 'Eastern time (New York)'],
  ['America/Chicago', 'Central time (Chicago)'],
  ['America/Denver', 'Mountain time (Denver)'],
  ['America/Phoenix', 'Arizona (Phoenix)'],
  ['America/Los_Angeles', 'Pacific time (Los Angeles)'],
  ['America/Anchorage', 'Alaska (Anchorage)'],
  ['Pacific/Honolulu', 'Hawaii (Honolulu)'],
];

function timeZones(current: string): string[] {
  let all: string[] = [];
  try {
    all =
      (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ??
      [];
  } catch {}
  if (!all.length)
    all = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'UTC'];
  return all.includes(current) ? all : [current, ...all];
}

const roles = listField(ROLE_OPTIONS);
const industries = listField(INDUSTRY_OPTIONS);
const locations = listField(LOCATION_OPTIONS);
const cycles = cycleOptions();

function Goals() {
  const user = useSession().user!;
  // null: no goals saved (nothing to edit); undefined: still reading
  const goals = useLiveQuery(async () => (await db.goals.get(user.id)) ?? null, [user.id]);
  const tcs =
    useLiveQuery(() => db.targetCompanies.where('userId').equals(user.id).toArray(), [user.id]) ?? [];
  if (goals === undefined) return <FormLoading fields={5} />;
  if (!goals)
    return (
      <>
        <SettingsHeader title="Goals" />
        <SettingsStack>
          <PaceAndLimits />
          <MorningBrief />
        </SettingsStack>
      </>
    );
  return <GoalsForm goals={goals} tcs={tcs} />;
}

function GoalsForm({ goals, tcs }: { goals: UserGoals; tcs: TargetCompany[] }) {
  const user = useSession().user!;
  // filled once from what is stored; saving as the student types never resets what they are typing
  const [f, setF] = useState(() => ({
    cycleLabel: goals.cycleLabel,
    targetRoles: goals.targetRoles.join(', '),
    targetFunctions: goals.targetFunctions,
    targetIndustries: goals.targetIndustries.join(', '),
    targetLocations: goals.targetLocations.join(', '),
  }));
  const [company, setCompany] = useState('');
  const toast = useToast();
  // "Evercore, Lazard" adds two companies
  const addCompany = async (picked?: string) => {
    // take the text now and clear the box at once, so a company typed while this one saves is kept
    const value = picked ?? company;
    setCompany('');
    let r: Awaited<ReturnType<typeof addTargetCompanies>>;
    try {
      r = await addTargetCompanies(user.id, value);
    } catch (e) {
      setCompany((current) => current || value);
      throw e;
    }
    if (r.duplicates.length)
      toast.push({
        text: `${r.duplicates.join(', ')} ${r.duplicates.length === 1 ? 'is' : 'are'} already on your list.`,
      });
  };
  const split = splitList;
  // the ambition lives on the same row and may have changed elsewhere: saveGoals keeps the stored one
  const state = useAutosave(f, (v) =>
    saveGoals(user.id, {
      cycleLabel: v.cycleLabel,
      targetRoles: split(v.targetRoles),
      targetFunctions: v.targetFunctions,
      targetIndustries: split(v.targetIndustries),
      targetLocations: split(v.targetLocations),
    }),
  );
  return (
    <>
      <SettingsHeader title="Goals" aside={<SaveState state={state} />} />
      <SettingsStack>
        <SettingsCard title="What you're going for">
          <CardFields>
            <div className="@[40rem]:col-span-2">
              <Label htmlFor="goals-cycle">Recruiting cycle</Label>
              <Suggest
                id="goals-cycle"
                value={f.cycleLabel}
                onChange={(cycleLabel) => setF({ ...f, cycleLabel })}
                suggest={(q) =>
                  suggestFrom(
                    cycles.map((c) => c.value),
                    q,
                  ).map((s) => cycles.find((c) => c.value === s.value) ?? s)
                }
                initial={cycles}
                minChars={0}
                data-testid="goals-cycle"
              />
            </div>
            <div className="@[40rem]:col-span-2">
              <Label>What kind of work</Label>
              <FunctionPicker
                value={f.targetFunctions}
                onChange={(targetFunctions) => setF({ ...f, targetFunctions })}
                testIdPrefix="settings-fn"
              />
            </div>
            <div className="@[40rem]:col-span-2">
              <Label htmlFor="goals-roles">Target roles</Label>
              <ChipsField
                id="goals-roles"
                values={split(f.targetRoles)}
                onChange={(v) => setF((cur) => ({ ...cur, targetRoles: v.join(', ') }))}
                suggest={(q) => roles.suggest(q)}
                placeholder="e.g. Product Manager, Software Engineer"
                testId="goals-roles"
              />
            </div>
            <div>
              <Label htmlFor="goals-industries">Industries</Label>
              <ChipsField
                id="goals-industries"
                values={split(f.targetIndustries)}
                onChange={(v) => setF((cur) => ({ ...cur, targetIndustries: v.join(', ') }))}
                suggest={(q) => industries.suggest(q)}
                placeholder="e.g. Fintech, Consumer"
                testId="goals-industries"
              />
            </div>
            <div>
              <Label htmlFor="goals-locations">Locations</Label>
              <ChipsField
                id="goals-locations"
                values={split(f.targetLocations)}
                onChange={(v) => setF((cur) => ({ ...cur, targetLocations: v.join(', ') }))}
                suggest={(q) => locations.suggest(q)}
                placeholder="e.g. New York City, Remote"
                testId="goals-locations"
              />
            </div>
          </CardFields>
        </SettingsCard>
        <SettingsCard
          id="target-companies"
          title="Target companies"
          description={tcs.length ? `${tcs.length} ${tcs.length === 1 ? 'company' : 'companies'}` : undefined}
        >
          <div className="flex items-end gap-3 py-2">
            <Suggest
              className="flex-1 min-w-0"
              value={company}
              onChange={setCompany}
              suggest={(q) =>
                suggestCompanies(
                  q,
                  tcs.map((t) => t.nameRaw),
                )
              }
              more={(q, current) => linkedInCompanySuggestions(user, q, current)}
              onPick={(sg) => void addCompany(sg.value).then(() => keepLinkedInPick(user, sg))}
              minChars={1}
              placeholder="Add a company, like Stripe"
              aria-label="Add a target company"
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !(e.target as HTMLInputElement).getAttribute('aria-activedescendant')
                )
                  addCompany();
              }}
            />
            <TextAction onClick={() => void addCompany()} disabled={!company.trim()}>
              Add
            </TextAction>
          </div>
          {/* a plain list: priority, application status and deadline are kept, and set from the chat if ever */}
          {tcs.map((t) => (
            <div
              key={t.id}
              className="flex items-center gap-3 py-2.5 text-[14px]"
              data-testid="settings-target-row"
            >
              <CompanyLogo name={t.nameRaw} size={22} decorative />
              <span className="min-w-0 flex-1 truncate">{t.nameRaw}</span>
              <button
                type="button"
                className="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-lg text-ink-3 transition-colors hover:bg-bad-soft hover:text-bad focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                onClick={async () => {
                  const removed = await removeTargetCompany(t.id);
                  toast.push({
                    text: `Removed ${t.nameRaw} from your targets.`,
                    action: {
                      label: 'Undo',
                      onClick: () => restoreTargetCompany(removed ?? t),
                    },
                    ttl: 7000,
                  });
                }}
                aria-label={`Remove ${t.nameRaw}`}
                title={`Remove ${t.nameRaw} from your targets`}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </SettingsCard>
        <PaceAndLimits />
        <MorningBrief />
        <OwnWordsSection goals={goals} />
      </SettingsStack>
    </>
  );
}

/** The order the written answers are shown in Settings: the same questions as setup (plan 24); the first three show. */
const OWN_WORDS_ORDER: OwnWordsKey[] = [
  'aim',
  'success',
  'story',
  'proudOf',
  'wantToMeet',
  'networkingHard',
  'neverDo',
];
const OWN_WORDS_SHOWN = 3;

/**
 * Your goals, in your own words (plan 24): every written answer from setup, editable here, saved as it is typed. In
 * account mode a change also goes to the server, like the profile.
 */
function OwnWordsSection({ goals }: { goals: UserGoals }) {
  const user = useSession().user!;
  const [f, setF] = useState(() => {
    const w = ownWordsOf(goals);
    return {
      ...Object.fromEntries(OWN_WORDS_ORDER.map((k) => [k, w[k] ?? ''])),
      currentJob: currentJobInput(w.currentJob),
    } as Record<OwnWordsKey | 'currentJob', string>;
  });
  const state = useAutosave(f, (v) =>
    saveOwnWords(user, {
      ...Object.fromEntries(OWN_WORDS_ORDER.map((k) => [k, v[k]])),
      currentJob: parseCurrentJob(v.currentJob),
    }),
  );
  const ownWord = (k: OwnWordsKey) => {
    const q = OWN_WORDS_QUESTIONS[k];
    return (
      <div key={k}>
        <Label htmlFor={`goals-${k}`}>{q.label}</Label>
        <Textarea
          id={`goals-${k}`}
          rows={2}
          value={f[k]}
          maxLength={OWN_WORDS_MAX}
          placeholder={q.placeholder}
          onChange={(e) => setF((cur) => ({ ...cur, [k]: e.target.value }))}
          data-testid={`goals-${k}`}
        />
      </div>
    );
  };
  return (
    <SettingsCard
      title="In your own words"
      aside={<SaveState state={state} quiet />}
      data-testid="settings-own-words"
    >
      <div className="space-y-5 py-4">
        {OWN_WORDS_ORDER.slice(0, OWN_WORDS_SHOWN).map((k) => ownWord(k))}
        {/* the rest are answered less often: one quiet fold, opened by a link to any of them */}
        <details className="group/words" data-testid="settings-own-words-more">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[13.5px] text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden">
            More questions
            <ChevronDown size={14} className="transition-transform group-open/words:rotate-180" aria-hidden />
          </summary>
          <div className="mt-4 space-y-5">
            {OWN_WORDS_ORDER.slice(OWN_WORDS_SHOWN).map((k) => ownWord(k))}
            <div>
              <Label htmlFor="goals-currentJob">A job you're going for now</Label>
              <Input
                id="goals-currentJob"
                value={f.currentJob}
                placeholder="https://jobs.lever.co/acme/123, or Stripe, PM intern"
                onChange={(e) => setF((cur) => ({ ...cur, currentJob: e.target.value }))}
                data-testid="goals-currentJob"
              />
            </div>
          </div>
        </details>
      </div>
    </SettingsCard>
  );
}

/**
 * Google for an Orbit account: the server holds the connection, so the row says what the server says (asked again when
 * Settings opens): connected, or signed out by Google; its panel has the address, the last sync and Sign in again,
 * which signs in with Google once more and puts the server's access back.
 */
function GoogleAccountRow() {
  const [status, setStatus] = useState(() => syncStatusNow());
  const panel = useConnectorPanel('google');
  useEffect(() => subscribeSyncStatus(setStatus), []);
  useEffect(() => {
    void refreshSyncStatus().catch(() => undefined);
  }, []);
  const g = googleStatus(status);
  // the same answer the reply line on People and Drafts gives (engine/checkReplies replySources)
  const signedOut = googleSignedOut(status);
  useConnectorReport('google', {
    name: 'Google',
    connected: !signedOut,
    lastSyncedAt: g?.lastSyncedAt ?? undefined,
  });
  return (
    <ConnectorRow
      testId="google-via-account"
      mark={<AppMark logo="google.com">G</AppMark>}
      name="Google"
      line={GOOGLE_LINE}
      panel={panel}
      panelLine="Gmail and Google Calendar, connected when you signed in to Orbit."
      state={signedOut ? { tone: 'warn', label: 'Signed out' } : { tone: 'good', label: 'Connected' }}
    >
      <PanelBody
        status={
          signedOut ? (
            <RowStatus tone="bad" testId="google-via-account-status">
              {g?.status === 'error' ? 'The last sync did not go through' : 'Signed out by Google'}
              {g?.lastSyncedAt ? ` · synced ${relDate(g.lastSyncedAt)}` : ''}
            </RowStatus>
          ) : (
            <RowStatus tone={g ? 'good' : 'muted'} testId="google-via-account-status">
              <Check size={12} /> Connected
              {g?.email ? ` as ${g.email}` : ''}
              {g?.lastSyncedAt ? ` · synced ${relDate(g.lastSyncedAt)}` : ''}
            </RowStatus>
          )
        }
        actions={
          signedOut ? (
            <Button
              size="sm"
              variant="primary"
              onClick={() => startGoogleSignIn()}
              data-testid="google-via-account-signin"
            >
              Sign in again
            </Button>
          ) : undefined
        }
      >
        {signedOut && (
          <p className="text-[12.5px] text-ink-3">Sign in again to keep mail and calendar syncing.</p>
        )}
        <ReplyToneRow />
      </PanelBody>
    </ConnectorRow>
  );
}

const GOOGLE_LINE = 'Gmail and Calendar: who you write to and meet.';

/**
 * Google in this browser: Connect signs in with Google's own window and reads the mail and calendar here. A build
 * without Orbit's client keeps a developer's own client ID in the panel.
 */
function GoogleLocalRow({ user, google }: { user: User; google?: IntegrationAccount }) {
  const toast = useToast();
  const panel = useConnectorPanel('google');
  const [clientId, setClientId] = useState(googleClientId() ?? '');
  const [busy, setBusy] = useState<string>();
  const token = currentGoogleToken();
  const builtIn = !!envGoogleClientId();
  useConnectorReport('google', { name: 'Google', connected: !!google, lastSyncedAt: google?.lastSyncedAt });
  const connect = async () => {
    try {
      setBusy('Waiting for Google…');
      const { warning } = await connectAndSyncGoogle(user, {
        clientId,
        onProgress: (p) => setBusy(`${p.phase} ${p.total > 1 ? `${p.done}/${p.total}` : ''}`),
      });
      toast.push(
        warning ? { text: warning, tone: 'bad', ttl: 10_000 } : { text: 'Google synced.', tone: 'good' },
      );
    } catch (e) {
      toast.push({
        text: String((e as Error).message ?? e),
        tone: 'bad',
        ttl: 7000,
      });
      if (google) await markGoogleNeedsReauth(user.id, String((e as Error).message ?? e));
    } finally {
      setBusy(undefined);
    }
  };
  const offered = builtIn || !!google;
  return (
    <ConnectorRow
      testId="settings-google"
      mark={<AppMark logo="google.com">G</AppMark>}
      name="Google"
      line={GOOGLE_LINE}
      panelLine="Orbit reads your Gmail and Google Calendar in this browser, to see who you write to and meet."
      panel={panel}
      state={
        google
          ? token
            ? { tone: 'good', label: 'Connected' }
            : { tone: 'warn', label: 'Signed out' }
          : undefined
      }
      busy={busy}
      // the switch was off until a client ID was there: without one, Connect opens the panel that takes it
      onConnect={clientId.trim() ? () => void connect() : panel.show}
      unavailable={offered ? undefined : 'Not available'}
    >
      <PanelBody
        status={
          google ? (
            <RowStatus tone={token ? 'good' : 'muted'} testId="settings-google-status">
              <Check size={12} /> Connected
              {google.externalAccountId ? ` as ${google.externalAccountId}` : ''} · synced{' '}
              {google.lastSyncedAt ? relDate(google.lastSyncedAt) : 'never'}
              {!token && ' · signed out, reconnect to sync'}
            </RowStatus>
          ) : offered ? undefined : (
            <RowStatus tone="muted" testId="google-unavailable">
              Not part of this version of Orbit.
            </RowStatus>
          )
        }
        actions={
          offered ? (
            <Button
              size="sm"
              variant={google ? 'secondary' : 'primary'}
              onClick={() => void connect()}
              disabled={!!busy || !clientId.trim()}
              data-testid="settings-google-sync"
            >
              {busy ? (
                <>
                  <Spinner /> {busy}
                </>
              ) : google ? (
                token ? (
                  'Sync now'
                ) : (
                  'Sign in again'
                )
              ) : (
                'Connect Google'
              )}
            </Button>
          ) : undefined
        }
        foot={
          google ? (
            <TextAction
              tone="bad"
              onClick={async () => {
                await disconnectGoogleAccount(user.id);
                toast.push({
                  text: 'Disconnected. Imported mail stays until you delete your data.',
                });
              }}
              testId="settings-google-disconnect"
            >
              Disconnect
            </TextAction>
          ) : undefined
        }
      >
        {!builtIn && (
          <details className="text-[12.5px]">
            <summary className="w-fit cursor-pointer text-ink-3">
              For developers: your own Google Cloud project
            </summary>
            <div className="mt-2 flex flex-wrap gap-2">
              <Input
                id="settings-client-id"
                aria-label="OAuth client ID"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="…apps.googleusercontent.com"
                className="min-w-0 flex-1"
              />
              {!google && (
                <Button size="sm" onClick={() => void connect()} disabled={!!busy || !clientId.trim()}>
                  Connect
                </Button>
              )}
            </div>
          </details>
        )}
        <ReplyToneRow />
      </PanelBody>
    </ConnectorRow>
  );
}

/**
 * Reading the tone of replies (warm or short ones change how close someone shows), in Google's panel: on unless the
 * student turned it off, and the privacy policy points here.
 */
function ReplyToneRow() {
  const { user, settings } = useLimitSettings();
  if (!settings) return null;
  return (
    <PanelRow
      label="Read the tone of replies"
      control={
        <Switch
          checked={settings.readReplyTone !== false}
          onChange={(on) => void setReadReplyTone(user.id, on)}
          label="Read the tone of replies"
          data-testid="settings-reply-tone"
        />
      }
    />
  );
}

/** The apps under Sources (the count line counts these) and under More sources (any connected opens the fold). */
const SOURCE_IDS = ['google', 'linkedin', 'instagram', 'x', 'texts'];
const MORE_IDS = ['fathom', 'granola', 'fireflies', 'wispr', 'zoom', 'meet', 'calcom', 'calendly'];

/**
 * Integrations, the way a connectors page reads: Sources (Google, LinkedIn, and Instagram, X and Texts where this
 * Orbit offers them) with how many are connected; the meeting notetakers, call apps and booking apps folded under
 * More sources, open whenever one of them is connected; Orbit's AI last; and when something synced, when. A link to
 * a setting kept in an app's panel (`#warm-ups`, `#booking-link`, `#claude`) opens that panel.
 */
function Integrations() {
  const user = useSession().user!;
  const { hash } = useLocation();
  const [open, setOpen] = useState<string>();
  useEffect(() => {
    const spot = settingById(decodeURIComponent(hash.replace(/^#/, '')));
    if (spot?.section === 'integrations') setOpen(spot.panel);
  }, [hash]);
  const accountsQ = useLiveQuery(() => db.integrations.where('userId').equals(user.id).toArray(), [user.id]);
  // until the accounts are read, a connected service would show as off: the rows show their shape instead
  if (accountsQ === undefined)
    return (
      <>
        <SettingsHeader title="Integrations" />
        <SkeletonRows rows={6} avatar={36} divided testId="integrations-loading" />
      </>
    );
  return (
    <ConnectorPanels open={open} onOpen={setOpen}>
      <IntegrationsList user={user} google={accountsQ.find((a) => a.provider === 'google')} />
    </ConnectorPanels>
  );
}

function IntegrationsList({ user, google }: { user: User; google?: IntegrationAccount }) {
  const reports = useConnectorReports();
  const count = (ids: string[]) => ids.filter((id) => reports[id]?.connected).length;
  const sources = count(SOURCE_IDS);
  const moreOn = count(MORE_IDS) > 0;
  const [more, setMore] = useState(false);
  // a connected app is never hidden: the fold opens itself when one under it is connected
  useEffect(() => {
    if (moreOn) setMore(true);
  }, [moreOn]);
  const last = Object.values(reports)
    .filter((r) => r.connected && r.lastSyncedAt)
    .sort((a, b) => b.lastSyncedAt!.localeCompare(a.lastSyncedAt!))[0];
  const scheduling = (
    <PanelSection title="Links in your messages">
      <BookingLinkRow user={user} />
      <MeetingLinkRow user={user} />
    </PanelSection>
  );
  return (
    <div className="pb-10" data-testid="settings-integrations">
      <SettingsHeader title="Integrations" />
      <SettingsStack className="pb-0">
        <SettingsCard
          title="Sources"
          description={
            <span data-testid="settings-sources-count">
              {sources
                ? `${sources} ${sources === 1 ? 'source' : 'sources'} connected`
                : 'No sources connected'}
            </span>
          }
          data-testid="settings-sources"
        >
          {isServerUser(user.id) ? <GoogleAccountRow /> : <GoogleLocalRow user={user} google={google} />}
          <LinkedInLiveCard user={user} settings={<LinkedInWarmUps />} />
          {/* plan 43 §4, §5, §6: Instagram, X and texts, each only when this Orbit offers it */}
          <InstagramRow user={user} />
          <XRow user={user} />
          <TextsRow user={user} />
        </SettingsCard>
        <details
          open={more}
          onToggle={(e) => setMore(e.currentTarget.open)}
          className="group/more"
          data-testid="settings-more-sources"
        >
          <summary
            className="inline-flex cursor-pointer list-none items-center gap-1 text-[14px] text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden"
            data-testid="settings-more-sources-toggle"
          >
            More sources
            <ChevronDown size={15} className="transition-transform group-open/more:rotate-180" aria-hidden />
          </summary>
          <div className={cx(FLAT_ROWS, 'mt-2')}>
            <FathomRow user={user} />
            <MeetingAppRow user={user} app="granola" />
            <MeetingAppRow user={user} app="fireflies" />
            <MeetingAppRow user={user} app="wispr" />
            <ZoomRow user={user} settings={scheduling} />
            <MeetRow user={user} settings={scheduling} />
            <CalcomRow user={user} settings={scheduling} />
            <CalendlyRow user={user} settings={scheduling} />
            <LinksRow user={user} />
          </div>
        </details>
        <SettingsCard title="AI">
          <ClaudeCard />
          <ResearchCard />
        </SettingsCard>
        {/* one real thing to say, or nothing: the last sync of anything connected */}
        {last?.lastSyncedAt && (
          <section data-testid="settings-recent">
            <SectionHead
              title="Recent activity"
              description={
                <span data-testid="settings-recent-activity">
                  {last.name} synced {relDate(last.lastSyncedAt)}.
                </span>
              }
            />
          </section>
        )}
      </SettingsStack>
    </div>
  );
}

/** The booking link drafts add and the call link on invites: settings, not an app, in one quiet row. */
function LinksRow({ user }: { user: User }) {
  const panel = useConnectorPanel('links');
  const settings = useLiveQuery(() => db.settings.get(user.id), [user.id]);
  const call = { meet: 'Google Meet', zoom: 'Zoom', none: 'no call link' }[settings?.meetingLink ?? 'meet'];
  return (
    <ConnectorRow
      testId="settings-links"
      mark={
        <AppMark>
          <Link2 size={16} aria-hidden />
        </AppMark>
      }
      name="Booking and call links"
      line={
        settings?.schedulingLink
          ? `${settings.schedulingLink.replace(/^https?:\/\//, '')} in drafts, ${call} on invites`
          : `What drafts and invites link to. Invites get ${call}.`
      }
      panel={panel}
      manage
    >
      <PanelBody>
        <div className="divide-y divide-line-2">
          <BookingLinkRow user={user} />
          <MeetingLinkRow user={user} />
        </div>
      </PanelBody>
    </ConnectorRow>
  );
}

/**
 * The resume on file: the file as a tile with its name and date, how many lines Orbit read from it, and (opened) those
 * lines, each one switchable and fixable, since drafts and intros quote them.
 */
function ResumeRow({ user, resume }: { user: User; resume?: Resume }) {
  const toast = useToast();
  const [reading, setReading] = useState(false);
  const [open, setOpen] = useState(false);
  const facets = useLiveQuery(
    async () => (resume ? await db.resumeFacets.where('resumeId').equals(resume.id).toArray() : []),
    [resume?.id],
  );
  const used = (facets ?? []).filter((f) => !f.excluded).length;
  return (
    <IntegrationRow
      testId="settings-resume"
      mark={
        <AppMark>
          <FileText size={15} />
        </AppMark>
      }
      name="Resume"
      status={
        // the file itself says it is on file: its name, and when it came in
        <span className="inline-flex min-w-0 items-baseline gap-2 text-[13px]" data-testid="resume-on-file">
          {resume ? (
            <>
              <span className="truncate max-w-[28ch] text-ink" data-testid="resume-file-name">
                {resume.filename}
              </span>
              <span className="shrink-0 text-ink-3">added {relDate(resume.createdAt)}</span>
            </>
          ) : (
            <span className="text-ink-3">No resume yet. PDF, Word or text.</span>
          )}
        </span>
      }
      line={
        resume && facets && facets.length > 0 ? (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="inline-flex items-center gap-0.5 text-ink-3 underline-offset-2 hover:text-ink hover:underline"
            data-testid="resume-lines-toggle"
          >
            {open ? 'Hide what Orbit read' : `What Orbit read (${used} of ${facets.length} lines)`}
            <ChevronDown size={13} className={cx('transition-transform', open && 'rotate-180')} />
          </button>
        ) : undefined
      }
      actions={
        <label className="inline-flex rounded-full focus-within:ring-2 focus-within:ring-accent/40">
          <input
            type="file"
            accept=".pdf,.txt,.md,.docx"
            className="sr-only"
            disabled={reading}
            onChange={async (e) => {
              const input = e.target;
              const f = input.files?.[0];
              if (!f) return;
              setReading(true);
              try {
                await saveResume(user, f);
                toast.push({ text: 'Resume updated.', tone: 'good' });
              } catch (err) {
                toast.push({
                  text: err instanceof Error && err.message ? err.message : "That file couldn't be read.",
                  tone: 'bad',
                });
              } finally {
                setReading(false);
                // the same file can be picked again after a failure
                input.value = '';
              }
            }}
          />
          <span className="inline-flex items-center gap-1.5 h-8 text-[13px] font-medium text-ink-2 underline-offset-2 hover:text-ink hover:underline cursor-pointer">
            {reading ? (
              <>
                <Working /> Reading…
              </>
            ) : resume ? (
              'Replace'
            ) : (
              <>
                <Upload size={13} /> Upload
              </>
            )}
          </span>
        </label>
      }
    >
      {open && facets && facets.length > 0 && <ResumeFacetList facets={facets} readBy="Orbit" />}
    </IntegrationRow>
  );
}

/**
 * Deep research (docs/plan/20): how many people the student researched this month and what it cost. The About tab
 * shows only the count left; the dollars live in its panel.
 */
function ResearchCard() {
  const { user } = useSession();
  const panel = useConnectorPanel('research');
  const spend = useLiveQuery(() => (user ? researchSpend(user.id) : undefined), [user?.id]);
  const [left, setLeft] = useState<Allowance>();
  useEffect(() => {
    if (user)
      void readAllowance(user)
        .then(setLeft)
        .catch(() => undefined);
  }, [user?.id, spend?.runs]);
  if (!user) return null;
  return (
    <ConnectorRow
      testId="settings-research"
      mark={
        <AppMark>
          <Telescope size={16} strokeWidth={1.75} />
        </AppMark>
      }
      name="Deep research"
      line="Reads up on someone before you write."
      panel={panel}
      state={{ tone: 'good', label: left ? `${left.left} left` : 'Built in' }}
    >
      <PanelBody
        status={<RowStatus>{left ? `${left.left} of ${left.limit} left this month` : 'Built in'}</RowStatus>}
      >
        {spend?.briefs ? (
          <p data-testid="research-spend">
            {spend.briefs} {spend.briefs === 1 ? 'person' : 'people'} researched, ${spend.usd.toFixed(2)} this
            month
          </p>
        ) : (
          <p className="text-ink-3">Nobody researched yet this month.</p>
        )}
      </PanelBody>
    </ConnectorRow>
  );
}

/**
 * Claude is built in: the row says so, and its panel has today's use and the one switch, which shows Orbit's
 * reasoning. A key saved by an older build can be dropped for the built-in one.
 */
function ClaudeCard() {
  const tz = useSession().user?.timezone;
  const panel = useConnectorPanel('claude');
  const [prefs, setPrefs] = useState(readPrefs);
  // Stay in step with changes made by Claude calls and by Orbit open in another tab.
  useEffect(() => subscribePrefs(setPrefs), []);
  const usage = todaysLlmUsage(prefs);
  const reqCap = dailyLlmCaps(prefs).requests;
  const keySaved = !!prefs.anthropicApiKey;
  return (
    <ConnectorRow
      testId="settings-claude"
      mark={<AppMark logo="claude.ai">AI</AppMark>}
      name="Claude"
      line="Writes your drafts and answers in the chat."
      panel={panel}
      state={{ tone: 'good', label: keySaved ? 'Your key' : 'Built in' }}
    >
      <PanelBody
        status={
          <RowStatus testId="ai-chat-row">
            <Check size={12} />{' '}
            {keySaved ? `Key saved. ${usage.requests} of ${reqCap}` : `Built in. ${usage.requests}`}{' '}
            {usage.requests === 1 && !keySaved ? 'request' : 'requests'} today
          </RowStatus>
        }
        actions={
          keySaved ? (
            <Button
              size="sm"
              onClick={() => setPrefs(writePrefs({ anthropicApiKey: undefined }))}
              data-testid="ai-remove-key"
            >
              Use built-in
            </Button>
          ) : undefined
        }
      >
        <PanelRow
          label="Show reasoning"
          description="Orbit's thinking, under its answers in the chat."
          control={
            <Switch
              checked={!!prefs.showReasoning}
              label="Show Orbit's reasoning"
              onChange={(on) => setPrefs(writePrefs({ showReasoning: on }))}
              data-testid="ai-reasoning-switch"
            />
          }
        />
        {prefs.lastLlmError && (
          <p className="text-[12.5px] text-bad" data-testid="ai-last-error">
            Last problem, {fmtFailureTime(prefs.lastLlmError.at, tz)}: {prefs.lastLlmError.message} Orbit used
            its templates instead.
          </p>
        )}
      </PanelBody>
    </ConnectorRow>
  );
}

/**
 * How drafts sound, around one question: what will my messages sound like, and how do I change it. An example
 * message with the controls that change it, then what Orbit learns from the student's own writing.
 */
function StyleCoach() {
  const user = useSession().user!;
  return (
    <>
      <SettingsHeader
        title="Writing style"
        description="How Orbit writes your messages, and how to change it."
      />
      <SettingsStack>
        <OutreachCoach user={user} />
        <VoiceSection />
      </SettingsStack>
    </>
  );
}

/** The student's limits and switches, and one way to change them. */
function useLimitSettings() {
  const user = useSession().user!;
  const settings = useLiveQuery(async () => (await db.settings.get(user.id)) ?? null, [user.id]);
  const upd = async (p: Partial<NonNullable<typeof settings>>) => {
    if ('schedulingLink' in p) await setSchedulingLink(user.id, p.schedulingLink);
    else await updateLimits(user.id, p);
    // "Run warm-ups for me" turned off stops the warm-ups under way: show that now, not at the next sync
    if (p.warmUpAuto === false) {
      if (usesMockConnectors(user.id)) void tickDemoWarmUps(user).catch(() => undefined);
      else if (isServerUser(user.id)) void pullNow(user.id).catch(() => undefined);
    }
  };
  return { user, settings, upd };
}

/**
 * LinkedIn warm-ups, in LinkedIn's panel: whether a stranger is warmed up before the message, and whether Orbit runs
 * the steps the student approved (the warm-up they start with one tap).
 */
function LinkedInWarmUps() {
  const { user, settings, upd } = useLimitSettings();
  if (!settings) return null;
  return (
    <PanelSection title="Warm-ups" testId="settings-warmups">
      <div className="divide-y divide-line-2">
        <PanelRow
          label="Warm up before messaging strangers"
          description="A profile view, a like and one comment over a few days, before the message."
          control={
            <Switch
              checked={settings.warmUpEnabled}
              onChange={(on) => upd({ warmUpEnabled: on })}
              label="Warm up before messaging strangers on LinkedIn"
            />
          }
        />
        {settings.warmUpEnabled && (isServerUser(user.id) || usesMockConnectors(user.id)) && (
          <PanelRow
            label="Run warm-ups for me"
            description="Orbit does the steps you approved, from your LinkedIn. Off, it reminds you to do each one."
            control={
              <Switch
                checked={settings.warmUpAuto !== false}
                onChange={(on) => upd({ warmUpAuto: on })}
                label="Run warm-ups for me"
                data-testid="settings-warmup-auto"
              />
            }
          />
        )}
      </div>
    </PanelSection>
  );
}

/** The morning brief: what to decide today, once a day when the student first opens Orbit. A summary, never an action. */
function MorningBrief() {
  const { user, settings } = useLimitSettings();
  if (!settings) return null;
  return (
    <SettingsCard title="Morning brief" data-testid="settings-morning">
      <SettingsRow
        label="Show it once a day"
        control={
          <Switch
            checked={settings.morningBrief !== false}
            onChange={(on) => void setMorningBrief(user.id, on)}
            label="Show the morning brief once a day"
            data-testid="settings-morning-on"
          />
        }
      />
      <SettingsRow
        label="Today's brief"
        control={
          <TextAction onClick={openMorningBrief} testId="settings-morning-show">
            Show it now
          </TextAction>
        }
      />
    </SettingsCard>
  );
}

/**
 * The three number fields, one size: the Input's own w-full and h-10 come later in the stylesheet than a w-24 or h-9
 * passed beside them, so without the `!` each field filled its row's control and the three came out different widths.
 */
const LIMIT_FIELD = 'w-24! h-9! text-right tabular-nums';

/**
 * The numbers Orbit works to: first messages a week on the slider (one line only when it runs past the daily
 * limits), then the three limits. They have sensible defaults; most students never change them.
 */
function PaceAndLimits() {
  const { user, settings, upd } = useLimitSettings();
  const limits = useWeeklyLimits(user.id);
  if (!settings) return null;
  return (
    <SettingsCard id="pace" title="Pace and limits" data-testid="limits-advanced">
      <SettingsRow stack label="First messages a week">
        <WeeklyTargetSlider
          id="lim-week"
          value={settings.weeklyOutreachTarget}
          onChange={(v) => upd({ weeklyOutreachTarget: v })}
          testId="settings-weekly"
          limits={limits}
          plain
        />
      </SettingsRow>
      <SettingsRow
        htmlFor="lim-gmail"
        label="Emails per day"
        control={
          <Input
            id="lim-gmail"
            type="number"
            min={1}
            max={LIMIT_RANGES.dailySendCapGmail[1]}
            value={settings.dailySendCapGmail}
            onChange={(e) => upd({ dailySendCapGmail: Number(e.target.value) })}
            className={LIMIT_FIELD}
          />
        }
      />
      <SettingsRow
        htmlFor="lim-li"
        label="LinkedIn messages per day"
        control={
          <Input
            id="lim-li"
            type="number"
            min={1}
            max={LIMIT_RANGES.dailySendCapLinkedin[1]}
            value={settings.dailySendCapLinkedin}
            onChange={(e) => upd({ dailySendCapLinkedin: Number(e.target.value) })}
            className={LIMIT_FIELD}
          />
        }
      />
      <SettingsRow
        htmlFor="lim-bumps"
        label="Follow-ups without a reply"
        control={
          <Input
            id="lim-bumps"
            type="number"
            min={0}
            max={2}
            value={settings.maxBumps}
            onChange={(e) =>
              upd({
                maxBumps: Math.max(0, Math.min(2, Number(e.target.value))),
              })
            }
            className={LIMIT_FIELD}
          />
        }
      />
    </SettingsCard>
  );
}

/**
 * Whether Google is part of this copy of Orbit for this student (a built-in or developer client ID, or an account
 * already connected), and whether the data is the demo's. Without Google, Settings says nothing about email or
 * calendar sync: Orbit never reads the student's email.
 */
function useSources(userId: string): { google: boolean; demo: boolean } {
  const accounts =
    useLiveQuery(() => db.integrations.where('userId').equals(userId).toArray(), [userId]) ?? [];
  return {
    google: !!googleClientId() || accounts.some((a) => a.provider === 'google'),
    demo: accounts.some((a) => a.provider === 'demo'),
  };
}

/**
 * Account (or, kept in this browser, Data & privacy): only what a student needs here. Who is signed in and Sign out,
 * Download my data, and at the foot a quiet way to delete. What leaves the browser, and the policy, are one fold and
 * one line below.
 */
function Privacy() {
  const { user, signOut } = useSession();
  const account = useAccount();
  const nav = useNavigate();
  const toast = useToast();
  const sources = useSources(user?.id ?? '');
  const texts = useTextsOffered(user?.id);
  const instagram = useSocialOffered(user?.id, 'instagram');
  const x = useSocialOffered(user?.id, 'x');
  const working = useWorking();
  if (!user) return null;
  const downloadAll = async () => {
    const out = await exportAllData();
    const blob = new Blob([JSON.stringify(out, null, 1)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = exportFilename();
      a.click();
    } finally {
      // the click has started the download; release the blob on the next tick
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
    toast.push({ text: 'Export downloaded.', tone: 'good' });
  };
  const leaves: [string, string, string?][] = [
    ...(sources.google
      ? ([['Google', 'your own Gmail and Calendar', 'google.com']] as [string, string, string][])
      : []),
    ['Claude', 'only for the features you turn on', 'claude.ai'],
    ['LinkedIn', 'through Unipile, if you connect it live', 'linkedin.com'],
    ['Company logos', "a company's name, to find its logo on LinkedIn", 'linkedin.com'],
    // plan 43 §9: each optional source by name, what is read, what is shared and for how long
    ...(instagram ? ([['Instagram', INSTAGRAM_PRIVACY, 'instagram.com']] as [string, string, string][]) : []),
    ...(x ? ([['X', X_PRIVACY, 'x.com']] as [string, string, string][]) : []),
    // texts are the most private thing Orbit touches; the words never leave the browser
    ...(texts
      ? ([['Texts', textsPrivacyLine(isServerUser(user.id))]] as [string, string][])
      : ([] as [string, string][])),
    // plan 29 §A6: what a friend on Orbit sees, and what never crosses
    [
      'Friends on Orbit',
      'only with an account, and only the friends you accept: who you know and how well, never your messages',
    ],
  ];
  // signed in to an Orbit account: the account's own page (sign out, download, delete) is the one copy
  const signedIn = isAccountMode() && account.signedIn;
  const fold = (
    <details className="group/leaves" data-testid="privacy-details">
      <summary
        className="inline-flex cursor-pointer list-none items-center gap-1 text-[14px] text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden"
        data-testid="privacy-details-toggle"
      >
        What leaves this browser
        <ChevronDown size={15} className="transition-transform group-open/leaves:rotate-180" aria-hidden />
      </summary>
      <ul className="mt-2 divide-y divide-line-2" data-testid="privacy-leaves">
        {leaves.map(([name, what, logo]) => (
          // on a phone what leaves goes under the name, instead of a column a few words wide beside it
          <li key={name} className="flex items-start @2xl:items-center gap-3 py-3 text-[13.5px]">
            <AppMark logo={logo}>{logo ? name[0] : <Users size={15} aria-hidden />}</AppMark>
            <div className="min-w-0 flex-1 @2xl:flex @2xl:items-center @2xl:gap-3">
              <span className="block font-medium @2xl:w-32 @2xl:shrink-0">{name}</span>
              <span className="block text-ink-3 text-[12.5px] min-w-0">{what}</span>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-3 space-y-2 text-[12.5px] text-ink-3">
        {!signedIn && (
          <p data-testid="export-contents">
            Download my data gives one file with everything Orbit keeps:{' '}
            {sources.google || sources.demo ? 'email text and headers, calendar events, ' : ''}
            people, notes, facts, drafts and what you sent. It does not include your Anthropic key.
          </p>
        )}
        <p data-testid="privacy-friends">
          Your Claude key is kept apart, and only Orbit's own code
          {sources.google ? " and Google's sign-in" : ''} runs on this page. Friends see who you share and how
          well you know them, never anything from Gmail or Calendar, contact details, notes or messages. Stop
          sharing at any time and it takes effect at once.
        </p>
      </div>
    </details>
  );
  const policy = (
    <p className="text-[12.5px] text-ink-3">
      <a
        href={`${import.meta.env.BASE_URL}privacy/`}
        target="_blank"
        rel="noreferrer"
        className="underline-offset-2 hover:text-ink hover:underline"
        data-testid="settings-privacy-policy"
      >
        Privacy policy
      </a>
      <span aria-hidden> · </span>
      <a
        href={`${import.meta.env.BASE_URL}terms/`}
        target="_blank"
        rel="noreferrer"
        className="underline-offset-2 hover:text-ink hover:underline"
      >
        Terms
      </a>
    </p>
  );
  if (signedIn) return <AccountSection more={fold} policy={policy} />;
  return (
    <>
      <SettingsHeader title={isAccountMode() ? 'Account' : 'Data & privacy'} />
      <SettingsStack>
        <SettingsCard>
          {isAccountMode() && (
            <SettingsRow
              label={<span data-testid="settings-account-email">{user.email}</span>}
              control={<span className="text-[13px] text-ink-3">Kept in this browser</span>}
            />
          )}
          <SettingsRow
            label={
              <TextAction
                onClick={() => void working.run('export', 'Gathering your data…', downloadAll)}
                disabled={!!working.busy}
                testId="settings-export"
              >
                {working.busy === 'export' ? 'Gathering your data…' : 'Download my data'}
              </TextAction>
            }
          />
        </SettingsCard>
        {fold}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1" id="danger-zone">
          <DemoResetRow />
          <TextAction
            tone="bad"
            disabled={!!working.busy}
            onClick={() => {
              if (!confirm('Delete all Orbit data from this browser? This cannot be undone.')) return;
              void working.run('delete', 'Deleting your data…', async () => {
                await deleteAllData();
                await signOut();
                nav('/');
              });
            }}
            testId="settings-delete-data"
          >
            {working.busy === 'delete' ? 'Deleting…' : 'Delete all data'}
          </TextAction>
        </div>
        {policy}
      </SettingsStack>
    </>
  );
}

/** Replace everything with the demo: at the foot of Data & privacy, since it deletes what the student entered. */
function DemoResetRow() {
  const user = useSession().user!;
  const [busy, setBusy] = useState(false);
  return (
    <TextAction
      tone="quiet"
      disabled={busy}
      onClick={async () => {
        const prompt =
          demoResetPrompt(user) ??
          'Reload the demo from scratch? Changes you made to the demo data are lost.';
        if (!confirm(prompt)) return;
        setBusy(true);
        await loadDemo({ reset: true });
        location.assign(`${import.meta.env.BASE_URL}today`);
      }}
      testId="settings-reset-demo"
    >
      {busy ? 'Loading demo…' : 'Reset to demo'}
    </TextAction>
  );
}

/** A settings form while its saved values load: a label and a field per row, never a blank page. */
function FormLoading({ fields }: { fields: number }) {
  return (
    <div className="space-y-5 max-w-xl loading-in" role="status" aria-busy="true" aria-label="Loading">
      {Array.from({ length: fields }, (_, i) => (
        <div key={i} className="space-y-2" style={{ opacity: 1 - (i / fields) * 0.5 }}>
          <Skeleton className="h-3" style={{ width: ['28%', '36%', '22%', '32%', '26%', '30%'][i % 6] }} />
          <Skeleton className="h-9 w-full rounded-[10px]" />
        </div>
      ))}
    </div>
  );
}
