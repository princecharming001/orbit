import type {
  GoalKind,
  OwnWordsKey,
  Resume,
  TargetCompany,
  User,
  RecruitingGoals as UserGoals,
} from '@orbit/core';
import {
  AUTO_WARMUP_ENABLED,
  currentJobInput,
  GOAL_KINDS,
  OWN_WORDS_MAX,
  OWN_WORDS_QUESTIONS,
  ownWordsOf,
  PACING_ENABLED,
  parseCurrentJob,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Blocks,
  Check,
  ChevronDown,
  Cpu,
  FileText,
  Gauge,
  Link2,
  type LucideIcon,
  OctagonX,
  PenLine,
  ShieldCheck,
  Target,
  Telescope,
  Upload,
  UserRound,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { settingById } from '../chat/settingsMap';
import { AccountSection, ResumeProfileOffer } from '../components/account/AccountSettings';
import { SettingsBackLink } from '../components/BackLink';
import { MeetingLinkRow, MeetRow, ZoomRow } from '../components/CallAppRows';
import { keepLinkedInPick, linkedInCompanySuggestions } from '../components/CompanyChooser';
import { CompanyLogo } from '../components/CompanyLogo';
import { LinkedInLiveCard } from '../components/ConnectorCards';
import { EmailTypoHint } from '../components/EmailTypoHint';
import { GoogleAccounts, useGoogleReturn } from '../components/GoogleAccounts';
import { AppMark, IntegrationRow, RowStatus } from '../components/IntegrationRow';
import { openMorningBrief } from '../components/morningAsk';
import { BookingLinkRow, CalcomRow, CalendlyRow, FathomRow, MeetingAppRow } from '../components/NotesAppRows';
import { ResumeFacetList } from '../components/ResumeFacets';
import { ConnectedApps } from '../components/settings/ConnectedApps';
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
import { claudeRowState, claudeSentence, claudeState } from '../components/settings/claudeAvailability';
import { DataActions } from '../components/settings/DataActions';
import {
  activeKinds,
  DEFAULT_KINDS,
  KEEP_ONE_KIND,
  syncGoalKinds,
  toggleKind,
  visibleKinds,
} from '../components/settings/goalKinds';
import {
  CardFields,
  FLAT_ROWS,
  SectionHead,
  SettingsCard,
  SettingsHeader,
  SettingsRow,
  SettingsStack,
} from '../components/settings/kit';
import { LimitRow } from '../components/settings/LimitRow';
import { OutreachCoach } from '../components/settings/OutreachCoach';
import { PhoneSetting } from '../components/settings/PhoneSetting';
import { isUnsetZone, ZonePicker, zoneForProfile } from '../components/settings/ZonePicker';
import { WeeklyTargetSlider } from '../components/WeeklyTargetSlider';
import { suggestCompanies } from '../data/companies';
import { companyNote, splitCompanyInput, unknownCompanies } from '../data/companyInput';
import {
  cycleOptions,
  cycleProblem,
  gradYearChoices,
  INDUSTRY_OPTIONS,
  LOCATION_OPTIONS,
  listField,
  MAJOR_OPTIONS,
  ROLE_OPTIONS,
  suggestFrom,
  yearChoiceLabel,
} from '../data/options';
import {
  cleanLinkedInUrl,
  companyNameProblem,
  emailProblem,
  goalTextProblem,
  linkedInLinkProblem,
  NAME_MAX,
  nameProblem,
} from '../data/profileInput';
import { domainFollowsSchool, schoolDomainFor, suggestSchools } from '../data/schools';
import { db, type IntegrationAccount } from '../db/schema';
import { type Allowance, readAllowance, researchMode, researchSpend } from '../engine/deepResearch';
import { useFeature } from '../engine/features';
import { GOAL_KIND_LABELS, GOAL_KIND_TITLES, listGoals } from '../engine/goals';
import { COMPOSIO_LINE, useGoogleConnect } from '../engine/googleConnect';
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
  setHideEmptyProfiles,
  setOnlyActiveOnLinkedIn,
  setReadReplyTone,
  setSchedulingLink,
  splitList,
  updateLimits,
  updateProfile,
} from '../engine/settings';
import { addTargetCompanies } from '../engine/targets';
import { tickDemoWarmUps } from '../engine/warmupAuto';
import { fmtFailureTime } from '../integrations/anthropic';
import { currentGoogleToken, googleClientId } from '../integrations/google';
import { usesMockConnectors } from '../integrations/mockFlag';
import {
  callApi,
  googleRows,
  isAccountMode,
  isServerUser,
  startGoogleSignIn,
} from '../integrations/orbitApi';
import {
  envGoogleClientId,
  hasSavedKey,
  NO_KEY,
  readPrefs,
  subscribePrefs,
  writePrefs,
} from '../integrations/prefs';
import { useAccount } from '../state/account';
import { useSession } from '../state/session';
import {
  Button,
  ButtonLink,
  cx,
  Drawer,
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
  Working,
} from '../ui';
import { ChipsField } from '../ui/ChipsField';
import { Suggest } from '../ui/Suggest';
import { ProfilePage } from './profile/ProfilePage';
import { AiSettings } from './settings/AiSettings';
import { CostsSection } from './settings/Costs';
import { LaunchSection, useIsOwner } from './settings/Launch';
import { useAutosave } from './settings/useAutosave';
import { VoiceSection } from './settings/Voice';

