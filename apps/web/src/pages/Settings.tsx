import type { Resume, User, RecruitingGoals as UserGoals } from '@orbit/core';
import { AUTO_WARMUP_ENABLED } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Blocks,
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  FileText,
  Link2,
  type LucideIcon,
  PenLine,
  ShieldCheck,
  Target,
  Upload,
  UserRound,
  ZoomIn,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Navigate, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { settingById } from '../chat/settingsMap';
import { AccountSection, ResumeProfileOffer } from '../components/account/AccountSettings';
import { SettingsBackLink } from '../components/BackLink';
import { MeetingLinkRow, MeetRow, ZoomRow } from '../components/CallAppRows';
import { LinkedInLiveCard } from '../components/ConnectorCards';
import { EmailTypoHint } from '../components/EmailTypoHint';
import { GoogleAccounts, useGoogleReturn } from '../components/GoogleAccounts';
import { AppMark, IntegrationRow, RowStatus } from '../components/IntegrationRow';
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
  TileGroup,
  useConnectorPanel,
} from '../components/settings/Connector';
import { claudeRowState, claudeSentence, claudeState } from '../components/settings/claudeAvailability';
import { DataActions } from '../components/settings/DataActions';
import { ExtensionRow } from '../components/settings/ExtensionRow';
import { CardFields, SettingsCard, SettingsHeader, SettingsStack } from '../components/settings/kit';
import { OutreachCoach } from '../components/settings/OutreachCoach';
import { PhoneSetting } from '../components/settings/PhoneSetting';
import { isUnsetZone, ZonePicker, zoneForProfile } from '../components/settings/ZonePicker';
import {
  gradYearChoices,
  INDUSTRY_OPTIONS,
  LOCATION_OPTIONS,
  listField,
  MAJOR_OPTIONS,
  ROLE_OPTIONS,
  yearChoiceLabel,
} from '../data/options';
import {
  cleanLinkedInUrl,
  emailProblem,
  linkedInLinkProblem,
  NAME_MAX,
  nameProblem,
} from '../data/profileInput';
import { domainFollowsSchool, schoolDomainFor, suggestSchools } from '../data/schools';
import { db, type IntegrationAccount } from '../db/schema';
import { type Allowance, readAllowance, researchMode, researchSpend } from '../engine/deepResearch';
import { DEMO_USER_ID } from '../engine/demoUser';
import { useFeature } from '../engine/features';
import { COMPOSIO_LINE, useGoogleConnect } from '../engine/googleConnect';
import { connectAndSyncGoogle, disconnectGoogleAccount, markGoogleNeedsReauth } from '../engine/integrations';
import { isBrowserOnly } from '../engine/ownProfile';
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
  setHideEmptyProfiles,
  setOnlyActiveOnLinkedIn,
  setReadReplyTone,
  setSchedulingLink,
  splitList,
  updateLimits,
  updateProfile,
} from '../engine/settings';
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
import { envGoogleClientId, readPrefs, subscribePrefs, writePrefs } from '../integrations/prefs';
import { useAccount } from '../state/account';
import { useSession } from '../state/session';
import {
  Button,
  cx,
  Drawer,
  Input,
  Label,
  PageHeader,
  relDate,
  Select,
  Skeleton,
  Spinner,
  Switch,
  useToast,
  Working,
} from '../ui';
import { ChipsField } from '../ui/ChipsField';
import { Suggest } from '../ui/Suggest';
import { ProfilePage } from './profile/ProfilePage';
import { AdminSection } from './settings/Admin';
import { AiPanel } from './settings/AiSettings';
import { GoalsPage } from './settings/GoalsPage';
import { useIsOwner } from './settings/Launch';
import { useAutosave } from './settings/useAutosave';

/** The section with the LinkedIn import, the resume and the Claude key (its route keeps the older name). */
const INTEGRATIONS_LABEL = 'Integrations';

/**
 * One job each. Settings hold what Orbit cannot decide for the student (who they are, what they are
 * going for, how much it lines up for them to send, what is connected, how they write, their account); everything else
 * is a default. Goals holds what they are going for, the pace (first messages a
 * week, follow-ups) and the morning brief; Integrations holds the LinkedIn warm-ups in LinkedIn's panel; Writing holds how drafts sound and what Orbit learned of their voice. What Orbit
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
  admin: ChartNoAxesColumn,
};

/** The owner's dashboard, what students said, and the stop buttons, in the menu for the owner's account only. */
const ADMIN_SECTION = ['admin', 'Admin'] as const;

