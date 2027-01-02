import { countryForTimeZone, isPersonalEmailDomain, type ResumeProfile } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, Plus, Upload, X } from 'lucide-react';
import {
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { keepLinkedInPick, linkedInCompanySuggestions } from '../components/CompanyChooser';
import { CompanyLogo } from '../components/CompanyLogo';
import { EmailTypoHint } from '../components/EmailTypoHint';
import { EXTENSION_SILENT, IMPORT_WITH_EXTENSION, useExtensionImport } from '../components/ExtensionImport';
import { CalendarIcon } from '../components/landing/AppIcons';
import type { RefusedFrom } from '../components/MembershipRedirect';
import { fileImportLine, importProgressLine, readyImportLine } from '../components/onboarding/fileImportLine';
import {
  ObHeader,
  ObInput,
  ObPrimary,
  ObQuiet,
  ObSecondary,
  ObSelect,
  OnboardingLayout,
  RevealText,
} from '../components/onboarding/OnboardingLayout';
import { PayFeatures, PayPlans } from '../components/onboarding/PayOffer';
import { useAgeTerms } from '../components/onboarding/useAgeTerms';
import { PhoneField, type PhoneValue } from '../components/PhoneField';
import { SetupResume } from '../components/resume/SetupResume';
import { WEEKLY_TARGET_DEFAULT } from '../components/WeeklyTargetSlider';
import { suggestCompanies } from '../data/companies';
import { companyNote as companyNoteFor, splitCompanyInput, unknownCompanies } from '../data/companyInput';
import { defaultCycle, gradYearChoices, yearChoiceLabel } from '../data/options';
import { companyNameProblem, emailProblem, NAME_MAX, nameProblem } from '../data/profileInput';
import { schoolDomainFor, schoolForEmail, suggestSchools } from '../data/schools';
import { db, type IntegrationAccount } from '../db/schema';
import { buildFirstBrief, markOnboardingDone, setOnboardingStep } from '../engine/account';
import { DEMO_USER_ID } from '../engine/demoUser';
import { useFeature } from '../engine/features';
import { GOAL_KIND_TITLES, listGoals, saveGoal } from '../engine/goals';
import { useGoogleConnect } from '../engine/googleConnect';
import { instant } from '../engine/instant';
import {
  connectionsText,
  dropEmptyLinkedInImports,
  importLinkedInExport,
  isEmptyLinkedInImport,
} from '../engine/linkedin';
import { broughtByExtension } from '../engine/linkedinExtension';
import { connectLinkedInLive, liveLinkedInAvailable } from '../engine/linkedinLive';
import {
  checkoutUrl,
  type MembershipState,
  membershipStatus,
  redeemMembershipCode,
} from '../engine/membership';
import { bestPlan, planPrice } from '../engine/membershipPlans';
import { saveContact } from '../engine/notify';
import { pullNow } from '../engine/serverSync';
import { removeTargetCompany, saveGoals, updateLimits, updateProfile } from '../engine/settings';
import { addTargetCompanies } from '../engine/targets';
import { isFreeStudent } from '../engine/tier';
import { startGoogleSignIn, takeReturnPage } from '../integrations/orbitApi';
import { takeAfterSetup } from '../lib/afterSetup';
import { track } from '../lib/analytics';
import { useMyExtension } from '../lib/extension';
import { useAccount } from '../state/account';
import { beginFirstLoad } from '../state/firstLoad';
import { useReadiness, watchReadiness } from '../state/readiness';
import { useSession } from '../state/session';
import { cx, FunctionPicker, GmailLogo, GoogleMark, Spinner } from '../ui';
import { Suggest } from '../ui/Suggest';
import {
  countedSteps,
  OPTIONAL_STEPS,
  resolveStep,
  STEP,
  STEP_TITLES,
  type StepKey,
  starFor,
  stepAddress,
  stepFromAddress,
  stepStatuses,
  visibleSteps,
} from './onboardingSteps';
import { clearSetupDrafts, useStepDraft } from './setupDraft';

export { onboardingPath } from './onboardingPath';

/** A connected LinkedIn: how many came in, or, before the first of them has, that they are on their way. */
function linkedinSoFar(n: number): string {
  return n ? connectionsImported(n) : 'Connected, your connections are coming in';
}

/**
 * What a LinkedIn connection brought, in the words of the upload's own result: "8 added, 1 skipped (no name)." for a
 * file (the people the student will find in People), a count for the live connection.
 */
function linkedinLine(i: Pick<IntegrationAccount, 'provider' | 'syncState'>): string {
  const s = i.syncState as { rows?: number; skipped?: number; hidden?: number } | undefined;
  if (i.provider === 'linkedin_csv' && s?.rows) return readyImportLine(s.rows, s.skipped ?? 0, s.hidden ?? 0);
  return linkedinSoFar(s?.rows ?? 0);
}

/** A LinkedIn import of either kind: the export file, or the live connection once it exists. */
function connectionsImported(n: number): string {
  return `${n} ${n === 1 ? 'connection' : 'connections'} imported`;
}

/** A LinkedIn connection that holds something: an export record with nobody in it (a wrong file) is not one. */
function isLinkedIn(
  i: Pick<IntegrationAccount, 'provider' | 'status' | 'syncState' | 'lastSyncedAt'>,
): boolean {
  return (
    broughtByExtension(i) ||
    ((i.provider === 'linkedin_csv' || i.provider === 'linkedin_live') && !isEmptyLinkedInImport(i))
  );
}

export function Onboarding() {
  const { step: stepParam } = useParams();
  const step = stepFromAddress(stepParam);
  const nav = useNavigate();
  const location = useLocation();
  const { user } = useSession();
  const account = useAccount();
  // signed in to an Orbit account: Google came with the sign-in, and the server reads the mail
  const signedIn = account.signedIn && !!user && account.user?.id === user.id;
  // what the optional steps actually produced, so a skipped step never shows as done
  const did = useLiveQuery(async () => {
    if (!user) return {};
    const ints = await db.integrations.where('userId').equals(user.id).toArray();
    return {
      [STEP.linkedin]: ints.some(isLinkedIn),
      [STEP.phone]: !!(await db.kv.get(phoneGivenKey(user.id)))?.value,
    } as Record<number, boolean>;
  }, [user?.id]);
  // Gmail and Calendar are on the connect screen while an account connects them itself
  const google = useFeature('google_via_composio', user?.id);
  // Orbit has accounts and this student is not in theirs: Welcome, with Google, is the only step there is. Setup never
  // goes on without an account, because the membership belongs to one.
  const mustSignIn = account.mode && !signedIn && user?.id !== DEMO_USER_ID;
  const STEPS = visibleSteps(signedIn);
  // a step is left once: a second press of the same button, before the next step is on the screen, does nothing
  const leaving = useRef(false);
  // a step that has to save first hands what it does on Back to the arrow
  const beforeBack = useRef<(() => Promise<void>) | undefined>(undefined);
  useEffect(() => {
    // each step opens at its title, not scrolled down to where the last step's button was
    void step;
    leaving.current = false;
    window.scrollTo(0, 0);
  }, [step]);
  // counted once the step is one that is shown: an address that moves on to another step is not one
  const shown = user && (user.onboardingCompletedAt || step <= resolveStep(user.onboardingStep, signedIn));
  const stepKey = shown ? (Object.keys(STEP) as StepKey[]).find((k) => STEP[k] === step) : undefined;
  useEffect(() => {
    if (stepKey) track('onboarding_step_viewed', { step: stepKey });
  }, [stepKey]);
  // a LinkedIn "connection" an older version saved for a file with nobody in it does not count: LinkedIn reads as
  // not connected again, here and on the first screen
  const userId = user?.id;
  useEffect(() => {
    if (userId) void dropEmptyLinkedInImports(userId).catch(() => undefined);
  }, [userId]);
  if (!user) return null;
  const idx = STEPS.indexOf(step);
  const done = !!user.onboardingCompletedAt;
  // An unknown step (an old link, a typo) goes back to where the user actually is; after setup, to the chat.
  if (mustSignIn) {
    if (step !== STEP.welcome) return <Navigate to={`/onboarding/${stepAddress(STEP.welcome)}`} replace />;
  } else if (done && idx === -1) return <Navigate to="/" replace />;
  if (!done && !mustSignIn) {
    // a step of the older setup moves forward to the next one shown, but never past the furthest step reached: setup
    // is not skipped by typing an address. A step change made here carries `fromStep`, and the stored step is
    // written before it, so only addresses from outside are checked.
    const furthest = resolveStep(user.onboardingStep, signedIn);
    const internal = (location.state as { fromStep?: number } | null)?.fromStep !== undefined;
    let target = resolveStep(step, signedIn);
    if (!internal && target > furthest) target = furthest;
    if (target !== step) return <Navigate to={`/onboarding/${stepAddress(target)}`} replace />;
  }
  const after = (s: number) => STEPS.find((x) => x > s) ?? STEP.ready;
  const before = (s: number) => [...STEPS].reverse().find((x) => x < s) ?? STEP.welcome;
  const go = async (next: number) => {
    if (leaving.current) return;
    leaving.current = true;
    await setOnboardingStep(user.id, next).catch((e) => {
      leaving.current = false;
      throw e;
    });
    nav(`/onboarding/${stepAddress(next)}`, { state: { fromStep: step } });
  };
  // Back is the browser's Back when the step before is where the student came from, so the browser's own Back
  // button afterwards keeps going back instead of returning to the step just left
  const back = async (to: number) => {
    if (leaving.current) return;
    leaving.current = true;
    // Back always goes back, even if saving what was picked failed
    await beforeBack.current?.().catch((err) => console.warn('setup', err));
    if ((location.state as { fromStep?: number } | null)?.fromStep === to) nav(-1);
    else nav(`/onboarding/${stepAddress(to)}`, { replace: true, state: { fromStep: step } });
  };
  const jump = (to: number) => nav(`/onboarding/${stepAddress(to)}`, { state: { fromStep: step } });
  // a step reached from a later one (Back, or an Add on Ready) slides in from the left
  const from = (location.state as { fromStep?: number } | null)?.fromStep;
  const direction = from !== undefined && from > step ? 'back' : 'forward';
  const refused = location.state as Partial<RefusedFrom> | null;
  const finish = async () => {
    // Orbit opens at once; the first brief is built behind it (account mode: from what the server has read so far,
    // pulled first) and shows up on Home as soon as it is ready
    const fresh = await markOnboardingDone(user.id);
    // what is still coming in is waited for under one cover (components/sync/FirstLoad.tsx)
    if (fresh && signedIn) {
      beginFirstLoad(user.id);
      void import('../components/sync/FirstLoad').catch(() => undefined);
    }
    void clearSetupDrafts(user.id).catch(() => undefined);
    // a page they set out for before setup (an app being connected, a friend's invite) first; else the free tier is
    // friends, the network and the Map, and opens on the first of them
    nav(takeReturnPage() ?? takeAfterSetup() ?? (isFreeStudent() ? '/friends' : '/'));
    if (!fresh) return;
    if (!done) track('onboarding_finished');
    void (async () => {
      if (signedIn) await pullNow(user.id).catch(() => undefined);
      await buildFirstBrief(fresh).catch((e) => console.warn('first brief', e));
    })();
  };
  // the progress counts the steps of setup, not the welcome and the last screen around them
  const counted = countedSteps(signedIn);
  const statuses = stepStatuses(counted, step, did ?? {});
  // Back from Welcome is the home page it came from: setup has nothing before it
  const onBack = step === STEP.welcome ? () => nav('/welcome') : () => back(before(step));
  let body: (opened: boolean) => ReactNode = () => null;
  if (step === STEP.welcome)
    body = () => (
      <StepWelcome
        accountMode={account.mode}
        signedIn={signedIn}
        google={signedIn && google}
        onNext={() => go(after(STEP.welcome))}
      />
    );
  else if (step === STEP.you) body = () => <StepYou signedIn={signedIn} onNext={() => go(after(STEP.you))} />;
  else if (step === STEP.goals)
    body = () => <StepGoals onNext={() => go(after(STEP.goals))} beforeBack={beforeBack} />;
  else if (step === STEP.companies)
    body = () => <StepCompanies onNext={() => go(after(STEP.companies))} beforeBack={beforeBack} />;
  // set up already and sent here while connecting an app: once a member, back to that; sent here by a paid feature the
  // server refused: back to Orbit. Someone new goes on through setup (the page waits until setup is done)
  else if (step === STEP.pay)
    body = () => (
      <StepPay
        onNext={() => {
          if (!done) return go(after(STEP.pay));
          nav(takeReturnPage() ?? '/', { replace: true });
        }}
        onFree={() => {
          if (!done) return go(after(STEP.pay));
          takeReturnPage();
          nav(refused?.refusedAt ?? '/friends', { replace: true });
        }}
        // sent here by something a page asked for by itself, before this browser knew of the free tier: back to the page
        passFree={done && !!refused?.refusedAt && !refused.pressed}
      />
    );
  else if (step === STEP.linkedin)
    body = () => (
      <StepConnect signedIn={signedIn} google={signedIn && google} onNext={() => go(after(STEP.linkedin))} />
    );
  else if (step === STEP.phone) body = () => <StepPhone onNext={() => go(after(STEP.phone))} />;
  else if (step === STEP.ready)
    body = (opened) => <StepReady opened={opened} onFinish={finish} onJump={jump} />;
  return (
    <OnboardingLayout
      steps={counted.map((s, i) => ({ title: STEP_TITLES[s]!, status: statuses[i]! }))}
      // Welcome is before the first step, Ready after the last
      index={step === STEP.welcome ? -1 : step === STEP.ready ? counted.length : counted.indexOf(step)}
      optional={OPTIONAL_STEPS.has(step)}
      stepKey={step}
      direction={direction}
      onBack={onBack}
      star={starFor(step)}
      keepStar={step === STEP.pay}
    >
      {body}
    </OnboardingLayout>
  );
}

/** What a step does before the back arrow leaves it, kept fresh with what is on the screen. */
type BeforeBack = RefObject<(() => Promise<void>) | undefined>;
function useBeforeBack(ref: BeforeBack, save: () => Promise<void>) {
  useEffect(() => {
    ref.current = save;
    return () => {
      ref.current = undefined;
    };
  });
}

function StepWelcome({
  onNext,
  accountMode,
  signedIn,
  google,
}: {
  onNext: () => void;
  /** this build has an Orbit server: Google sign-in is the way on */
  accountMode?: boolean;
  signedIn?: boolean;
  /** signed in: Gmail and Calendar are connected here, each by its own button */
  google?: boolean;
}) {
  const offerGoogle = accountMode && !signedIn;
  const terms = useAgeTerms(useSession().user!.id);
  return (
    <div className="text-center" data-testid="ob-welcome">
      <ObHeader title="Welcome to Orbit" />
      {google && (
        <div className="mb-5 space-y-2.5">
          <GoogleRows from="welcome" />
        </div>
      )}
      {terms.box && <div className="mb-4 flex justify-center">{terms.box}</div>}
      {offerGoogle ? (
        <ObPrimary
          waiting={terms.waiting}
          disabled={terms.reading}
          onClick={async () => {
            // signing in makes them the account's profile in this browser: the tick goes with them
            await terms.confirm({ carry: true });
            startGoogleSignIn();
          }}
          data-testid="ob-google-signin"
        >
          <GoogleMark /> Continue with Google
        </ObPrimary>
      ) : (
        <ObPrimary
          waiting={terms.waiting}
          disabled={terms.reading}
          onClick={async () => {
            await terms.confirm();
            onNext();
          }}
        >
          {signedIn ? 'Continue' : 'Get started'}
        </ObPrimary>
      )}
    </div>
  );
}

/** The school domain an email implies ("umich.edu" for jpark@umich.edu), or '' for a non-school address. */
function autoDomain(email: string): string {
  return /@([\w.-]+\.edu)$/i.exec(email.trim())?.[1]?.toLowerCase() ?? '';
}

function StepYou({ onNext, signedIn }: { onNext: () => void; signedIn?: boolean }) {
  const user = useSession().user!;
  // Google already gave the name and the email: only what it did not give is asked
  const [known] = useState(() => ({
    name: !!signedIn && !!user.fullName.trim() && !nameProblem(user.fullName),
    email: !!signedIn && !!user.email.trim() && !emailProblem(user.email),
  }));
  const [f, setF] = useState({
    fullName: user.fullName,
    email: user.email,
    school: user.school,
    // no default: a guessed year would call a sophomore a junior in every message
    graduationYear: user.graduationYear ? String(user.graduationYear) : '',
  });
  // what was typed is kept as they type, so a reload or the browser's Back brings it back
  const draft = useStepDraft(user.id, 'you', f, (saved) => setF((cur) => ({ ...cur, ...saved })));
  const [busy, setBusy] = useState(false);
  // what is wrong with the name or the email is said once they leave the field, not on every letter
  const [nameTouched, setNameTouched] = useState(false);
  const [emailTouched, setEmailTouched] = useState(false);
  // 18 or older, and the terms: asked here when Welcome was not where they started (most students land on this step)
  const terms = useAgeTerms(user.id);
  // a school domain typed in Settings (not the one an email implied) is kept; otherwise the email decides it
  const emailDomain = (e: string) => (e.includes('@') ? e.split('@')[1]!.trim().toLowerCase() : '');
  const ownDomain =
    user.schoolDomain && user.schoolDomain !== emailDomain(user.email) ? user.schoolDomain : undefined;
  const domain = autoDomain(f.email);
  const nameMessage = f.fullName.trim() ? nameProblem(f.fullName) : undefined;
  const emailMessage = f.email.trim() ? emailProblem(f.email) : undefined;
  // what is still to do, said for the button above: a field that is there but wrong says so, not "add"
  const absent = [
    !f.fullName.trim() && 'name',
    !f.email.trim() && 'email',
    !f.school.trim() && 'school',
    !f.graduationYear && 'graduation year',
  ].filter(Boolean) as string[];
  const wrong = [!!nameMessage && 'use a name, not a link', !!emailMessage && 'fix your email'].filter(
    Boolean,
  ) as string[];
  const missing = [...absent, ...wrong];
  // "Add your name, email, school and graduation year", "Fix your email", or both
  const missingLine = (): string => {
    const parts = [
      absent.length ? `add your ${absent.join(', ').replace(/, ([^,]*)$/, ' and $1')}` : '',
      ...wrong,
    ].filter(Boolean);
    const line = parts.join(' and ');
    return `${line.charAt(0).toUpperCase()}${line.slice(1)} to continue.`;
  };
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (missing.length || busy || !terms.ok) return;
    setBusy(true);
    await terms.confirm();
    // a school address says the school; a gmail one does not, so the school's own domain stands in for it
    const fromEmail = domain || (isPersonalEmailDomain(emailDomain(f.email)) ? '' : emailDomain(f.email));
    const schoolDomain = ownDomain ?? (fromEmail || (await schoolDomainFor(f.school).catch(() => undefined)));
    // saved here at once; the copy on the account goes up behind the next step, so Continue never waits on the server
    void updateProfile(user.id, {
      fullName: f.fullName,
      email: f.email.trim().toLowerCase(),
      school: f.school,
      schoolDomain: schoolDomain || undefined,
      graduationYear: Number(f.graduationYear),
    }).catch((err) => console.warn('profile', err));
    await draft.discard();
    onNext();
  };
  const resumeSaid = useRef<{ school?: string; graduationYear?: string }>({});
  // a school email with the school still empty: the school it belongs to is filled in, once, and can be changed
  const schoolFilled = useRef(false);
  useEffect(() => {
    if (!draft.ready || schoolFilled.current || f.school.trim() || !autoDomain(f.email)) return;
    schoolFilled.current = true;
    void schoolForEmail(f.email).then((name) => {
      if (name) setF((cur) => (cur.school.trim() ? cur : { ...cur, school: name }));
    });
  }, [draft.ready, f.email, f.school]);
  const now = new Date();
  // seniors and recent graduates are here too, and so are the years a master's or a PhD runs to
  const degree = user.degree || undefined;
  const years = gradYearChoices(now, degree, Number(f.graduationYear) || undefined);
  // the cursor starts in an empty name or email, so someone at a keyboard can type at once (a phone is left alone: the
  // keyboard would cover the page before it was read). Never the school: its list would open, and a resume can fill it
  const focused = useRef(false);
  useEffect(() => {
    if (!draft.ready || focused.current) return;
    focused.current = true;
    if (!window.matchMedia?.('(pointer: fine)').matches) return;
    const first = [
      ['ob-name', f.fullName],
      ['ob-email', f.email],
    ].find(([, v]) => !v?.trim());
    if (first) document.getElementById(first[0]!)?.focus({ preventScroll: true });
  }, [draft.ready]);
  if (!draft.ready) return null;
  // the resume fills what is still empty, or what it filled itself; what the student typed or picked stays
  const fromResume = (says: ResumeProfile) => {
    draft.touch.onInputCapture();
    const was = resumeSaid.current;
    const year = says.graduationYear ? String(says.graduationYear) : '';
    resumeSaid.current = { school: says.school || was.school, graduationYear: year || was.graduationYear };
    setF((cur) => ({
      ...cur,
      school: says.school && (!cur.school.trim() || cur.school === was.school) ? says.school : cur.school,
      graduationYear:
        year && (!cur.graduationYear || cur.graduationYear === was.graduationYear)
          ? year
          : cur.graduationYear,
    }));
  };
  const nameLength = Array.from(f.fullName).length;
  const first = f.fullName.trim().split(/\s+/)[0];
  return (
    <form onSubmit={save} noValidate {...draft.touch}>
      <ObHeader title={known.name ? `Tell us about you, ${first}` : 'Tell us about you'} />
      <SetupResume onSays={fromResume} />
      <div className="space-y-2.5">
        {known.name ? null : (
          <div>
            <ObInput
              id="ob-name"
              value={f.fullName}
              onChange={(e) => setF({ ...f, fullName: e.target.value })}
              onBlur={() => setNameTouched(true)}
              placeholder="Full name"
              aria-label="Full name"
              autoComplete="name"
              maxLength={NAME_MAX}
              aria-required="true"
              aria-invalid={nameTouched && !!nameMessage}
              aria-describedby={nameTouched && nameMessage ? 'ob-name-error' : undefined}
              data-testid="ob-name"
            />
            {nameTouched && nameMessage ? (
              <p
                id="ob-name-error"
                className="mt-1.5 px-1 text-[12.5px] text-bad"
                data-testid="ob-name-error"
              >
                {nameMessage}
              </p>
            ) : nameLength >= 40 ? (
              <p className="mt-1.5 px-1 text-right text-[12.5px] text-ink-3">
                {nameLength} of {NAME_MAX}
              </p>
            ) : null}
          </div>
        )}
        {known.email ? null : (
          <div>
            <ObInput
              id="ob-email"
              type="email"
              value={f.email}
              onChange={(e) => setF({ ...f, email: e.target.value })}
              onBlur={() => setEmailTouched(true)}
              placeholder="School email"
              aria-label="Email"
              autoComplete="email"
              aria-required="true"
              aria-invalid={emailTouched && !!emailMessage}
              aria-describedby={emailTouched && emailMessage ? 'ob-email-error' : undefined}
              data-testid="ob-email"
            />
            {emailTouched && emailMessage ? (
              <p
                id="ob-email-error"
                className="mt-1.5 px-1 text-[12.5px] text-bad"
                data-testid="ob-email-error"
              >
                {emailMessage}
              </p>
            ) : (
              <EmailTypoHint email={f.email} onFix={(email) => setF({ ...f, email })} />
            )}
          </div>
        )}
        <Suggest
          id="ob-school"
          input={ObInput}
          value={f.school}
          onChange={(school) => setF({ ...f, school })}
          // the school the email above belongs to comes first (umich.edu: Ann Arbor, not Dearborn)
          suggest={(q) => suggestSchools(q, 8, { email: f.email })}
          minChars={2}
          placeholder="School"
          aria-label="School"
          aria-required="true"
          data-testid="ob-school"
        />
        <ObSelect
          id="ob-year"
          value={f.graduationYear}
          onChange={(e) => setF({ ...f, graduationYear: e.target.value })}
          aria-label="Graduation year"
          aria-required="true"
          className={f.graduationYear ? undefined : 'text-[#a59f97]'}
          data-testid="ob-year"
        >
          <option value="">Graduation year</option>
          {years.map((y) => (
            <option key={y} value={String(y)} className="text-ink">
              {y} ({yearChoiceLabel(y, degree, now)})
            </option>
          ))}
        </ObSelect>
      </div>
      {terms.box && <div className="mt-4 flex justify-center">{terms.box}</div>}
      <ObPrimary
        type="submit"
        waiting={missing.length ? missingLine() : terms.waiting}
        disabled={busy || terms.reading}
      >
        Continue
      </ObPrimary>
    </form>
  );
}