/** The section with the LinkedIn import, the resume and the Claude key (its route keeps the older name). */
const INTEGRATIONS_LABEL = 'Integrations';

/**
 * Six sections, one job each. Settings hold what Orbit cannot decide for the student (who they are, what they are
 * going for, how much it lines up for them to send, what is connected, how they write, their account); everything else
 * is a default. Goals holds what they are going for and the morning brief; Sending limits holds the pace (first
 * messages a week, the daily limits, follow-ups) on a page of its own, not at the foot of Goals; Integrations holds the
 * LinkedIn warm-ups in LinkedIn's panel; Writing holds how drafts sound and what Orbit learned of their voice. What Orbit
 * remembers from chats works behind the scenes and is not a page here. Orbit never sends on its own, so there is
 * nothing to set about it.
 */
const BASE_SECTIONS = [
  ['profile', 'Profile'],
  ['goals', 'Goals'],
  ['limits', 'Sending limits'],
  ['integrations', INTEGRATIONS_LABEL],
  ['ai', 'AI'],
  ['style', 'Writing style'],
  ['privacy', 'Data & privacy'],
] as const;

const SECTION_ICONS: Record<string, LucideIcon> = {
  profile: UserRound,
  goals: Target,
  limits: Gauge,
  integrations: Blocks,
  ai: Cpu,
  style: PenLine,
  privacy: ShieldCheck,
  launch: OctagonX,
};

/**
 * The owner's stop buttons (sending, automatic sends, warm-ups, sign-ups) and feature switches, in the menu for the
 * owner's account only. Its address keeps the older name, `launch`; the runbook sends the owner here in an emergency.
 */
const LAUNCH_SECTION = ['launch', 'Stop buttons'] as const;

function sections(owner = false): readonly (readonly [string, string])[] {
  if (!isAccountMode()) return BASE_SECTIONS;
  return [
    ...BASE_SECTIONS.map(([k, l]) => (k === 'privacy' ? ([k, 'Account'] as const) : ([k, l] as const))),
    ...(owner ? [LAUNCH_SECTION] : []),
  ];
}