function sections(owner = false): readonly (readonly [string, string])[] {
  if (!isAccountMode()) return BASE_SECTIONS;
  return [
    ...BASE_SECTIONS.map(([k, l]) => (k === 'privacy' ? ([k, 'Account'] as const) : ([k, l] as const))),
    ...(owner ? [ADMIN_SECTION] : []),
  ];
}

const SECTION_ALIASES: Record<string, string> = {
  writing: 'style',
  tone: 'style',
  // sections folded into others keep their old addresses
  voice: 'style',
  'voice-notes': 'style',
  // the pace and the limits are a card in Goals; autopilot itself is gone. Every old address for them lands there
  limits: 'goals',
  autopilot: 'goals',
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
  // what the AI used and the student's own key: the AI row's panel
  ai: 'integrations',
  claude: 'integrations',
  usage: 'integrations',
  'ai-usage': 'integrations',
  'api-key': 'integrations',
  // the owner's page had these two addresses; anyone else who opens one, or `admin`, lands on the profile
  launch: 'admin',
  costs: 'admin',
  // a page that is gone: what Orbit remembers works behind the scenes; its old address opens the profile
  memory: 'profile',
};

/**
 * An old address that named one setting opens at it: the warm-ups open in LinkedIn's panel, the sending limits at
 * their card in Goals, the AI in its panel.
 */
const ALIAS_SPOT: Record<string, string> = {
  'warm-ups': 'warm-ups',
  warmups: 'warm-ups',
  ...Object.fromEntries(['ai', 'claude', 'usage', 'ai-usage', 'api-key'].map((k) => [k, 'ai-usage'])),
  // every old address that lands in Goals was for the pace or the limits
  ...Object.fromEntries(
    Object.keys(SECTION_ALIASES)
      .filter((k) => SECTION_ALIASES[k] === 'goals')
      .map((k) => [k, 'weekly-target']),
  ),
};