/** An example company that fits the first function the student picked, so a banker is not shown a tech company. */
const COMPANY_EXAMPLE: Record<string, string> = {
  ib: 'Evercore',
  finance: 'Blackstone',
  consulting: 'McKinsey',
  vc: 'Sequoia',
  design: 'Figma',
};

/** Companies to tap while the companies field is empty, so it is never a blank to puzzle over. */
const COMPANY_STARTERS = ['Stripe', 'JPMorgan', 'Goldman Sachs'];

/** The goals' ambition level a weekly target stands for (the brief and the chat still read the level). */
function ambitionFor(weekly: number): 1 | 2 | 3 {
  return weekly <= 3 ? 1 : weekly <= 7 ? 2 : 3;
}

/** The kind of work. One way to name your own: the picker's "Add your own". (The other goals, and the pace, are in Settings.) */
function StepGoals({ onNext, beforeBack }: { onNext: () => void; beforeBack: BeforeBack }) {
  const user = useSession().user!;
  // null once read and absent; undefined only while loading
  const goals = useLiveQuery(async () => (await db.goals.get(user.id)) ?? null, [user.id]);
  const [fns, setFns] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // what was picked is kept as it is, so a reload or the browser's Back brings it back; a draft wins over what is
  // stored, whichever of the two arrives first
  const draftFound = useRef(false);
  const draft = useStepDraft(user.id, 'goals', { fns }, (saved) => {
    draftFound.current = true;
    if (saved.fns) setFns(saved.fns);
  });
  const loaded = useRef(false);
  useEffect(() => {
    // fill the form once from what is stored; later saves (Back, Continue) must not reset what is being chosen
    if (goals === undefined || loaded.current) return;
    loaded.current = true;
    if (goals && !draftFound.current) setFns(goals.targetFunctions);
  }, [goals]);
  /** Keep what is on screen, whichever way the student leaves the step. */
  const persist = async () => {
    // the pace is not asked here: the one they have (four a week for a new student) stays
    const weekly = (await db.settings.get(user.id))?.weeklyOutreachTarget ?? WEEKLY_TARGET_DEFAULT;
    await saveGoals(user.id, {
      // what fits today's date and their year: a senior looks for full-time work, not for next summer
      cycleLabel: goals?.cycleLabel ?? defaultCycle(new Date(), user.graduationYear),
      targetFunctions: fns,
      ambition: ambitionFor(weekly),
    });
    await updateLimits(user.id, { weeklyOutreachTarget: weekly });
  };
  useBeforeBack(beforeBack, async () => {
    await persist();
    await draft.discard();
  });
  if (!draft.ready) return null;
  return (
    <div {...draft.touch}>
      <ObHeader title="What work do you want?" />
      <FunctionPicker value={fns} onChange={setFns} testIdPrefix="ob-fn" variant="pill" />
      <ObPrimary
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(undefined);
          try {
            await persist();
            await draft.discard();
            onNext();
          } catch (e) {
            setError(String((e as Error).message ?? e));
          } finally {
            setBusy(false);
          }
        }}
      >
        Continue
      </ObPrimary>
      {error && (
        <p className="mt-3 text-center text-[13px] text-bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Companies to start with. A company is named here and only here: the goal sentence is never read as one. The goal
 * itself (always recruiting in setup) is made as this step is left, with the companies named.
 */
function StepCompanies({ onNext, beforeBack }: { onNext: () => void; beforeBack: BeforeBack }) {
  const user = useSession().user!;
  const tcs =
    useLiveQuery(() => db.targetCompanies.where('userId').equals(user.id).toArray(), [user.id]) ?? [];
  const functions = useLiveQuery(async () => (await db.goals.get(user.id))?.targetFunctions, [user.id]);
  const [company, setCompany] = useState('');
  const [companyNote, setCompanyNote] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const draft = useStepDraft(user.id, 'companies', { company }, (saved) => {
    if (typeof saved.company === 'string') setCompany(saved.company);
  });
  // one component for the whole step: a new one each render would remount the field and lose the cursor
  const CompanyInput = useMemo(
    () =>
      function CompanyField(props: InputHTMLAttributes<HTMLInputElement>) {
        return (
          <input
            {...props}
            ref={inputRef}
            className="h-8 w-full bg-transparent px-2 text-[15px] text-ink outline-none placeholder:text-[#a59f97]"
          />
        );
      },
    [],
  );
  // "Evercore, Lazard" adds two companies
  const addCompany = async (picked?: string) => {
    // take the text now and clear the box at once, so a company typed while this one saves is kept
    const value = picked ?? company;
    if (!value.trim()) return;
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
    setCompanyNote(companyNoteFor({ duplicates: r.duplicates, tooLong, unknown }));
  };
  /** Keep a company typed but not added, whichever way the student leaves the step. */
  const persist = async () => {
    if (company.trim() && !companyNameProblem(company)) await addCompany();
  };
  useBeforeBack(beforeBack, async () => {
    await persist();
    await draft.discard();
  });
  /** The recruiting goal, with the companies named here (a goal is made once; an older one is kept as it is). */
  const saveRecruiting = async () => {
    const existing = await listGoals(user.id);
    if (existing.some((g) => g.kind === 'recruiting' && g.status === 'active')) return;
    const companies = (await db.targetCompanies.where('userId').equals(user.id).toArray()).map(
      (t) => t.nameRaw,
    );
    await saveGoal(user, {
      kind: 'recruiting',
      title: GOAL_KIND_TITLES.recruiting,
      source: 'onboarding',
      targets: { organizations: companies.slice(0, 20), roles: [], geographies: [], people: [] },
    });
  };
  if (!draft.ready) return null;
  const example = COMPANY_EXAMPLE[functions?.[0] ?? ''] ?? 'Stripe';
  const companyProblem = companyNameProblem(company);
  const starters = COMPANY_STARTERS.filter(
    (n) => !tcs.some((t) => t.nameRaw.trim().toLowerCase() === n.toLowerCase()),
  );
  return (
    <div {...draft.touch}>
      <ObHeader title="Where would you love to work?" />
      {/* a token field: each company is a chip with its logo and remove button, typing adds the next */}
      <div
        className="flex min-h-[50px] w-full cursor-text flex-wrap items-center gap-1.5 rounded-[16px] border border-line bg-white px-2 py-2 transition-[border-color,box-shadow] focus-within:border-[#a8a5a0] focus-within:ring-4 focus-within:ring-ink/[0.05] hover:border-[#d4d2ce]"
        onClick={(e) => {
          if (e.target === e.currentTarget) inputRef.current?.focus();
        }}
      >
        {tcs.map((t) => (
          <span
            key={t.id}
            className="inline-flex h-8 max-w-full items-center rounded-[10px] bg-canvas-2 pl-1.5 pr-1 text-[14px] text-ink"
            title={t.nameRaw}
          >
            <CompanyLogo name={t.nameRaw} size={18} decorative />
            {/* a long name is cut with an ellipsis, so the remove button beside it is always on screen */}
            <span className="min-w-0 truncate px-1.5">{t.nameRaw}</span>
            <button
              type="button"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-3 hover:bg-black/[0.06] hover:text-ink"
              onClick={() => removeTargetCompany(t.id)}
              aria-label={`Remove ${t.nameRaw}`}
              title={`Remove ${t.nameRaw}`}
            >
              <X size={13} aria-hidden />
            </button>
          </span>
        ))}
        {/* suggestions with each company's logo as you type; a pick adds it at once, anything typed still counts */}
        <Suggest
          className="min-w-[8rem] flex-1"
          input={CompanyInput}
          id="ob-company"
          aria-label="Companies"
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
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ',') return;
            // Enter on a highlighted suggestion picks it (Suggest handles that)
            if (e.key === 'Enter' && (e.target as HTMLInputElement).getAttribute('aria-activedescendant'))
              return;
            e.preventDefault();
            addCompany();
          }}
          placeholder={tcs.length ? 'Add another' : example}
          data-testid="ob-company"
        />
        {company.trim() ? (
          <button
            type="button"
            onClick={() => addCompany()}
            disabled={!!companyProblem}
            className="h-8 rounded-[10px] bg-ink px-3 text-[13px] font-medium text-white hover:bg-[#262626] disabled:opacity-40 disabled:hover:bg-ink"
          >
            Add
          </button>
        ) : null}
      </div>
      {!tcs.length && starters.length ? (
        <div
          className="mt-3 flex flex-wrap justify-center gap-1.5"
          role="group"
          aria-label="Companies to start with"
        >
          {starters.map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => void addCompany(n)}
              className="inline-flex h-9 items-center gap-1 rounded-full border border-line bg-white px-3 text-[13.5px] text-ink-2 transition-colors hover:border-[#d4d2ce] hover:text-ink focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ink/15"
              data-testid="ob-company-starter"
            >
              <Plus size={12} aria-hidden />
              {n}
            </button>
          ))}
        </div>
      ) : null}
      {companyProblem ? (
        <p className="mt-1.5 px-1 text-[12.5px] text-bad" role="alert" data-testid="ob-company-error">
          {companyProblem}
        </p>
      ) : companyNote ? (
        <p className="mt-1.5 px-1 text-[12.5px] text-ink-3" role="status">
          {companyNote}
        </p>
      ) : null}
      <ObPrimary
        className="mt-4"
        disabled={!!companyProblem || busy}
        onClick={async () => {
          setBusy(true);
          setError(undefined);
          try {
            await persist();
            await saveRecruiting();
            await draft.discard();
            onNext();
          } catch (e) {
            setError(String((e as Error).message ?? e));
          } finally {
            setBusy(false);
          }
        }}
      >
        Continue
      </ObPrimary>
      {error && (
        <p className="mt-3 text-center text-[13px] text-bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** LinkedIn's mark, drawn inline (no outside picture under the CSP). */
function LinkedInMark() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden className="shrink-0">
      <rect width="24" height="24" rx="4" fill="#0A66C2" />
      <path
        fill="#fff"
        d="M7.1 9.6H4.2V20h2.9V9.6zM5.65 4.3a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4zM20 14.1c0-3-1.6-4.7-4-4.7-1.6 0-2.5.8-3 1.6V9.6h-2.9V20H13v-5.6c0-1.5.7-2.4 1.9-2.4s1.9.8 1.9 2.4V20H20v-5.9z"
      />
    </svg>
  );
}