const SECTION_ALIASES: Record<string, string> = {
  writing: 'style',
  tone: 'style',
  // sections folded into others keep their old addresses
  voice: 'style',
  'voice-notes': 'style',
  // the pace and the daily limits have a section of their own (they sat at the foot of Goals); autopilot itself is
  // gone. Every old address for them lands on Sending limits
  autopilot: 'limits',
  outreach: 'limits',
  autonomy: 'limits',
  sending: 'limits',
  schedule: 'limits',
  pace: 'limits',
  account: 'privacy',
  data: 'privacy',
  'warm-ups': 'integrations',
  warmups: 'integrations',
  linkedin: 'integrations',
  google: 'integrations',
  connectors: 'integrations',
  // what the AI used and the student's own key
  claude: 'ai',
  usage: 'ai',
  'ai-usage': 'ai',
  'api-key': 'ai',
  // a page that is gone: what Orbit remembers works behind the scenes; its old address opens the profile. (Anyone
  // but the owner who opens `launch` lands on the profile too.)
  memory: 'profile',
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
  const owner = useIsOwner();
  const SECTIONS = sections(owner);
  // back from Zoom's sign-in (/settings?zoom=connected): the row that says how it went is under Integrations
  if (section !== 'integrations' && /[?&]zoom=/.test(search))
    return <Navigate to={`/settings/integrations${search}`} replace />;
  // the owner's cost view (plan 34 E3) is not listed: it opens at /settings/costs in account mode
  const hidden = section === 'costs' && isAccountMode();
  if (!hidden && !SECTIONS.some(([k]) => k === section))
    // the words a student might guess ("writing", "tone") go to the section that has them
    return (
      <Navigate
        to={`/settings/${SECTION_ALIASES[section] ?? 'profile'}${search}${hash || (ALIAS_SPOT[section] ? `#${ALIAS_SPOT[section]}` : SECTION_ALIASES[section] === 'limits' ? '#sending-limits' : '')}`}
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
            {section === 'profile' && <ProfileSection />}
            {section === 'goals' && <Goals />}
            {section === 'limits' && <SendingLimits />}
            {section === 'integrations' && <Integrations />}
            {section === 'ai' && <AiSettings />}
            {section === 'style' && <StyleCoach />}
            {section === 'privacy' && <Privacy />}
            {section === 'launch' && <LaunchSection />}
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

/**
 * Settings → Profile: the profile page (pages/profile), with the form that edits it in an "Edit profile" sheet. A link
 * from the chat to one field (/settings/profile#school) opens the sheet, so the field is there to scroll to.
 */
function ProfileSection() {
  const { hash } = useLocation();
  const nav = useNavigate();
  const wantsField = () => {
    const spot = settingById(decodeURIComponent(hash.replace(/^#/, '')));
    return spot?.section === 'profile' && !!spot.target;
  };
  const [editing, setEditing] = useState(wantsField);
  useEffect(() => {
    if (wantsField()) setEditing(true);
  }, [hash]);
  return (
    <>
      <ProfilePage onEdit={() => setEditing(true)} />
      <Drawer
        open={editing}
        onClose={() => {
          setEditing(false);
          if (hash) nav({ hash: '' }, { replace: true });
        }}
        title="Edit profile"
        width={640}
        testId="profile-sheet"
      >
        <Profile />
      </Drawer>
    </>
  );
}

/** The profile form, unchanged, in the Edit profile sheet: it saves as the student types. */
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
    // a link saved before links were checked (a script address, another site) reads as empty, never as a link
    linkedinUrl: cleanLinkedInUrl(user.linkedinUrl) ?? '',
    timezone: user.timezone,
  }));
  // the zone follows the city until the student picks one by hand; a zone that was never set (UTC) is filled from the
  // city, else from this browser, once (audit PL-19)
  const zoneByHand = useRef(false);
  useEffect(() => {
    if (!isUnsetZone(user.timezone)) return;
    const zone = zoneForProfile(
      user.currentCity,
      user.timezone,
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
    if (zone) setF((cur) => (isUnsetZone(cur.timezone) ? { ...cur, timezone: zone } : cur));
  }, [user.id]);
  // a profile link or photo LinkedIn fills in while this page is open shows up without a reload
  useEffect(() => {
    const clean = cleanLinkedInUrl(user.linkedinUrl);
    if (clean && !f.linkedinUrl) setF((cur) => ({ ...cur, linkedinUrl: clean }));
  }, [user.linkedinUrl]);
  // a stored value that is not a LinkedIn profile address is removed once seen here
  useEffect(() => {
    if (user.linkedinUrl && !cleanLinkedInUrl(user.linkedinUrl))
      void updateProfile(user.id, { linkedinUrl: '' }).catch(() => undefined);
  }, [user.id, user.linkedinUrl]);
  const nameMissing = !f.fullName.trim();
  // a name that is a link, or too long, is not saved either: the field says why
  const nameMessage = nameMissing ? undefined : nameProblem(f.fullName);
  const nameLength = Array.from(f.fullName).length;
  // an email or link that is not valid is not saved; the rest of the form still is, and the field says why
  const emailMessage = emailProblem(f.email);
  const linkMessage = linkedInLinkProblem(f.linkedinUrl);
  const state = useAutosave(
    f,
    (v) => {
      const { email, linkedinUrl, ...rest } = v;
      return updateProfile(user.id, {
        ...rest,
        // left out, an invalid email or link keeps the saved one
        ...(emailProblem(email) ? {} : { email }),
        ...(linkedInLinkProblem(linkedinUrl) ? {} : { linkedinUrl: linkedinUrl || undefined }),
        majors: splitList(v.majors),
        schoolDomain: v.schoolDomain || undefined,
        graduationYear: v.graduationYear || undefined,
        degree: v.degree || undefined,
      });
    },
    !nameMissing && !nameMessage,
  );
  const now = new Date();
  // seniors and recent graduates are here too, and so are the years a master's or a PhD runs to
  const years = gradYearChoices(now, f.degree || undefined, f.graduationYear || undefined);
  // the school email domain follows the school unless the student wrote it: the domain of the school last seen here
  const schoolSeen = useRef(user.school);
  useEffect(() => {
    if (f.school === schoolSeen.current) return;
    const school = f.school;
    let stale = false;
    void (async () => {
      const next = await schoolDomainFor(school);
      // a school the list does not know (half typed) changes nothing
      if (stale || !next) return;
      const had = await schoolDomainFor(schoolSeen.current);
      if (stale) return;
      schoolSeen.current = school;
      setF((cur) =>
        domainFollowsSchool(cur.schoolDomain, cur.email, had) && cur.schoolDomain !== next
          ? { ...cur, schoolDomain: next }
          : cur,
      );
    })();
    return () => {
      stale = true;
    };
  }, [f.school]);
  return (
    <>
      {/* the sheet's title says what this is; how saving stands sits at its top */}
      <div className="-mt-2 mb-4 flex justify-end">
        <SaveState state={state} held={nameMissing ? 'Add your name to save.' : 'Fix your name to save.'} />
      </div>
      <SettingsStack>
        <SettingsCard title="You">
          <CardFields>
            <div className="@[40rem]:col-span-2">
              <Label htmlFor="profile-name-input">Full name</Label>
              <Input
                id="profile-name-input"
                value={f.fullName}
                onChange={(e) => setF({ ...f, fullName: e.target.value })}
                maxLength={NAME_MAX}
                autoComplete="name"
                aria-invalid={nameMissing || !!nameMessage}
                aria-describedby={nameMissing || nameMessage ? 'profile-name-error' : undefined}
                title={f.fullName}
                data-testid="profile-name"
              />
              {nameMissing && (
                <p id="profile-name-error" className="text-[12px] text-bad mt-1">
                  Your name is used to sign every message. Add it to save.
                </p>
              )}
              {nameMessage && (
                <p
                  id="profile-name-error"
                  className="text-[12px] text-bad mt-1"
                  data-testid="profile-name-error"
                >
                  {nameMessage} Your last good one stays saved.
                </p>
              )}
              {nameLength >= 40 && (
                <p
                  className="text-[12px] text-ink-3 mt-1 text-right tabular"
                  data-testid="profile-name-count"
                >
                  {nameLength} of {NAME_MAX}
                </p>
              )}
            </div>
            <div>
              <Label htmlFor="profile-email">Email</Label>
              <Input
                id="profile-email"
                type="email"
                value={f.email}
                onChange={(e) => setF({ ...f, email: e.target.value })}
                aria-invalid={!!emailMessage}
                aria-describedby={emailMessage ? 'profile-email-error' : undefined}
                autoComplete="email"
                data-testid="profile-email"
              />
              {emailMessage ? (
                <p
                  id="profile-email-error"
                  className="mt-1 text-[12px] text-bad"
                  data-testid="profile-email-error"
                >
                  {emailMessage} Your last good one stays saved.
                </p>
              ) : (
                <EmailTypoHint email={f.email} onFix={(email) => setF({ ...f, email })} />
              )}
            </div>
            <div>
              <Label htmlFor="profile-linkedin">LinkedIn profile link</Label>
              <Input
                id="profile-linkedin"
                value={f.linkedinUrl}
                onChange={(e) => setF({ ...f, linkedinUrl: e.target.value })}
                placeholder="linkedin.com/in/your-name"
                aria-invalid={!!linkMessage}
                aria-describedby={linkMessage ? 'profile-linkedin-error' : undefined}
                autoComplete="off"
                data-testid="profile-linkedin"
              />
              {linkMessage && (
                <p
                  id="profile-linkedin-error"
                  className="mt-1 text-[12px] text-bad"
                  data-testid="profile-linkedin-error"
                >
                  {linkMessage} Your last good one stays saved.
                </p>
              )}
            </div>
            <div>
              <Label htmlFor="profile-city">City</Label>
              <Input
                id="profile-city"
                value={f.currentCity}
                onChange={(e) => {
                  // the time zone follows the city when Orbit knows it, unless it was just chosen by hand
                  const zone = zoneByHand.current
                    ? undefined
                    : zoneForProfile(e.target.value, f.timezone, undefined);
                  setF({ ...f, currentCity: e.target.value, ...(zone ? { timezone: zone } : {}) });
                }}
              />
            </div>
            <div>
              <Label htmlFor="profile-tz">Time zone</Label>
              <ZonePicker
                id="profile-tz"
                value={f.timezone}
                onChange={(timezone) => {
                  zoneByHand.current = true;
                  setF({ ...f, timezone });
                }}
              />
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
                suggest={(q) => suggestSchools(q, 8, { email: f.email })}
                minChars={2}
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
                    {y} ({yearChoiceLabel(y, f.degree || undefined, now)} now)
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

const roles = listField(ROLE_OPTIONS);
const industries = listField(INDUSTRY_OPTIONS);
const locations = listField(LOCATION_OPTIONS);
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
  const companyProblem = companyNameProblem(company);
  // what they are working toward (Recruiting, Fundraising, ...), the same goals setup made; recruiting while none exist
  const goalRows = useLiveQuery(() => listGoals(user.id), [user.id]);
  const kinds = goalRows ? activeKinds(goalRows) : undefined;
  const [kindNote, setKindNote] = useState<string>();
  const [kindBusy, setKindBusy] = useState(false);
  const toggleGoalKind = async (kind: GoalKind) => {
    if (!kinds || kindBusy) return;
    const { next, blocked } = toggleKind(kinds, kind);
    setKindNote(blocked ? KEEP_ONE_KIND : undefined);
    if (blocked) return;
    setKindBusy(true);
    try {
      await syncGoalKinds(user, next);
    } catch (e) {
      setKindNote(e instanceof Error ? e.message : 'That did not save. Try again.');
    } finally {
      setKindBusy(false);
    }
  };
  // the cycle and the kinds of work are for recruiting; they show whenever it is on (and while this is still loading)
  const recruiting = !kinds || kinds.includes('recruiting');
  const [moreKinds, setMoreKinds] = useState(false);
  const shownKinds = visibleKinds(kinds ?? DEFAULT_KINDS, moreKinds);
  const hasMoreKinds = shownKinds.length < GOAL_KINDS.length || moreKinds;
  const [workNote, setWorkNote] = useState<string>();
  // the cycles to offer fit the date and the student's year (a senior is shown full-time first)
  const cycles = useMemo(() => cycleOptions(new Date(), user.graduationYear), [user.graduationYear]);
  // a gentle word about a cycle that reads like nothing ("banana"), once they leave the box; it never blocks saving
  const [cycleTouched, setCycleTouched] = useState(false);
  const cycleNote = cycleTouched ? cycleProblem(f.cycleLabel) : undefined;
  const toast = useToast();
  // "Evercore, Lazard" adds two companies
  const addCompany = async (picked?: string) => {
    // take the text now and clear the box at once, so a company typed while this one saves is kept
    const value = picked ?? company;
    // a link or an email address is not a company: it stays in the box, with the line saying why under it
    if (!picked && companyNameProblem(value)) return;
    setCompany('');
    // a name longer than a company's is not added (a pasted paragraph is not a company)
    const { ok, tooLong } = splitCompanyInput(value);
    let r: Awaited<ReturnType<typeof addTargetCompanies>>;
    try {
      r = await addTargetCompanies(user.id, ok.join('\n'));
    } catch (e) {
      setCompany((current) => current || value);
      throw e;
    }
    // one that Orbit has never heard of is added as typed, with a word to check the spelling (a pick is a known one)
    const unknown = picked ? [] : await unknownCompanies(r.added);
    const text = companyNote({ duplicates: r.duplicates, tooLong, unknown });
    if (text) toast.push({ text, ttl: 6000 });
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
              <Label>What you're working toward</Label>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Goals" data-testid="goals-kinds">
                {shownKinds.map((k) => {
                  const on = !!kinds?.includes(k);
                  return (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={on}
                      disabled={!kinds || kindBusy}
                      title={GOAL_KIND_TITLES[k]}
                      onClick={() => void toggleGoalKind(k)}
                      className={cx(
                        'h-9 px-3.5 rounded-[6px] border text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 disabled:opacity-60',
                        on
                          ? 'bg-ink text-white border-ink'
                          : 'bg-canvas border-line text-ink-2 hover:bg-canvas-2 hover:text-ink',
                      )}
                      data-testid={`settings-goal-${k}`}
                    >
                      {GOAL_KIND_LABELS[k]}
                    </button>
                  );
                })}
                {/* the goals a student rarely has (a startup's, a hiring manager's) wait behind one button */}
                {hasMoreKinds && (
                  <button
                    type="button"
                    aria-expanded={moreKinds}
                    onClick={() => setMoreKinds((v) => !v)}
                    className="h-9 px-3 rounded-[6px] text-[13px] text-ink-3 underline-offset-2 hover:text-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25"
                    data-testid="goals-more"
                  >
                    {moreKinds ? 'Fewer goals' : 'More goals'}
                  </button>
                )}
              </div>
              {kindNote ? (
                <p className="mt-1.5 text-[12.5px] text-ink-3" role="status" data-testid="goals-kinds-note">
                  {kindNote}
                </p>
              ) : null}
            </div>
            {recruiting && (
              <>
                <div className="@[40rem]:col-span-2">
                  <Label htmlFor="goals-cycle">Recruiting cycle</Label>
                  {/* focusout bubbles: leaving the box says the cycle is done */}
                  <div onBlur={() => setCycleTouched(true)}>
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
                  {cycleNote ? (
                    <p className="mt-1.5 text-[12.5px] text-ink-3" data-testid="goals-cycle-note">
                      {cycleNote}
                    </p>
                  ) : null}
                </div>
                <div className="@[40rem]:col-span-2">
                  <Label>What kind of work</Label>
                  <FunctionPicker
                    value={f.targetFunctions}
                    onChange={(targetFunctions) => {
                      // setup asks for one, so the last one cannot be switched off here either
                      if (!targetFunctions.length) {
                        setWorkNote('Keep at least one kind of work on.');
                        return;
                      }
                      setWorkNote(undefined);
                      setF({ ...f, targetFunctions });
                    }}
                    testIdPrefix="settings-fn"
                  />
                  {workNote ? (
                    <p
                      className="mt-1.5 text-[12.5px] text-ink-3"
                      role="status"
                      data-testid="goals-work-note"
                    >
                      {workNote}
                    </p>
                  ) : null}
                </div>
              </>
            )}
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
            <TextAction onClick={() => void addCompany()} disabled={!company.trim() || !!companyProblem}>
              Add
            </TextAction>
          </div>
          {companyProblem ? (
            <p className="pb-2 text-[12.5px] text-bad" role="alert" data-testid="goals-company-error">
              {companyProblem}
            </p>
          ) : null}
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
  // what you want is words: a link (a LinkedIn profile, a job page) is not saved there, and the field says where it goes
  const aimMessage = goalTextProblem(f.aim);
  const state = useAutosave(
    f,
    (v) =>
      saveOwnWords(user, {
        ...Object.fromEntries(OWN_WORDS_ORDER.map((k) => [k, v[k]])),
        currentJob: parseCurrentJob(v.currentJob),
      }),
    !aimMessage,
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
          aria-invalid={k === 'aim' && !!aimMessage}
          aria-describedby={k === 'aim' && aimMessage ? 'goals-aim-error' : undefined}
          data-testid={`goals-${k}`}
        />
        {k === 'aim' && aimMessage && (
          <p id="goals-aim-error" className="mt-1 text-[12px] text-bad" data-testid="goals-aim-error">
            {aimMessage} Your last good one stays saved.
          </p>
        )}
      </div>
    );
  };
  return (
    <SettingsCard
      title="In your own words"
      aside={<SaveState state={state} held="Take the link out of your goal to save." quiet />}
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
  const { user } = useSession();
  const connects = useFeature('google_via_composio', user?.id);
  return connects ? <GoogleConnectRow /> : <GoogleSignInRow />;
}

/**
 * Google where mail and calendar are connected through Composio, after a sign-in that gave a name only: what is
 * connected, the way to connect what is not, and Disconnect. An account that gave its mail to Orbit's own app before
 * stays as it is, and may move over.
 */
function GoogleConnectRow() {
  const toast = useToast();
  const panel = useConnectorPanel('google');
  const c = useGoogleConnect('settings');
  const [confirming, setConfirming] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const g = c.account;
  const mail = c.known && c.next !== 'google' && c.next !== 'mail';
  const signedOut = !!g && g.via === 'composio' && g.status !== 'active';
  useConnectorReport('google', {
    name: 'Google',
    connected: mail,
    lastSyncedAt: g?.lastSyncedAt ?? undefined,
  });
  const disconnect = async () => {
    if (!g?.id) return;
    setLeaving(true);
    const r = await callApi('/google/accounts/disconnect', { id: g.id });
    setLeaving(false);
    setConfirming(false);
    if (r.ok) toast.push({ text: 'Google is disconnected. Imported mail stays.', tone: 'good' });
    else toast.push({ text: r.message, tone: 'bad', ttl: 8000 });
    await refreshSyncStatus().catch(() => undefined);
  };
  const label = c.next === 'calendar' ? 'Connect Calendar' : signedOut ? 'Connect again' : 'Connect Gmail';
  return (
    <ConnectorRow
      testId="google-connect"
      mark={<AppMark logo="google.com">G</AppMark>}
      name="Google"
      line={GOOGLE_LINE}
      panel={panel}
      panelLine={COMPOSIO_LINE}
      state={
        !c.known
          ? undefined
          : signedOut
            ? { tone: 'warn', label: 'Signed out' }
            : !mail
              ? { tone: 'warn', label: 'Not connected' }
              : c.next === 'calendar'
                ? { tone: 'warn', label: 'Calendar not connected' }
                : { tone: 'good', label: 'Connected' }
      }
    >
      <PanelBody
        status={
          c.known && (
            <RowStatus tone={mail ? 'good' : signedOut ? 'bad' : 'muted'} testId="google-connect-status">
              {mail
                ? `Connected${g?.email ? ` as ${g.email}` : ''}`
                : signedOut
                  ? 'Signed out by Google'
                  : 'Gmail is not connected'}
              {g?.lastSyncedAt ? ` · synced ${relDate(g.lastSyncedAt)}` : ''}
            </RowStatus>
          )
        }
        actions={
          c.next || c.mayMove ? (
            <Button
              size="sm"
              variant={c.next ? 'primary' : 'secondary'}
              onClick={() => void c.start()}
              disabled={c.busy}
              data-testid="google-connect-start"
            >
              {c.busy ? <Spinner /> : c.next ? label : 'Move to Composio'}
            </Button>
          ) : undefined
        }
      >
        {c.problem && (
          <p className="text-[12.5px] text-bad" role="alert" data-testid="google-connect-problem">
            {c.problem}
          </p>
        )}
        {g?.via === 'composio' &&
          (confirming ? (
            <span className="inline-flex flex-wrap items-center gap-x-3 text-[12.5px] text-ink-3">
              Imported mail stays.
              <TextAction
                tone="bad"
                onClick={() => void disconnect()}
                disabled={leaving}
                testId="google-connect-disconnect-confirm"
              >
                {leaving ? 'Disconnecting…' : 'Disconnect'}
              </TextAction>
              <TextAction tone="quiet" onClick={() => setConfirming(false)}>
                Keep it
              </TextAction>
            </span>
          ) : (
            <TextAction tone="bad" onClick={() => setConfirming(true)} testId="google-connect-disconnect">
              Disconnect
            </TextAction>
          ))}
        <ReplyToneRow />
      </PanelBody>
    </ConnectorRow>
  );
}

function GoogleSignInRow() {
  const [status, setStatus] = useState(() => syncStatusNow());
  const panel = useConnectorPanel('google');
  useGoogleReturn();
  useEffect(() => subscribeSyncStatus(setStatus), []);
  useEffect(() => {
    void refreshSyncStatus().catch(() => undefined);
  }, []);
  const g = googleStatus(status);
  // a student may have added more Google accounts: the list shows each; the row's own word is the sign-in account's
  const rows = googleRows(status?.integrations);
  const several = rows.length > 1;
  // the same answer the reply line on People and Drafts gives (engine/checkReplies replySources)
  const signedOut = googleSignedOut(status);
  // one of the added accounts needs signing in again: the row says so, though mail and replies go on from the main one
  const attention =
    !signedOut && rows.some((r) => !r.isPrimary && ['needs_reauth', 'error'].includes(r.status));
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
      state={
        signedOut
          ? { tone: 'warn', label: 'Signed out' }
          : attention
            ? { tone: 'warn', label: 'Needs attention' }
            : { tone: 'good', label: 'Connected' }
      }
    >
      <PanelBody
        status={
          several ? undefined : signedOut ? (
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
          !several && signedOut ? (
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
        {!several && signedOut && (
          <p className="text-[12.5px] text-ink-3">Sign in again to keep mail and calendar syncing.</p>
        )}
        <GoogleAccounts rows={rows} onSignInAgain={() => startGoogleSignIn()} />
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
  // no Google sign-in in this copy: no row that can only say "Not available" (setup leaves the Gmail step out the same way)
  if (!offered) return null;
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
const SOURCE_IDS = ['google', 'linkedin'];
const MORE_IDS = ['fathom', 'granola', 'fireflies', 'wispr', 'zoom', 'meet', 'calcom', 'calendly'];

/**
 * Integrations, the way a connectors page reads: Sources (Google and LinkedIn) with how many are connected; the
 * meeting notetakers, call apps and booking apps folded under More sources, open whenever one of them is connected;
 * Orbit's AI last; and when something synced, when. A link to a setting kept in an app's panel (`#warm-ups`,
 * `#booking-link`, `#claude`) opens that panel.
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
          <LinkedInLiveCard
            user={user}
            settings={
              <>
                <LinkedInWarmUps />
                <LinkedInProfiles />
              </>
            }
          />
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
        <ConnectedApps userId={user.id} />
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
  // the count left follows each research run
  const spend = useLiveQuery(() => (user ? researchSpend(user.id) : undefined), [user?.id]);
  const [left, setLeft] = useState<Allowance>();
  // where nothing can research anyone (no research service in this copy), "15 left" would promise what cannot happen
  const [cannot, setCannot] = useState(false);
  useEffect(() => {
    if (user)
      void readAllowance(user)
        .then(setLeft)
        .catch(() => undefined);
  }, [user?.id, spend?.runs]);
  useEffect(() => {
    if (user)
      void researchMode(user)
        .then((m) => setCannot(m.kind === 'off' && m.reason === 'unconfigured'))
        .catch(() => undefined);
  }, [user?.id]);
  if (!user || cannot) return null;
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
      />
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
  const keySaved = hasSavedKey(prefs);
  // one true statement about whether Claude works here, the same one the chat home and the landing page give
  const claude = claudeState();
  const on = claude === 'key' || claude === 'included';
  return (
    <ConnectorRow
      testId="settings-claude"
      mark={<AppMark logo="claude.ai">AI</AppMark>}
      name="Claude"
      line={
        on
          ? 'Writes your drafts and answers in the chat.'
          : claude === 'rejected'
            ? 'Your key was not accepted.'
            : claude === 'paused'
              ? 'Paused for now. Drafts use templates.'
              : claude === 'off'
                ? 'Off for the chat.'
                : 'Not turned on here. Drafts come from templates.'
      }
      panel={panel}
      state={claudeRowState(claude)}
    >
      <PanelBody
        status={
          <RowStatus testId="ai-chat-row">
            {on ? (
              <>
                <Check size={12} /> {keySaved ? 'Key saved.' : 'Built in.'}
              </>
            ) : (
              claudeSentence(claude)
            )}
          </RowStatus>
        }
        actions={
          <>
            <ButtonLink size="sm" to="/settings/ai" data-testid="ai-settings-link">
              AI settings
            </ButtonLink>
            {keySaved && (
              <Button size="sm" onClick={() => setPrefs(writePrefs(NO_KEY))} data-testid="ai-remove-key">
                {claude === 'rejected' ? 'Remove key' : 'Use built-in'}
              </Button>
            )}
          </>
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
      <div className="space-y-5 pb-10">
        <OutreachCoach user={user} />
        <VoiceSection />
      </div>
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
          label="Warm up before connecting with strangers"
          description="Two days at most: a profile view and a like, then the connection request."
          control={
            <Switch
              checked={settings.warmUpEnabled}
              onChange={(on) => upd({ warmUpEnabled: on })}
              label="Warm up before connecting with strangers on LinkedIn"
            />
          }
        />
        {/* shown where Orbit can run a warm-up: an Orbit account, or the sample student (AUTO_WARMUP_ENABLED in core) */}
        {AUTO_WARMUP_ENABLED &&
          settings.warmUpEnabled &&
          (isServerUser(user.id) || usesMockConnectors(user.id)) && (
            <PanelRow
              label="Run warm-ups for me"
              description="One press of Warm up and Orbit runs it from your LinkedIn, the request included. Off, the steps are yours."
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

/**
 * Which LinkedIn profiles are worth listing, in LinkedIn's panel: empty ones are hidden unless the student says
 * otherwise; leaving out people who never post is theirs to ask for, since it reads LinkedIn.
 */
function LinkedInProfiles() {
  const { user, settings } = useLimitSettings();
  if (!settings) return null;
  return (
    <PanelSection title="Profiles" testId="settings-profiles">
      <div className="divide-y divide-line-2">
        <PanelRow
          label="Hide empty profiles"
          description="No photo, no headline or nothing filled in. Anyone you have talked to stays."
          control={
            <Switch
              checked={settings.hideEmptyProfiles !== false}
              onChange={(on) => void setHideEmptyProfiles(user.id, on)}
              label="Hide empty LinkedIn profiles"
              data-testid="settings-empty-profiles"
            />
          }
        />
        {isServerUser(user.id) && (
          <PanelRow
            label="Only people active on LinkedIn"
            description="Find people leaves out anyone with no post in a year. Searches take longer, and people who answer but never post are left out too."
            control={
              <Switch
                checked={settings.onlyActiveOnLinkedIn === true}
                onChange={(on) => void setOnlyActiveOnLinkedIn(user.id, on)}
                label="Only people active on LinkedIn"
                data-testid="settings-only-active"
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

/** What a number means and how far it goes, in one line: "The most Orbit lines up in a day, 1 to 15." */
const limitHelp = (what: string, [lo, hi]: readonly [number, number]) => `${what}, ${lo} to ${hi}.`;

/**
 * Sending limits, a section of its own (the numbers used to sit at the foot of a 2,000 px Goals page): first messages
 * a week on the slider (one line only when it runs past the daily limits), then the three limits. They have sensible
 * defaults; most students never change them. Orbit lines messages up and the student sends each one, so these are how
 * much it lines up, never how much goes out by itself.
 */
function SendingLimits() {
  const { user, settings, upd } = useLimitSettings();
  if (!settings) return <FormLoading fields={4} />;
  return (
    <>
      <SettingsHeader
        title="Sending limits"
        description="How much Orbit lines up for you to send. The defaults suit most students."
      />
      <SettingsStack>
        <SettingsCard id="pace" data-testid="limits-advanced">
          <SettingsRow stack label="First messages a week">
            <WeeklyTargetSlider
              id="lim-week"
              value={settings.weeklyOutreachTarget}
              onChange={(v) => upd({ weeklyOutreachTarget: v })}
              testId="settings-weekly"
              plain
            />
          </SettingsRow>
          {/* each number says what it may be, and says so when what was typed was not (it is never changed silently) */}
          {/* the daily caps fed pacing's plans; with pacing off (PACING_ENABLED in core) Gmail's and LinkedIn's own
              limits hold and these stay stored but unshown */}
          {PACING_ENABLED && (
            <LimitRow
              id="lim-gmail"
              label="Emails a day"
              range={LIMIT_RANGES.dailySendCapGmail}
              help={limitHelp('The most Orbit lines up in a day', LIMIT_RANGES.dailySendCapGmail)}
              value={settings.dailySendCapGmail}
              onChange={(v) => upd({ dailySendCapGmail: v })}
              className={LIMIT_FIELD}
            />
          )}
          {PACING_ENABLED && (
            <LimitRow
              id="lim-li"
              label="LinkedIn messages a day"
              range={LIMIT_RANGES.dailySendCapLinkedin}
              help={limitHelp('The most Orbit lines up in a day', LIMIT_RANGES.dailySendCapLinkedin)}
              value={settings.dailySendCapLinkedin}
              onChange={(v) => upd({ dailySendCapLinkedin: v })}
              className={LIMIT_FIELD}
            />
          )}
          <LimitRow
            id="lim-bumps"
            label="Follow-ups when nobody replies"
            range={LIMIT_RANGES.maxBumps}
            help={limitHelp('How many nudges Orbit suggests', LIMIT_RANGES.maxBumps)}
            value={settings.maxBumps}
            onChange={(v) => upd({ maxBumps: v })}
            className={LIMIT_FIELD}
          />
        </SettingsCard>
      </SettingsStack>
    </>
  );
}

/**
 * Account (or, kept in this browser, Data & privacy): only what a student needs here. Who is signed in and Sign out,
 * Download my data, and at the foot a quiet way to delete, then the policy in one line. What leaves the browser is
 * the privacy policy's to say, not a fold here.
 */
function Privacy() {
  const { user } = useSession();
  const account = useAccount();
  if (!user) return null;
  // signed in to an Orbit account: the account's own page (sign out, download, delete) is the one copy
  const signedIn = isAccountMode() && account.signedIn;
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
  if (signedIn) return <AccountSection policy={policy} />;
  return (
    <>
      <SettingsHeader title={isAccountMode() ? 'Account' : 'Data & privacy'} />
      <SettingsStack>
        <DataActions policy={policy} showEmail={isAccountMode()} />
      </SettingsStack>
    </>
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