/** Where an old address goes: its section, at the setting the link named, else the one the address is for. */
function aliasTo(section: string, search: string, hash: string): string {
  const spot = ALIAS_SPOT[section];
  const named = settingById(decodeURIComponent(hash.replace(/^#/, '')));
  return `/settings/${SECTION_ALIASES[section] ?? 'profile'}${search}${spot && !named ? `#${spot}` : hash}`;
}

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
  if (!SECTIONS.some(([k]) => k === section))
    // the words a student might guess ("writing", "tone") go to the section that has them
    return <Navigate to={aliasTo(section, search, hash)} replace />;
  return (
    <div>
      {/* back to the page Settings was opened from, whichever section was read on the way */}
      <SettingsBackLink />
      <PageHeader title="Settings" />
      <div className="grid grid-cols-1 @3xl:grid-cols-[208px_minmax(0,1fr)] gap-x-10 gap-y-6 items-start">
        {/* on a phone the sections are one menu, not three rows of buttons */}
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
            {section === 'integrations' && <Integrations />}
            {section === 'style' && <StyleCoach />}
            {section === 'privacy' && <Privacy />}
            {section === 'admin' && <AdminSection />}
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

const _roles = listField(ROLE_OPTIONS);
const _industries = listField(INDUSTRY_OPTIONS);
const _locations = listField(LOCATION_OPTIONS);
function Goals() {
  const user = useSession().user!;
  // null: no goals saved yet (the first tap saves them); undefined: still reading
  const goals = useLiveQuery(async () => (await db.goals.get(user.id)) ?? null, [user.id]);
  const tcs =
    useLiveQuery(() => db.targetCompanies.where('userId').equals(user.id).toArray(), [user.id]) ?? [];
  if (goals === undefined) return <FormLoading fields={5} />;
  return <GoalsPage goals={goals ?? noGoals(user.id)} tcs={tcs} />;
}

const noGoals = (userId: string): UserGoals => ({
  userId,
  cycleLabel: '',
  targetRoles: [],
  targetFunctions: [],
  targetIndustries: [],
  targetLocations: [],
  ambition: 2,
});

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

/**
 * Integrations, four groups of tiles: the network, call notes, booking, and Orbit's AI. A link to a setting kept in
 * an app's panel (`#warm-ups`, `#booking-link`, `#claude`) opens that panel.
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
        <TileGroup title="Your network" testId="integrations-loading">
          {['google', 'linkedin'].map((id) => (
            <Skeleton key={id} className="mx-auto mb-[33px] h-[76px] w-[76px] !rounded-[17px]" />
          ))}
        </TileGroup>
      </>
    );
  return (
    <ConnectorPanels open={open} onOpen={setOpen}>
      <IntegrationsList user={user} google={accountsQ.find((a) => a.provider === 'google')} />
    </ConnectorPanels>
  );
}

function IntegrationsList({ user, google }: { user: User; google?: IntegrationAccount }) {
  const scheduling = (
    <PanelSection title="Links in your messages">
      <BookingLinkRow user={user} />
      <MeetingLinkRow user={user} />
    </PanelSection>
  );
  return (
    <div className="pb-10" data-testid="settings-integrations">
      <SettingsHeader title="Integrations" />
      <div className="space-y-10">
        <TileGroup title="Your network" testId="settings-sources">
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
          <ExtensionRow user={user} />
        </TileGroup>
        <TileGroup title="Call notes" testId="settings-call-notes">
          <MeetRow user={user} settings={scheduling} />
          <ZoomRow user={user} settings={scheduling} />
          <FathomRow user={user} />
          <MeetingAppRow user={user} app="granola" />
          <MeetingAppRow user={user} app="fireflies" />
          <MeetingAppRow user={user} app="wispr" />
        </TileGroup>
        <TileGroup title="Booking" testId="settings-booking">
          <CalcomRow user={user} settings={scheduling} />
          <CalendlyRow user={user} settings={scheduling} />
          <LinksRow user={user} />
        </TileGroup>
        <TileGroup title="AI" testId="settings-ai">
          <ClaudeCard />
          <ResearchCard />
          <ConnectedApps userId={user.id} />
        </TileGroup>
      </div>
    </div>
  );
}

/** The booking link drafts add and the call link on invites: settings, not an app. */
function LinksRow({ user }: { user: User }) {
  const panel = useConnectorPanel('links');
  const settings = useLiveQuery(() => db.settings.get(user.id), [user.id]);
  return (
    <ConnectorRow
      testId="settings-links"
      mark={
        <AppMark>
          <Link2 size={16} aria-hidden />
        </AppMark>
      }
      name="Booking links"
      line="What your drafts and invites link to."
      panel={panel}
      state={settings?.schedulingLink ? { tone: 'good', label: 'Set' } : undefined}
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
          <ZoomIn size={16} strokeWidth={1.75} />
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
 * Orbit's AI: the row says whether it works, and its panel has this month's use, the student's own key, and the switch
 * that shows Orbit's reasoning.
 */
function ClaudeCard() {
  const tz = useSession().user?.timezone;
  const panel = useConnectorPanel('claude');
  const [prefs, setPrefs] = useState(readPrefs);
  // Stay in step with changes made by Claude calls and by Orbit open in another tab.
  useEffect(() => subscribePrefs(setPrefs), []);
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
      panelLine={on ? undefined : <span data-testid="ai-chat-row">{claudeSentence(claude)}</span>}
      state={claudeRowState(claude)}
    >
      <PanelBody>
        <AiPanel />
        <div className="border-t border-line-2 pt-1">
          <PanelRow
            label="Show reasoning in the chat"
            control={
              <Switch
                checked={!!prefs.showReasoning}
                label="Show Orbit's reasoning"
                onChange={(on) => setPrefs(writePrefs({ showReasoning: on }))}
                data-testid="ai-reasoning-switch"
              />
            }
          />
        </div>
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

/** How drafts sound: an example in the student's own voice, and one place to say what to change. */
function StyleCoach() {
  const user = useSession().user!;
  return (
    <>
      <SettingsHeader title="Writing style" />
      <OutreachCoach user={user} />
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

/**
 * Account (or, kept in this browser, Data & privacy): only what a student needs here. Who is signed in, Sign out, a
 * copy of the data, a way to delete, and the policy. What leaves the browser is
 * the privacy policy's to say, not a fold here.
 */
function Privacy() {
  const { user } = useSession();
  const account = useAccount();
  if (!user) return null;
  // signed in to an Orbit account: the account's own page (sign out, download, delete) is the one copy
  if (isAccountMode() && account.signedIn) return <AccountSection />;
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
  return (
    <>
      <SettingsHeader title={isAccountMode() ? 'Account' : 'Data & privacy'} />
      <SettingsStack className="-mt-4 space-y-6!">
        <DataActions
          policy={policy}
          showEmail={isAccountMode()}
          signedOut={isAccountMode() && !isBrowserOnly(user.id) && user.id !== DEMO_USER_ID}
        />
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