/** One thing to connect: its logo and name, the whole row pressed, and a green tick once it is in. */
function ConnectRow({
  mark,
  name,
  state,
  retry,
  testId,
  onClick,
}: {
  mark: ReactNode;
  name: string;
  /** `later`: it waits for the one above it. `reading`: Orbit does not know yet */
  state: 'todo' | 'busy' | 'done' | 'later' | 'reading';
  retry?: boolean;
  testId: string;
  onClick?: () => void;
}) {
  const row =
    'flex h-[60px] w-full items-center gap-3.5 rounded-[18px] border border-line bg-white pl-4 pr-3';
  const face = (
    <>
      <span className="grid size-6 shrink-0 place-items-center [&_svg]:size-[22px]">{mark}</span>
      <span className="flex-1 text-left text-[15px] font-medium text-ink">{name}</span>
    </>
  );
  if (state === 'done')
    return (
      <div className={row} data-testid={testId} data-state="done">
        {face}
        <span className="mr-1 inline-flex size-6 items-center justify-center rounded-full bg-good text-white">
          <Check size={14} aria-hidden />
          <span className="sr-only">Connected</span>
        </span>
      </div>
    );
  return (
    <button
      type="button"
      className={cx(
        row,
        'transition-colors hover:border-[#d4d2ce] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ink/15 disabled:cursor-default disabled:hover:border-line',
      )}
      onClick={onClick}
      disabled={state !== 'todo'}
      aria-label={`${retry ? 'Try again: connect' : 'Connect'} ${name}`}
      aria-busy={state === 'busy' || undefined}
      data-testid={testId}
      data-state={state}
    >
      {face}
      {state === 'busy' ? (
        <Spinner className="mr-2" />
      ) : state === 'reading' ? null : (
        <span
          className={cx(
            'inline-flex h-9 items-center rounded-full bg-ink px-4 text-[13.5px] font-medium text-white',
            state === 'later' && 'opacity-30',
          )}
        >
          {retry ? 'Try again' : 'Connect'}
        </span>
      )}
    </button>
  );
}

/**
 * Gmail and Calendar, connected through Composio. The student leaves for Google's screen and comes back here; the
 * calendar is an approval of its own, asked for once the mail is in. Signing in brings neither. On Welcome first, and
 * on the connect screen for whoever went on without them.
 */
function GoogleRows({ from }: { from: 'welcome' | 'onboarding' }) {
  const c = useGoogleConnect(from);
  const mailIn = c.known && c.next !== 'mail' && c.next !== 'google';
  // an account on Orbit's own Google app is asked for nothing more, whatever it gave
  const calendarIn = mailIn && c.next !== 'calendar';
  const start = () => void c.start();
  const open = c.busy ? 'busy' : 'todo';
  return (
    <>
      <ConnectRow
        mark={<GmailLogo size={22} />}
        name="Gmail"
        state={!c.known ? 'reading' : mailIn ? 'done' : open}
        onClick={start}
        testId="ob-gmail"
      />
      <ConnectRow
        mark={<CalendarIcon />}
        name="Google Calendar"
        state={!c.known ? 'reading' : calendarIn ? 'done' : mailIn ? open : 'later'}
        onClick={start}
        testId="ob-calendar"
      />
      {c.problem && (
        <p
          className="py-1 text-balance text-center text-[13px] text-bad"
          role="alert"
          data-testid="ob-google-problem"
        >
          {c.problem}
        </p>
      )}
    </>
  );
}

/** Everything Orbit connects to, on one screen: Gmail and Calendar where an account connects them, and LinkedIn. */
function StepConnect({
  onNext,
  signedIn,
  google,
}: {
  onNext: () => void;
  signedIn?: boolean;
  /** Gmail and Calendar are connected here too */
  google?: boolean;
}) {
  const user = useSession().user!;
  // LinkedIn connects through Unipile's sign-in; the file upload is only for a build with no live LinkedIn at all
  // (the tests' and a copy run without Orbit's server), never offered beside the live sign-in
  // The live connection is a member's: on the free tier the file is the way in, and the extension where it is here
  const free = isFreeStudent();
  const live = !free && (signedIn || liveLinkedInAvailable(user));
  const ext = useMyExtension();
  const showUpload = !live && !(free && ext.mine);
  const [busy, setBusy] = useState(false);
  const [upBusy, setUpBusy] = useState<string>();
  const [result, setResult] = useState<string>();
  const [note, setNote] = useState<string>();
  const [error, setError] = useState<string>();
  // an import done earlier (before Back, or on another visit) still shows, so the step never looks undone
  const earlier = useLiveQuery(
    () => db.integrations.where('userId').equals(user.id).filter(isLinkedIn).first(),
    [user.id],
  );
  // a sign-in that did not finish: the button says Try again
  const [tried, setTried] = useState(false);
  const connectLive = async () => {
    setError(undefined);
    setNote(undefined);
    setBusy(true);
    try {
      const r = await connectLinkedInLive(user);
      if (r.ok) setResult('Connected');
      else if (r.reason === 'unconfigured') setNote(r.message);
      else if (r.reason === 'error' || r.reason === 'cancelled') {
        setError(r.message);
        setTried(true);
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };
  const extImport = useExtensionImport((started) => {
    setError(undefined);
    if (started) setResult('Connected');
    else setError(EXTENSION_SILENT);
  });
  const onFile = async (f: File) => {
    setUpBusy('Reading the file. Keep this tab open.');
    setError(undefined);
    try {
      const r = await importLinkedInExport(user, await connectionsText(f), (d, t, phase) =>
        setUpBusy(importProgressLine(d, t, phase)),
      );
      if (r.imported + r.updated === 0) {
        setError(
          'Orbit found nobody in that file. Upload Connections.csv from the LinkedIn export, or the ZIP.',
        );
        return;
      }
      setResult(fileImportLine(r));
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setUpBusy(undefined);
    }
  };
  const doneBefore = !result && earlier ? linkedinLine(earlier) : '';
  const done = !!(result || doneBefore);
  return (
    <div>
      <ObHeader
        title={
          google
            ? 'Connect your accounts'
            : showUpload
              ? 'Upload your LinkedIn connections file'
              : 'Bring in your LinkedIn'
        }
      />
      <div className="space-y-2.5 empty:hidden">
        {google && <GoogleRows from="onboarding" />}
        {!showUpload && (
          <ConnectRow
            mark={<LinkedInMark />}
            name="LinkedIn"
            state={done ? 'done' : busy ? 'busy' : 'todo'}
            retry={tried}
            onClick={live ? () => void connectLive() : extImport.press}
            testId={done ? 'ob-linkedin-done' : live ? 'ob-linkedin-live' : 'ob-linkedin-extension'}
          />
        )}
      </div>
      {done && showUpload ? (
        <div
          className="mt-2.5 flex items-center gap-3 rounded-xl border border-line bg-white px-4 py-3.5 text-[14px]"
          data-testid="ob-linkedin-done"
        >
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-good text-white">
            <Check size={14} aria-hidden />
          </span>
          <span className="text-ink">{result || doneBefore}</span>
        </div>
      ) : null}
      {note && (
        <p
          className="mt-3 rounded-[10px] bg-canvas-2 px-3.5 py-2.5 text-[13.5px] text-ink-2 text-center"
          role="status"
        >
          {note}
        </p>
      )}
      {!done && showUpload && (
        <div className={google ? 'mt-4' : undefined}>
          <ol className="list-decimal space-y-2 pl-5 text-[13.5px] leading-[1.5] text-ink-2">
            <li>
              On LinkedIn, open{' '}
              <strong className="font-medium text-ink">Settings, Data privacy, Download your data</strong>.
            </li>
            <li>
              Choose <strong className="font-medium text-ink">Connections</strong> and request the archive. It
              arrives by email, usually within ten minutes.
            </li>
            <li>Upload the ZIP as it is, or Connections.csv from inside it.</li>
          </ol>
          <label className="mt-3 flex h-24 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#d4d2ce] bg-white text-ink transition-colors hover:border-ink/40 hover:bg-[#fafbfc] focus-within:border-ink focus-within:ring-[3px] focus-within:ring-ink/[0.08]">
            <input
              type="file"
              accept=".csv,.zip"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) onFile(file);
              }}
              data-testid="ob-linkedin"
            />
            {upBusy ? <Spinner /> : <Upload size={18} className="text-ink-3" aria-hidden />}
            <span className="text-[14px] font-medium">
              {upBusy ?? (earlier ? 'Upload a newer export' : 'Upload the ZIP or Connections.csv')}
            </span>
          </label>
        </div>
      )}
      {error && (
        <p className="mt-3 text-[13px] text-bad text-center" role="alert">
          {error}
        </p>
      )}
      <div>
        {done && <ObPrimary onClick={onNext}>Continue</ObPrimary>}
        {extImport.notice}
        {!done && live && ext.mine && (
          <ObQuiet onClick={extImport.press} disabled={busy || !!upBusy} data-testid="ob-linkedin-extension">
            {IMPORT_WITH_EXTENSION}
          </ObQuiet>
        )}
        {!done && (
          <ObQuiet onClick={onNext} disabled={!!upBusy} data-testid="ob-skip">
            Skip for now
          </ObQuiet>
        )}
      </div>
    </div>
  );
}

/** Setup's own record that a number was given here, so the progress bar shows the step as done, not skipped. */
const phoneGivenKey = (userId: string) => `onboarding:phone:${userId}`;

/**
 * Plan 40: a phone number for the "Orbit is ready" text. The import takes a few minutes, so the student can leave
 * and hear when it is done; the email goes either way. Optional: Skip keeps the email only.
 */
function StepPhone({ onNext }: { onNext: () => void }) {
  const user = useSession().user!;
  const [phone, setPhone] = useState<PhoneValue>();
  const saved = useLiveQuery(() => db.kv.get(phoneGivenKey(user.id)), [user.id]);
  const given = (saved?.value ?? undefined) as { e164?: string; country?: string } | undefined;
  const save = () => {
    if (!phone?.valid || !phone.e164) return;
    const { e164, country } = phone;
    // on to the next step at once; a number the server would not take is said there, with the way back to it
    void instant({
      key: 'onboarding:phone',
      apply: async () => {
        const was = await db.kv.get(phoneGivenKey(user.id));
        await db.kv.put({ key: phoneGivenKey(user.id), value: { e164, country } });
        return async () => {
          if (was) await db.kv.put(was);
          else await db.kv.delete(phoneGivenKey(user.id));
        };
      },
      run: () => saveContact(user, { phone: e164, country, smsOn: true }),
      refused: (r) => (r.ok ? undefined : r.message),
      failed: 'Your phone number was not saved, so the news comes by email.',
      retry: true,
    });
    onNext();
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      data-testid="ob-phone"
    >
      <ObHeader title="Where should we text you?" subtitle="Only when your network is ready." />
      <PhoneField
        id="ob-phone-input"
        label="Mobile number"
        autoFocus
        value={given}
        defaultCountry={countryForTimeZone(user.timezone) ?? 'US'}
        onChange={setPhone}
      />
      <ObPrimary
        type="submit"
        // a number that is not whole yet says why Continue waits, as every other step does
        waiting={phone?.valid ? undefined : 'Enter the whole number, with its area code.'}
        data-testid="ob-phone-save"
      >
        Continue
      </ObPrimary>
      <ObQuiet onClick={onNext} data-testid="ob-phone-skip">
        Skip, just email me
      </ObQuiet>
    </form>
  );
}

/**
 * The membership: what it gives, the plans the server names (one price paid once where it names none) and Stripe's page
 * for the picked one, or a code that waives it. A member (everyone who joined before
 * this, the owner, someone who already paid) goes straight on. Back from Stripe the address carries `?paid=`, and the
 * step waits a little for Stripe's word to reach the server.
 */
function StepPay({
  onNext,
  onFree,
  passFree,
}: {
  onNext: () => void;
  /** on without paying, where the server offers it */
  onFree: () => void;
  /** nobody pressed for this step: a student who may go on free goes straight back */
  passFree?: boolean;
}) {
  const location = useLocation();
  const nav = useNavigate();
  const paidSession = new URLSearchParams(location.search).get('paid') ?? undefined;
  const back = paidSession !== undefined;
  const [state, setState] = useState<MembershipState>();
  const [picked, setPicked] = useState<string>();
  const [waiting, setWaiting] = useState(back);
  const [codeOpen, setCodeOpen] = useState(false);
  // on the way to Stripe's page. The browser's Back can bring this page back as it was: then it can be pressed again
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const back = () => setLeaving(false);
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [codeError, setCodeError] = useState<string>();
  const next = useRef(onNext);
  next.current = onNext;
  const free = useRef(onFree);
  free.current = onFree;
  useEffect(() => {
    let live = true;
    let tries = 0;
    const look = async () => {
      const s = await membershipStatus(paidSession);
      if (!live) return;
      if (s.member) {
        // paid just now, not a member who only passes through
        if (back) track('membership_started', { how: 'paid' });
        next.current();
        return;
      }
      if (s.freeTier && passFree) return free.current();
      setState(s);
      // back from Stripe: ask every second at first, so the step moves on the moment the server knows; then every
      // two seconds, for about a minute in all
      if (back && ++tries < 40) setTimeout(() => void look(), tries < 15 ? 700 : 2000);
      else setWaiting(false);
    };
    void look();
    return () => {
      live = false;
    };
  }, [back, paidSession, passFree]);
  const redeem = async () => {
    if (!code.trim() || busy) return;
    setBusy(true);
    setCodeError(undefined);
    const r = await redeemMembershipCode(code);
    setBusy(false);
    if (r.ok) {
      track('membership_started', { how: 'code' });
      onNext();
    } else setCodeError(r.message);
  };
  const asked = !!state && !back;
  useEffect(() => {
    if (asked) track('membership_viewed');
  }, [asked]);
  if (!state || waiting)
    return (
      <div className="py-10 text-center text-[14px] text-ink-3" data-testid="ob-pay-checking">
        <Spinner /> {waiting ? 'Confirming your payment…' : 'One moment…'}
      </div>
    );
  // back from Stripe and not confirmed yet: no second way to pay on this screen, only a way to look again
  if (back && !state.member)
    return (
      <div data-testid="ob-pay-pending">
        <ObHeader
          title="Confirming your payment"
          subtitle="Stripe has not confirmed it yet. That can take a minute."
        />
        <ObPrimary onClick={() => window.location.reload()} data-testid="ob-pay-refresh">
          Refresh
        </ObPrimary>
        <ObQuiet onClick={() => nav(location.pathname, { replace: true })} data-testid="ob-pay-not-paid">
          I didn't pay
        </ObQuiet>
      </div>
    );
  const plans = state.plans ?? [];
  const plan = plans.find((p) => p.id === picked) ?? bestPlan(plans);
  const payUrl = plan?.payUrl ?? state.payUrl;
  return (
    <div className="md:-mx-4" data-testid="ob-pay">
      <h1 className="text-balance text-center text-[25px] font-semibold leading-[1.12] tracking-[-0.035em] text-ink md:text-[34px]">
        <RevealText text="Reach the right people" />
      </h1>
      <PayFeatures />
      {plans.length > 1 ? (
        <PayPlans plans={plans} picked={plan?.id} onPick={setPicked} />
      ) : plan ? null : (
        <p className="mt-4 text-center text-[14px] text-ink-2 md:mt-7" data-testid="ob-pay-price">
          <b className="font-semibold text-ink">$30</b> once
        </p>
      )}
      {state.error && (
        <p className="mt-3 text-center text-[13px] text-bad" role="alert">
          {state.error}
        </p>
      )}
      <ObPrimary
        className="pay-button md:mt-4"
        disabled={!payUrl || leaving}
        onClick={async () => {
          if (!payUrl || leaving) return;
          track('checkout_started');
          setLeaving(true);
          window.location.assign(plan ? await checkoutUrl(plan) : payUrl);
        }}
        data-testid="ob-pay-go"
      >
        {leaving ? <Spinner /> : 'Unlock Orbit'}
      </ObPrimary>
      <p className="mt-3 flex flex-wrap items-center justify-center gap-x-3 text-[12.5px] text-ink-3">
        {plan ? `${planPrice(plan)}, until you cancel` : 'Secure checkout with Stripe'}
        {codeOpen ? null : (
          <button
            type="button"
            onClick={() => setCodeOpen(true)}
            className="font-medium text-ink hover:underline"
            data-testid="ob-pay-have-code"
          >
            Have a code?
          </button>
        )}
      </p>
      {codeOpen ? (
        <form
          className="mt-4 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void redeem();
          }}
        >
          <ObInput
            aria-label="Code"
            placeholder="Code"
            autoFocus
            autoCapitalize="characters"
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="flex-1"
            data-testid="ob-pay-code"
          />
          {/* ObSecondary is full width; a fixed box keeps the code field the wide one */}
          <div className="w-28 shrink-0">
            <ObSecondary type="submit" disabled={!code.trim() || busy} data-testid="ob-pay-redeem">
              {busy ? <Spinner /> : 'Apply'}
            </ObSecondary>
          </div>
        </form>
      ) : null}
      {codeError && (
        <p className="mt-2 text-center text-[13px] text-bad" role="alert" data-testid="ob-pay-code-error">
          {codeError}
        </p>
      )}
      {state.freeTier && (
        <ObQuiet onClick={onFree} data-testid="ob-pay-free">
          Continue free
        </ObQuiet>
      )}
    </div>
  );
}

/** How long the open star is left to be looked at before a finished import opens the app by itself. */
const LOOK_MS = 2500;

/**
 * The last screen: the star has opened into the student's own rings, with their name on it and one way on. It opens
 * the app by itself once a first import that is still running has everything in.
 */
function StepReady({
  opened,
  onFinish,
  onJump,
}: {
  /** the star has opened (at once where nothing moves): the words come in after it */
  opened: boolean;
  onFinish: () => Promise<void>;
  onJump: (step: number) => void;
}) {
  const user = useSession().user!;
  const [busy, setBusy] = useState(false);
  // the first import, live (account mode): where it stands and how the student will hear it is done
  useEffect(() => watchReadiness(), []);
  const live = useReadiness();
  const importing = !!live && live.readiness.state !== 'nothing' && live.readiness.state !== 'ready';
  // the import has been seen running here: once it is done the app opens by itself, with everything in it
  const sawImporting = useRef(false);
  if (importing) sawImporting.current = true;
  const finishedWhileHere = sawImporting.current && !importing && live?.readiness.state === 'ready';
  const finish = useRef(onFinish);
  finish.current = onFinish;
  useEffect(() => {
    // never in the middle of the star opening
    if (!finishedWhileHere || !opened) return;
    const t = setTimeout(() => void finish.current(), LOOK_MS);
    return () => clearTimeout(t);
  }, [finishedWhileHere, opened]);
  const info = useLiveQuery(async () => {
    const [people, ints] = await Promise.all([
      db.people.where('userId').equals(user.id).count(),
      db.integrations.where('userId').equals(user.id).toArray(),
    ]);
    return { people, linkedin: ints.find(isLinkedIn) };
  }, [user.id]);
  const first = user.fullName.trim().split(/\s+/)[0];
  const people = info?.people ?? 0;
  // LinkedIn can say how many there are before they are here
  const network = people || ((info?.linkedin?.syncState as { rows?: number } | undefined)?.rows ?? 0);
  // until what was saved is read the line says nothing: "Nobody yet" for a moment, then the real line, is wrong
  const line = !info
    ? '\u00a0'
    : network
      ? `${network.toLocaleString('en-US')} ${network === 1 ? 'connection' : 'connections'} in your network`
      : importing || info.linkedin
        ? 'Your connections are on their way'
        : 'Nobody yet';
  const empty = !!info && !people && !info.linkedin && !importing;
  return (
    <div
      data-testid="ob-ready"
      data-holding={importing || undefined}
      // in the page from the start (a screen reader need not wait for the show), seen once the star has opened
      className={cx(
        'text-center transition-[opacity,transform] duration-700',
        !opened && 'translate-y-3 opacity-0',
      )}
    >
      <h1 className="text-balance text-[32px] font-medium leading-[1.1] tracking-[-0.035em] text-ink sm:text-[40px]">
        {first ? `This is your orbit, ${first}` : 'This is your orbit'}
      </h1>
      <p
        className="mt-2.5 text-[15.5px] text-ink-2"
        data-testid="ob-ready-linkedin"
        data-status={!info ? 'loading' : empty ? 'skipped' : 'done'}
      >
        {line}
      </p>
      <div className="mx-auto mt-5 max-w-[260px]">
        <ObPrimary
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onFinish();
            } finally {
              setBusy(false);
            }
          }}
          data-testid="ob-ready-open"
        >
          {busy ? <Spinner className="border-white/30 border-t-white" /> : 'Step inside'}
        </ObPrimary>
      </div>
      {empty ? (
        <ObQuiet onClick={() => onJump(STEP.linkedin)} data-testid="ob-ready-connect">
          Connect LinkedIn
        </ObQuiet>
      ) : null}
    </div>
  );
}
