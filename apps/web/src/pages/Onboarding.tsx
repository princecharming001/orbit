import {
  countryForTimeZone,
  FUNCTION_LABELS,
  isPersonalEmailDomain,
  OWN_WORDS_MAX,
  ownWordsOf,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, Linkedin, Lock, Minus, Plus, RefreshCw, Upload, Users, X } from 'lucide-react';
import {
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { keepLinkedInPick, linkedInCompanySuggestions } from '../components/CompanyChooser';
import { CompanyLogo } from '../components/CompanyLogo';
import { EmailTypoHint } from '../components/EmailTypoHint';
import { Logo } from '../components/Logo';
import SetupOrbi from '../components/mascot/SetupOrbi';
import { fileImportLine, importProgressLine, readyImportLine } from '../components/onboarding/fileImportLine';
import {
  ObBack,
  ObHeader,
  ObInput,
  ObLabel,
  ObPanel,
  ObPrimary,
  ObQuiet,
  ObSecondary,
  ObSelect,
  ObTextArea,
  OnboardingLayout,
} from '../components/onboarding/OnboardingLayout';
import { PhoneField, type PhoneValue } from '../components/PhoneField';
import { NotifyLine } from '../components/sync/ReadyChecklist';
import { WEEKLY_TARGET_DEFAULT, WeeklyTargetSlider } from '../components/WeeklyTargetSlider';
import { clipWords } from '../data/clip';
import { suggestCompanies } from '../data/companies';
import { companyNote as companyNoteFor, splitCompanyInput, unknownCompanies } from '../data/companyInput';
import { defaultCycle, gradYearChoices, yearChoiceLabel } from '../data/options';
import {
  companyNameProblem,
  emailProblem,
  goalTextProblem,
  NAME_MAX,
  nameProblem,
} from '../data/profileInput';
import { schoolDomainFor, suggestSchools } from '../data/schools';
import { db, type IntegrationAccount } from '../db/schema';
import { buildFirstBrief, markOnboardingDone, setOnboardingStep } from '../engine/account';
import { adultConfirmation, adultConfirmedAt, confirmAdult } from '../engine/ageTerms';
import { DEMO_USER_ID } from '../engine/demoUser';
import { GOAL_KIND_TITLES, listGoals, saveGoal } from '../engine/goals';
import { instant } from '../engine/instant';
import {
  connectionsText,
  dropEmptyLinkedInImports,
  importLinkedInExport,
  isEmptyLinkedInImport,
} from '../engine/linkedin';
import { connectLinkedInLive, liveLinkedInAvailable } from '../engine/linkedinLive';
import { type MembershipState, membershipStatus, redeemMembershipCode } from '../engine/membership';
import { bestPlan, dollars, perMonth, planLength, savedPercent } from '../engine/membershipPlans';
import { saveContact } from '../engine/notify';
import { saveOwnWords } from '../engine/ownWords';
import { pullNow } from '../engine/serverSync';
import { removeTargetCompany, saveGoals, updateLimits, updateProfile } from '../engine/settings';
import { addTargetCompanies } from '../engine/targets';
import { startGoogleSignIn } from '../integrations/orbitApi';
import { useAccount } from '../state/account';
import { useReadiness, watchReadiness } from '../state/readiness';
import { useSession } from '../state/session';
import { cx, FunctionPicker, Spinner } from '../ui';
import { Suggest } from '../ui/Suggest';
import {
  countedSteps,
  OPTIONAL_STEPS,
  resolveStep,
  STEP,
  STEP_TITLES,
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
function isLinkedIn(i: Pick<IntegrationAccount, 'provider' | 'syncState'>): boolean {
  return (i.provider === 'linkedin_csv' || i.provider === 'linkedin_live') && !isEmptyLinkedInImport(i);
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
  const STEPS = visibleSteps(signedIn);
  useEffect(() => {
    // each step opens at its title, not scrolled down to where the last step's button was
    void step;
    window.scrollTo(0, 0);
  }, [step]);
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
  if (done && idx === -1) return <Navigate to="/" replace />;
  if (!done) {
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
    await setOnboardingStep(user.id, next);
    nav(`/onboarding/${stepAddress(next)}`, { state: { fromStep: step } });
  };
  // Back is the browser's Back when the step before is where the student came from, so the browser's own Back
  // button afterwards keeps going back instead of returning to the step just left
  const back = (to: number) => {
    if ((location.state as { fromStep?: number } | null)?.fromStep === to) nav(-1);
    else nav(`/onboarding/${stepAddress(to)}`, { replace: true, state: { fromStep: step } });
  };
  const jump = (to: number) => nav(`/onboarding/${stepAddress(to)}`, { state: { fromStep: step } });
  // a step reached from a later one (Back, or an Add on Ready) slides in from the left
  const from = (location.state as { fromStep?: number } | null)?.fromStep;
  const direction = from !== undefined && from > step ? 'back' : 'forward';
  const finish = async () => {
    // Orbit opens at once; the first brief is built behind it (account mode: from what the server has read so far,
    // pulled first) and shows up on Home as soon as it is ready
    const fresh = await markOnboardingDone(user.id);
    void clearSetupDrafts(user.id).catch(() => undefined);
    nav('/');
    if (!fresh) return;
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
  let body: ReactNode = null;
  if (step === STEP.welcome)
    body = (
      <StepWelcome accountMode={account.mode} signedIn={signedIn} onNext={() => go(after(STEP.welcome))} />
    );
  else if (step === STEP.you) body = <StepYou onNext={() => go(after(STEP.you))} />;
  else if (step === STEP.goals)
    body = <StepGoals onNext={() => go(after(STEP.goals))} onBack={() => back(before(STEP.goals))} />;
  // set up already (sent here by a paid feature the server refused): once a member, back to Orbit
  else if (step === STEP.pay) body = <StepPay onNext={() => (done ? nav('/') : go(after(STEP.pay)))} />;
  else if (step === STEP.linkedin)
    body = <StepLinkedIn signedIn={signedIn} onNext={() => go(after(STEP.linkedin))} />;
  else if (step === STEP.phone)
    body = (
      <StepPhone
        email={signedIn ? (account.user?.email ?? user.email) : user.email}
        onNext={() => go(after(STEP.phone))}
      />
    );
  else if (step === STEP.ready)
    body = <StepReady account={signedIn ? account.user?.email : undefined} onFinish={finish} onJump={jump} />;
  return (
    <>
      <OnboardingLayout
        steps={counted.map((s, i) => ({ title: STEP_TITLES[s]!, status: statuses[i]! }))}
        // Welcome is before the first step, Ready after the last
        index={step === STEP.welcome ? -1 : step === STEP.ready ? counted.length : counted.indexOf(step)}
        optional={OPTIONAL_STEPS.has(step)}
        stepKey={step}
        direction={direction}
        // Goals saves what is on screen before it goes back, so it brings its own Back
        onBack={step === STEP.goals ? undefined : onBack}
      >
        {body}
      </OnboardingLayout>
      <SetupOrbi step={step} hello="Hi, I'm Orbi. I'll stay with you through this." />
    </>
  );
}

/** The back arrow for a step that must save before it leaves (the layout's arrow, with the step's own action). */
function BackArrow({ onClick }: { onClick: () => void }) {
  return <ObBack onClick={onClick} />;
}

/** Says what is missing while the button above it is disabled. */
function Missing({ children, near }: { children: ReactNode; near?: boolean }) {
  return (
    <p
      className={cx('text-center text-[13px]', near ? 'mt-2.5 text-ink-2' : 'mt-3 text-ink-3')}
      data-testid="ob-missing"
    >
      {children}
    </p>
  );
}

/** One quiet line under a step's buttons: what is not asked here, and where it is. */
function Note({ children }: { children: ReactNode }) {
  return (
    <p className="mt-3 text-center text-[13px] text-ink-3" data-testid="ob-note">
      {children}
    </p>
  );
}

/** A round mark above a step's title. */
function StepMark({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-12 w-12 items-center justify-center rounded-xl border border-line bg-white text-ink shadow-[var(--shadow-card)]">
      {children}
    </span>
  );
}

/** One line of a "what this does" list: a check, then the words. */
/**
 * What connecting LinkedIn does, as three marks on one thread instead of a list: your people come in, they stay current,
 * and nothing goes out until you say so.
 */
function LinkedInFlow() {
  const marks = [
    { icon: Users, label: 'Your connections come in' },
    { icon: RefreshCw, label: 'New ones show up on their own' },
    { icon: Check, label: 'You approve every message' },
  ];
  return (
    <ol
      className="relative mx-auto grid max-w-[420px] grid-cols-3 gap-2 pt-1"
      data-testid="ob-linkedin-flow"
      aria-label="What connecting does"
    >
      {/* the thread the marks sit on */}
      <span
        aria-hidden
        className="absolute left-[16.7%] right-[16.7%] top-[22px] border-t border-dashed border-[#d4d2ce]"
      />
      {marks.map(({ icon: Icon, label }) => (
        <li key={label} className="relative flex flex-col items-center gap-2.5 text-center">
          <span className="grid h-10 w-10 place-items-center rounded-full border border-line bg-canvas text-ink shadow-[0_1px_2px_rgba(10,10,10,0.05)]">
            <Icon size={17} strokeWidth={1.8} aria-hidden />
          </span>
          <span className="text-balance text-[13px] leading-[1.35] text-ink-2">{label}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * "I am 18 or older and agree to the Terms and Privacy Policy" (engine/ageTerms.ts): one small box on the first step a
 * student sees, required to go on, and never shown again once ticked. `box` is undefined when there is nothing to
 * ask (already confirmed, or still being read); `ok` is false until it is ticked.
 */
function useAgeTerms(userId: string) {
  // null: read, and not confirmed yet; undefined: still reading
  const stored = useLiveQuery(async () => (await adultConfirmation(userId)) ?? null, [userId]);
  // a tick carried through Google sign-in is kept on this profile once it is read, outside the live query: a live
  // query only reads (a write inside one throws, and the page would crash)
  useEffect(() => {
    if (stored) void adultConfirmedAt(userId).catch(() => undefined);
  }, [userId, stored]);
  const [ticked, setTicked] = useState(false);
  // never the made-up demo student: nobody is signing up there
  const asking = stored === null && userId !== DEMO_USER_ID;
  const id = useId();
  const link = 'font-medium text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink';
  const box = asking ? (
    <label
      htmlFor={id}
      className="flex items-start gap-2.5 text-left text-[13px] leading-[1.5] text-ink-2 cursor-pointer"
    >
      <input
        id={id}
        type="checkbox"
        required
        aria-required="true"
        checked={ticked}
        onChange={(e) => setTicked(e.target.checked)}
        className="mt-[3px] h-4 w-4 shrink-0 rounded-[4px] border-line accent-[#0a0a0a]"
        data-testid="ob-age-terms"
      />
      <span>
        I am 18 or older and agree to the{' '}
        <a className={link} href={`${import.meta.env.BASE_URL}terms/`} target="_blank" rel="noopener">
          Terms
        </a>{' '}
        and{' '}
        <a className={link} href={`${import.meta.env.BASE_URL}privacy/`} target="_blank" rel="noopener">
          Privacy Policy
        </a>
        .
      </span>
    </label>
  ) : undefined;
  return {
    box,
    ok: stored !== undefined && (!asking || ticked),
    confirm: async (opts: { carry?: boolean } = {}) => {
      if (asking && ticked) await confirmAdult(userId, opts);
    },
  };
}

function StepWelcome({
  onNext,
  accountMode,
  signedIn,
}: {
  onNext: () => void;
  /** this build has an Orbit server: Google sign-in is offered first */
  accountMode?: boolean;
  signedIn?: boolean;
}) {
  const offerGoogle = accountMode && !signedIn;
  const terms = useAgeTerms(useSession().user!.id);
  return (
    <div className="text-center pt-[8vh] sm:pt-12" data-testid="ob-welcome">
      <div className="mb-7 flex justify-center">
        <span className="inline-flex h-[72px] w-[72px] items-center justify-center rounded-[20px] border border-line bg-white shadow-[0_1px_2px_rgba(16,24,40,0.05),0_8px_24px_rgba(16,24,40,0.06)]">
          <Logo size={44} />
        </span>
      </div>
      <h1 className="text-[32px] sm:text-[36px] leading-[1.1] font-semibold tracking-[-0.025em] text-ink">
        Welcome to Orbit
      </h1>
      <p className="mt-3 text-[15px] leading-[1.55] text-ink-2 text-balance">
        Orbit finds the people in your network worth a coffee chat, and helps you write to them, one message
        at a time.
      </p>
      {terms.box && <div className="mt-7 flex justify-center">{terms.box}</div>}
      {/* the reason is under the box it is about, in the ordinary colour, not under a grey button in grey */}
      {terms.box && !terms.ok && <Missing near>Tick the box to continue.</Missing>}
      {offerGoogle ? (
        <>
          <ObPrimary
            className={terms.box ? 'mt-4' : 'mt-8'}
            disabled={!terms.ok}
            onClick={async () => {
              // signing in makes them the account's profile in this browser: the tick goes with them
              await terms.confirm({ carry: true });
              startGoogleSignIn();
            }}
            data-testid="ob-google-signin"
          >
            <GoogleMark /> Continue with Google
          </ObPrimary>
          <ObQuiet
            className="mt-3"
            disabled={!terms.ok}
            onClick={async () => {
              await terms.confirm();
              onNext();
            }}
            data-testid="ob-without-google"
          >
            Get started without Google
          </ObQuiet>
          <p className="mt-4 text-[13px] text-ink-3 text-balance">
            Orbit reads your email and calendar to find who you know. You approve every message before it goes
            anywhere.
          </p>
        </>
      ) : (
        <>
          <ObPrimary
            className={terms.box ? 'mt-4' : 'mt-8'}
            disabled={!terms.ok}
            onClick={async () => {
              await terms.confirm();
              onNext();
            }}
          >
            {signedIn ? 'Continue' : 'Get started'}
          </ObPrimary>
          {!signedIn && (
            <p className="mt-4 text-[13px] text-ink-3">
              Takes about three minutes. Everything stays in this browser.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Google's "G", drawn inline (no external image under the CSP). */
function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden className="mr-1 shrink-0">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}

/** The school domain an email implies ("umich.edu" for jpark@umich.edu), or '' for a non-school address. */
function autoDomain(email: string): string {
  return /@([\w.-]+\.edu)$/i.exec(email.trim())?.[1]?.toLowerCase() ?? '';
}

function StepYou({ onNext }: { onNext: () => void }) {
  const user = useSession().user!;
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
  const now = new Date();
  // seniors and recent graduates are here too, and so are the years a master's or a PhD runs to
  const degree = user.degree || undefined;
  const years = gradYearChoices(now, degree, Number(f.graduationYear) || undefined);
  // the cursor starts in the first empty field, so someone at a keyboard can type at once (a phone is left alone: the
  // keyboard would cover the page before it was read)
  const focused = useRef(false);
  useEffect(() => {
    if (!draft.ready || focused.current) return;
    focused.current = true;
    if (!window.matchMedia?.('(pointer: fine)').matches) return;
    const first = [
      ['ob-name', f.fullName],
      ['ob-email', f.email],
      ['ob-school', f.school],
    ].find(([, v]) => !v?.trim());
    if (first) document.getElementById(first[0]!)?.focus({ preventScroll: true });
  }, [draft.ready]);
  if (!draft.ready) return null;
  const nameLength = Array.from(f.fullName).length;
  return (
    <form onSubmit={save} noValidate {...draft.touch}>
      <ObHeader title="Tell us about you" />
      <div className="space-y-5">
        <div>
          <ObLabel htmlFor="ob-name" hint={nameLength >= 40 ? `${nameLength} of ${NAME_MAX}` : undefined}>
            Full name
          </ObLabel>
          <ObInput
            id="ob-name"
            value={f.fullName}
            onChange={(e) => setF({ ...f, fullName: e.target.value })}
            onBlur={() => setNameTouched(true)}
            placeholder="Alex Rivera"
            autoComplete="name"
            maxLength={NAME_MAX}
            aria-required="true"
            aria-invalid={nameTouched && !!nameMessage}
            aria-describedby={nameTouched && nameMessage ? 'ob-name-error' : undefined}
            data-testid="ob-name"
          />
          {nameTouched && nameMessage ? (
            <p id="ob-name-error" className="mt-1.5 text-[12.5px] text-bad" data-testid="ob-name-error">
              {nameMessage}
            </p>
          ) : null}
        </div>
        <div>
          <ObLabel htmlFor="ob-email" hint="Your school email is best">
            Email
          </ObLabel>
          <ObInput
            id="ob-email"
            type="email"
            value={f.email}
            onChange={(e) => setF({ ...f, email: e.target.value })}
            onBlur={() => setEmailTouched(true)}
            placeholder="alex@cornell.edu"
            autoComplete="email"
            aria-required="true"
            aria-invalid={emailTouched && !!emailMessage}
            aria-describedby={
              emailTouched && emailMessage ? 'ob-email-error' : domain ? 'ob-school-domain' : undefined
            }
            data-testid="ob-email"
          />
          {emailTouched && emailMessage ? (
            <p id="ob-email-error" className="mt-1.5 text-[12.5px] text-bad" data-testid="ob-email-error">
              {emailMessage}
            </p>
          ) : (
            <EmailTypoHint email={f.email} onFix={(email) => setF({ ...f, email })} />
          )}
          {domain && !ownDomain ? (
            <p
              id="ob-school-domain"
              className="mt-1.5 text-[12.5px] text-ink-3"
              data-testid="ob-school-domain"
            >
              Orbit will look for {domain} addresses to spot alumni.
            </p>
          ) : null}
        </div>
        <div className="grid gap-5 sm:grid-cols-[1fr_168px] sm:gap-3">
          <div>
            <ObLabel htmlFor="ob-school">School</ObLabel>
            <Suggest
              id="ob-school"
              input={ObInput}
              value={f.school}
              onChange={(school) => setF({ ...f, school })}
              // the school the email above belongs to comes first (umich.edu: Ann Arbor, not Dearborn)
              suggest={(q) => suggestSchools(q, 8, { email: f.email })}
              minChars={2}
              placeholder="Start typing your school"
              aria-required="true"
              data-testid="ob-school"
            />
          </div>
          <div>
            <ObLabel htmlFor="ob-year">Graduation year</ObLabel>
            <ObSelect
              id="ob-year"
              value={f.graduationYear}
              onChange={(e) => setF({ ...f, graduationYear: e.target.value })}
              aria-required="true"
              className={f.graduationYear ? undefined : 'text-[#a59f97]'}
              data-testid="ob-year"
            >
              <option value="">Choose</option>
              {years.map((y) => (
                <option key={y} value={String(y)} className="text-ink">
                  {y} ({yearChoiceLabel(y, degree, now)})
                </option>
              ))}
            </ObSelect>
          </div>
        </div>
      </div>
      {terms.box && <div className="mt-7">{terms.box}</div>}
      <ObPrimary
        type="submit"
        className={terms.box ? 'mt-4' : 'mt-8'}
        disabled={missing.length > 0 || busy || !terms.ok}
      >
        Continue
      </ObPrimary>
      {missing.length > 0 ? (
        <Missing>{missingLine()}</Missing>
      ) : terms.box && !terms.ok ? (
        <Missing>Tick the box to continue.</Missing>
      ) : null}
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

/**
 * What you want: the goal in the student's own words, the kind of work, companies to start with (a company is named
 * here and only here: the goal sentence is never read as one) and how many first messages a week. The goal is always
 * recruiting here; the other goals (fundraising, hiring and the rest) are in Settings, Goals.
 */
function StepGoals({ onNext, onBack }: { onNext: () => void; onBack: () => void }) {
  const user = useSession().user!;
  // null once read and absent; undefined only while loading
  const goals = useLiveQuery(async () => (await db.goals.get(user.id)) ?? null, [user.id]);
  const tcs =
    useLiveQuery(() => db.targetCompanies.where('userId').equals(user.id).toArray(), [user.id]) ?? [];
  const [fns, setFns] = useState<string[]>([]);
  // what they want, in their words
  const [aim, setAim] = useState('');
  const [goalError, setGoalError] = useState<string>();
  const [weekly, setWeekly] = useState(WEEKLY_TARGET_DEFAULT);
  const storedWeekly = useLiveQuery(
    async () => (await db.settings.get(user.id))?.weeklyOutreachTarget,
    [user.id],
  );
  const [company, setCompany] = useState('');
  const [companyNote, setCompanyNote] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // what was picked and typed is kept as it is, so a reload or the browser's Back brings it back; a draft wins over
  // what is stored, whichever of the two arrives first
  const draftFound = useRef(false);
  const draft = useStepDraft(user.id, 'goals', { fns, aim, weekly, company }, (saved) => {
    draftFound.current = true;
    if (saved.fns) setFns(saved.fns);
    if (typeof saved.aim === 'string') setAim(saved.aim);
    if (typeof saved.weekly === 'number') setWeekly(saved.weekly);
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
            className="w-full h-7 bg-transparent px-2 text-[15px] text-ink placeholder:text-[#a59f97] outline-none"
          />
        );
      },
    [],
  );
  const loaded = useRef(false);
  useEffect(() => {
    // fill the form once from what is stored; later saves (Back, Continue) must not reset what is being chosen
    if (goals === undefined || loaded.current) return;
    loaded.current = true;
    if (goals && !draftFound.current) {
      setFns(goals.targetFunctions);
      setAim(ownWordsOf(goals).aim ?? '');
    }
  }, [goals]);
  // the weekly goal is read on its own: it lives in the settings, which can arrive after the goals
  const weeklyLoaded = useRef(false);
  useEffect(() => {
    if (storedWeekly === undefined || weeklyLoaded.current) return;
    weeklyLoaded.current = true;
    if (!draftFound.current) setWeekly(storedWeekly);
  }, [storedWeekly]);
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
  /** Keep what is on screen, whichever way the student leaves the step (a company typed but not added included). */
  const persist = async () => {
    if (company.trim() && !companyNameProblem(company)) await addCompany();
    await saveGoals(user.id, {
      // what fits today's date and their year: a senior looks for full-time work, not for next summer
      cycleLabel: goals?.cycleLabel ?? defaultCycle(new Date(), user.graduationYear),
      targetFunctions: fns,
      ambition: ambitionFor(weekly),
    });
    // the goal is words: a link is not saved here (the line under the box says where it goes)
    if (!goalTextProblem(aim)) await saveOwnWords(user, { aim });
    await updateLimits(user.id, { weeklyOutreachTarget: weekly });
  };
  const example = COMPANY_EXAMPLE[fns[0] ?? ''] ?? 'Stripe';
  if (!draft.ready) return null;
  const aimProblem = goalTextProblem(aim);
  const companyProblem = companyNameProblem(company);
  const starters = COMPANY_STARTERS.filter(
    (n) => !tcs.some((t) => t.nameRaw.trim().toLowerCase() === n.toLowerCase()),
  );
  return (
    <div {...draft.touch}>
      <BackArrow
        onClick={async () => {
          // Back always goes back, even if saving the picks failed
          await persist().catch((err) => console.warn('goals', err));
          await draft.discard();
          onBack();
        }}
      />
      <ObHeader title="What do you want?" />
      <div className="space-y-7">
        <div>
          <ObLabel htmlFor="ob-aim" hint="Optional">
            Your goal, in a few words
          </ObLabel>
          <ObTextArea
            id="ob-aim"
            value={aim}
            onChange={(e) => setAim(e.target.value)}
            placeholder="A summer internship at a bank or a startup"
            maxLength={OWN_WORDS_MAX}
            aria-invalid={!!aimProblem}
            aria-describedby={aimProblem ? 'ob-aim-error' : undefined}
            data-testid="ob-aim"
          />
          {aimProblem ? (
            <p
              id="ob-aim-error"
              className="mt-1.5 text-[12.5px] text-bad"
              role="alert"
              data-testid="ob-aim-error"
            >
              {aimProblem}
            </p>
          ) : null}
        </div>
        <div>
          <ObLabel hint="Optional">What kind of work</ObLabel>
          <FunctionPicker value={fns} onChange={setFns} testIdPrefix="ob-fn" variant="pill" />
        </div>
        <div>
          <ObLabel htmlFor="ob-company" hint="Optional">
            Companies you would love to work at
          </ObLabel>
          {/* a token field: each company is a chip with its logo and remove button, typing adds the next */}
          <div
            className="min-h-11 w-full rounded-[10px] border border-line bg-white px-1.5 py-1.5 flex flex-wrap items-center gap-1.5 transition-[border-color,box-shadow] hover:border-[#d4d2ce] focus-within:border-ink focus-within:ring-[3px] focus-within:ring-ink/[0.08] cursor-text"
            onClick={(e) => {
              if (e.target === e.currentTarget) inputRef.current?.focus();
            }}
          >
            {tcs.map((t) => (
              <span
                key={t.id}
                className="inline-flex max-w-full items-center h-7 rounded-md bg-canvas-2 pl-1.5 pr-0.5 text-[13.5px] text-ink"
                title={t.nameRaw}
              >
                <CompanyLogo name={t.nameRaw} size={16} decorative />
                {/* a long name is cut with an ellipsis, so the remove button beside it is always on screen */}
                <span className="min-w-0 truncate px-1">{t.nameRaw}</span>
                <button
                  type="button"
                  className="h-6 w-6 shrink-0 inline-flex items-center justify-center rounded text-ink-3 hover:text-ink hover:bg-black/[0.06]"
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
              className="flex-1 min-w-[9rem]"
              input={CompanyInput}
              id="ob-company"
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
              placeholder={tcs.length ? 'Add another' : `${example}, or a few separated by commas`}
              data-testid="ob-company"
            />
            {company.trim() ? (
              <button
                type="button"
                onClick={() => addCompany()}
                disabled={!!companyProblem}
                className="h-7 px-2.5 rounded-md bg-ink text-white text-[13px] font-medium hover:bg-[#262d3f] disabled:opacity-40 disabled:hover:bg-ink"
              >
                Add
              </button>
            ) : null}
          </div>
          {!tcs.length && starters.length ? (
            <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Companies to start with">
              {starters.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => void addCompany(n)}
                  className="inline-flex h-8 items-center gap-1 rounded-full border border-line bg-white px-3 text-[13px] text-ink-2 transition-colors hover:border-[#d4d2ce] hover:text-ink focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ink/15"
                  data-testid="ob-company-starter"
                >
                  <Plus size={12} aria-hidden />
                  {n}
                </button>
              ))}
            </div>
          ) : null}
          {companyProblem ? (
            <p className="mt-1.5 text-[12.5px] text-bad" role="alert" data-testid="ob-company-error">
              {companyProblem}
            </p>
          ) : companyNote ? (
            <p className="text-[12.5px] text-ink-3 mt-1.5" role="status">
              {companyNote}
            </p>
          ) : null}
        </div>
        <div>
          <ObLabel>First messages a week</ObLabel>
          <WeeklyTargetSlider value={weekly} onChange={setWeekly} testId="ob-pace" />
        </div>
      </div>
      <ObPrimary
        className="mt-8"
        disabled={!!aimProblem || !!companyProblem || busy}
        onClick={async () => {
          setBusy(true);
          setGoalError(undefined);
          try {
            await persist();
            await saveRecruiting();
            await draft.discard();
            onNext();
          } catch (e) {
            setGoalError(String((e as Error).message ?? e));
          } finally {
            setBusy(false);
          }
        }}
      >
        Continue
      </ObPrimary>
      {goalError && (
        <p className="mt-3 text-[13px] text-bad text-center" role="alert">
          {goalError}
        </p>
      )}
    </div>
  );
}

function StepLinkedIn({ onNext, signedIn }: { onNext: () => void; signedIn?: boolean }) {
  const user = useSession().user!;
  // LinkedIn connects through Unipile's sign-in; the file upload is only for a build with no live LinkedIn at all
  // (the tests' and a copy run without Orbit's server), never offered beside the live sign-in
  const live = signedIn || liveLinkedInAvailable(user);
  const showUpload = !live;
  const [busy, setBusy] = useState<string>();
  const [upBusy, setUpBusy] = useState<string>();
  const [result, setResult] = useState<string>();
  const [note, setNote] = useState<string>();
  const [error, setError] = useState<string>();
  // an import done earlier (before Back, or on another visit) still shows, so the step never looks undone
  const earlier = useLiveQuery(
    () => db.integrations.where('userId').equals(user.id).filter(isLinkedIn).first(),
    [user.id],
  );
  const connectLive = async () => {
    setError(undefined);
    setNote(undefined);
    setBusy('Waiting for LinkedIn…');
    try {
      const r = await connectLinkedInLive(user, {
        onProgress: (n) => setBusy(`Importing ${n} connections…`),
      });
      if (r.ok)
        setResult(
          r.rows
            ? `${connectionsImported(r.rows)} so far. The rest keep coming in the background.`
            : 'LinkedIn is connected. Your connections are coming in the background.',
        );
      else if (r.reason === 'unconfigured') setNote(r.message);
      else if (r.reason === 'error') setError(r.message);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(undefined);
    }
  };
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
        icon={
          <StepMark>
            <Linkedin size={22} aria-hidden />
          </StepMark>
        }
        title={live ? 'Bring in your LinkedIn' : 'Upload your LinkedIn connections file'}
        subtitle="Orbit looks through the people you already know for alumni and anyone at your target companies."
      />
      {done ? (
        <div
          className="flex items-center gap-3 rounded-xl border border-line bg-white px-4 py-3.5 text-[14px]"
          data-testid="ob-linkedin-done"
        >
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-good text-white">
            <Check size={14} aria-hidden />
          </span>
          <span className="text-ink">{result || doneBefore}</span>
        </div>
      ) : live ? (
        <LinkedInFlow />
      ) : null}
      {note && (
        <p
          className="mb-4 rounded-[10px] bg-canvas-2 px-3.5 py-2.5 text-[13.5px] text-ink-2 text-center"
          role="status"
        >
          {note}
        </p>
      )}
      {!done && showUpload && (
        <div className={live ? 'mt-4' : undefined}>
          <ObPanel>
            <ol className="px-4 py-3.5 space-y-2 text-[13.5px] leading-[1.5] text-ink-2 list-decimal pl-9">
              <li>
                On LinkedIn, open{' '}
                <strong className="font-medium text-ink">
                  Settings, Data privacy, Get a copy of your data
                </strong>
                .
              </li>
              <li>
                Choose <strong className="font-medium text-ink">Connections</strong> and request the archive.
                It arrives by email, usually within ten minutes.
              </li>
              <li>Upload the ZIP as it is, or Connections.csv from inside it.</li>
            </ol>
          </ObPanel>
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
      <div className="mt-8 space-y-3">
        {done ? (
          <ObPrimary onClick={onNext}>Continue</ObPrimary>
        ) : live ? (
          <>
            <ObPrimary onClick={connectLive} disabled={!!busy} data-testid="ob-linkedin-live">
              {busy ? (
                <>
                  <Spinner className="border-white/30 border-t-white" /> {busy}
                </>
              ) : (
                'Connect LinkedIn'
              )}
            </ObPrimary>
          </>
        ) : null}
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
function StepPhone({ email, onNext }: { email?: string; onNext: () => void }) {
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
      <ObHeader
        title="Get a text when Orbit is ready"
        subtitle={
          <>
            Importing your network takes a few minutes. We'll text you
            {email ? (
              <>
                , and email you at <span className="text-ink-2">{email}</span>,
              </>
            ) : null}{' '}
            the moment it's done.
          </>
        }
      />
      <ObLabel htmlFor="ob-phone-input">Mobile number</ObLabel>
      <PhoneField
        id="ob-phone-input"
        label="Mobile number"
        autoFocus
        value={given}
        defaultCountry={countryForTimeZone(user.timezone) ?? 'US'}
        onChange={setPhone}
      />
      <ObPrimary type="submit" className="mt-8" disabled={!phone?.valid} data-testid="ob-phone-save">
        Continue
      </ObPrimary>
      {/* a number that is not whole yet says why Continue waits, as every other step does */}
      {phone && !phone.empty && !phone.valid && (
        <Missing>Enter the whole number, with its area code, to continue.</Missing>
      )}
      <ObQuiet className="mt-3" type="button" onClick={onNext} data-testid="ob-phone-skip">
        Skip, just email me
      </ObQuiet>
    </form>
  );
}

/**
 * The membership: $30 once, paid on Stripe's page, or a code that waives it. A member (everyone who joined before
 * this, the owner, someone who already paid) goes straight on. Back from Stripe the address carries `?paid=`, and the
 * step waits a little for Stripe's word to reach the server.
 */
function StepPay({ onNext }: { onNext: () => void }) {
  const location = useLocation();
  const back = new URLSearchParams(location.search).has('paid');
  const user = useSession().user!;
  const [state, setState] = useState<MembershipState>();
  const [picked, setPicked] = useState<string>();
  const companies = useLiveQuery(
    async () => (await db.targetCompanies.where('userId').equals(user.id).toArray()).map((t) => t.nameRaw),
    [user.id],
  );
  const [waiting, setWaiting] = useState(back);
  const [codeOpen, setCodeOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [codeError, setCodeError] = useState<string>();
  const next = useRef(onNext);
  next.current = onNext;
  useEffect(() => {
    let live = true;
    let tries = 0;
    const look = async () => {
      const s = await membershipStatus();
      if (!live) return;
      if (s.member) {
        next.current();
        return;
      }
      setState(s);
      // back from Stripe: the webhook takes a few seconds; ask again for about a minute
      if (back && ++tries < 30) setTimeout(() => void look(), 2000);
      else setWaiting(false);
    };
    void look();
    return () => {
      live = false;
    };
  }, [back]);
  const redeem = async () => {
    if (!code.trim() || busy) return;
    setBusy(true);
    setCodeError(undefined);
    const r = await redeemMembershipCode(code);
    setBusy(false);
    if (r.ok) onNext();
    else setCodeError(r.message);
  };
  if (!state || waiting)
    return (
      <div className="py-10 text-center text-[14px] text-ink-3" data-testid="ob-pay-checking">
        <Spinner /> {waiting ? 'Confirming your payment…' : 'One moment…'}
      </div>
    );
  const plans = state.plans ?? [];
  const plan = plans.find((p) => p.id === picked) ?? bestPlan(plans);
  const payUrl = plan?.payUrl ?? state.payUrl;
  const price = plan ? dollars(plan.cents) : '$30';
  const first = user.fullName.trim().split(/\s+/)[0];
  const gains = [
    companies?.length
      ? `Find who can introduce you at ${companies.slice(0, 2).join(' and ')}`
      : 'Find who can introduce you',
    'A draft for every coffee chat ask',
    'Follow-ups and thank-yous on time',
  ];
  return (
    <div data-testid="ob-pay">
      <ObHeader title={first ? `Your orbit is almost ready, ${first}` : 'Your orbit is almost ready'} />
      <ul className="mx-auto mb-6 w-fit max-w-full space-y-2.5 text-[14.5px] text-ink-2">
        {gains.map((g) => (
          <li key={g} className="flex items-start gap-2.5">
            <Check size={16} strokeWidth={2.2} className="mt-[3px] shrink-0 text-ink" aria-hidden />
            {g}
          </li>
        ))}
      </ul>
      {plans.length > 1 ? (
        <fieldset className="mb-1 space-y-2" data-testid="ob-pay-plans">
          <legend className="sr-only">How long to join for</legend>
          {plans.map((p) => {
            const saved = savedPercent(p, plans);
            const on = p.id === plan?.id;
            return (
              <label
                key={p.id}
                className={cx(
                  'flex cursor-pointer items-center gap-3 rounded-[16px] border bg-white px-4 py-3 transition-[border-color,box-shadow] has-focus-visible:ring-4 has-focus-visible:ring-ink/10',
                  on
                    ? 'border-ink shadow-[inset_0_0_0_1px_var(--color-ink)]'
                    : 'border-line hover:border-[#d4d2ce]',
                )}
                data-testid={`ob-pay-plan-${p.id}`}
              >
                <input
                  type="radio"
                  name="ob-pay-plan"
                  checked={on}
                  onChange={() => setPicked(p.id)}
                  className="h-4 w-4 shrink-0 accent-ink outline-none"
                />
                <span className="flex min-w-0 flex-1 items-center gap-2 text-[15px] font-medium text-ink">
                  {planLength(p.months)}
                  {saved > 0 ? (
                    <span className="rounded-full bg-canvas-2 px-2 py-0.5 text-[12px] text-ink-2">
                      Save {saved}%
                    </span>
                  ) : null}
                </span>
                <span className="text-right">
                  <span className="block text-[15px] font-semibold text-ink">{dollars(p.cents)}</span>
                  <span className="block text-[12.5px] text-ink-3">
                    {dollars(Math.ceil(perMonth(p)))} a month
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
      ) : (
        <p className="mb-1 text-center" data-testid="ob-pay-price">
          <span className="text-[34px] font-semibold leading-none tracking-[-0.035em] text-ink">{price}</span>{' '}
          <span className="text-[15px] text-ink-2">once</span>
          <span className="mt-1.5 block text-[13.5px] text-ink-3">
            About five coffees. Never a subscription.
          </span>
        </p>
      )}
      {state.error && (
        <p className="mb-3 text-center text-[13px] text-bad" role="alert">
          {state.error}
        </p>
      )}
      {back && !state.member && (
        <p className="mb-3 text-center text-[13px] text-ink-3" data-testid="ob-pay-pending">
          Stripe has not confirmed yet. If you paid, give it a minute and refresh.
        </p>
      )}
      <ObPrimary
        type="button"
        className="mt-5"
        disabled={!payUrl}
        onClick={() => {
          if (payUrl) window.location.assign(payUrl);
        }}
        data-testid="ob-pay-go"
      >
        Unlock Orbit for {price}
      </ObPrimary>
      <p className="mt-3 flex items-center justify-center gap-1.5 text-[12.5px] text-ink-3">
        <Lock size={12} aria-hidden />
        {plans.length > 1 ? 'One payment through Stripe. It does not renew.' : 'Secure checkout with Stripe'}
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
      ) : (
        <ObQuiet
          className="mt-3"
          type="button"
          onClick={() => setCodeOpen(true)}
          data-testid="ob-pay-have-code"
        >
          Have a code?
        </ObQuiet>
      )}
      {codeError && (
        <p className="mt-2 text-center text-[13px] text-bad" role="alert" data-testid="ob-pay-code-error">
          {codeError}
        </p>
      )}
    </div>
  );
}

/** The start of what the student is going for, in quotes, for the Ready summary. */
function aimSnippet(aim: string | undefined): string | undefined {
  const t = aim?.replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  // cut by characters as a reader sees them: slicing UTF-16 units ended an emoji answer in half a glyph
  return `\u201c${clipWords(t, 64)}\u201d`;
}

/** Three rings and two dots going round: the wait, and a nod to the name. */
function HoldingMark() {
  return (
    <svg viewBox="0 0 200 124" className="mx-auto h-[124px] w-[200px]" aria-hidden>
      <title>Orbit</title>
      <g fill="none" stroke="currentColor" className="text-accent" strokeWidth="0.8">
        <circle cx="100" cy="62" r="26" opacity="0.4" />
        <circle cx="100" cy="62" r="44" opacity="0.25" />
        <circle cx="100" cy="62" r="62" opacity="0.14" />
      </g>
      <g className="tour-orbit text-accent" fill="currentColor">
        <circle cx="100" cy="36" r="3.2" />
        <circle cx="144" cy="62" r="2.2" opacity="0.6" />
      </g>
      <g className="tour-orbit-slow text-accent" fill="currentColor">
        <circle cx="100" cy="124" r="2.6" opacity="0.5" />
      </g>
      <circle cx="100" cy="62" r="5" className="fill-accent" />
    </svg>
  );
}

function StepReady({
  account,
  onFinish,
  onJump,
}: {
  /** signed in to an Orbit account: its Google address */
  account?: string;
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
  const opened = useRef(false);
  useEffect(() => {
    if (!finishedWhileHere || opened.current) return;
    opened.current = true;
    void onFinish();
  }, [finishedWhileHere, onFinish]);
  const info = useLiveQuery(async () => {
    const [goals, companies, ints] = await Promise.all([
      db.goals.get(user.id),
      db.targetCompanies.where('userId').equals(user.id).count(),
      db.integrations.where('userId').equals(user.id).toArray(),
    ]);
    return { goals, companies, linkedin: ints.find(isLinkedIn) };
  }, [user.id]);
  const fns = (info?.goals?.targetFunctions ?? []).map((f) => FUNCTION_LABELS[f] ?? f);
  const aim = info?.goals ? ownWordsOf(info.goals).aim : undefined;
  const goalDetail = [
    aimSnippet(aim),
    fns.length > 2 ? `${fns.slice(0, 2).join(', ')} and ${fns.length - 2} more` : fns.join(' and '),
    info?.companies ? `${info.companies} target ${info.companies === 1 ? 'company' : 'companies'}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const rows: { key: string; title: string; detail: string; ok: boolean; step: number }[] = [
    {
      key: 'you',
      title: 'Your profile',
      detail: [user.fullName, user.school, user.graduationYear ? `class of ${user.graduationYear}` : '']
        .filter(Boolean)
        .join(', '),
      ok: true,
      step: STEP.you,
    },
    {
      key: 'goals',
      title: 'What you want',
      detail: goalDetail || 'Not set yet.',
      ok: !!goalDetail,
      step: STEP.goals,
    },
    {
      key: 'linkedin',
      title: 'People',
      detail: info?.linkedin ? linkedinLine(info.linkedin) : 'Nobody yet.',
      ok: !!info?.linkedin,
      step: STEP.linkedin,
    },
  ];
  if (account)
    rows.push({
      key: 'gmail',
      title: 'Gmail & Calendar',
      detail: `Connected as ${account}`,
      ok: true,
      step: STEP.welcome,
    });
  // the first import is running: nothing to look at and nothing to press, only a calm screen until it is all in
  if (importing && live)
    return (
      <div data-testid="ob-ready" data-holding="true" className="text-center">
        <HoldingMark />
        <h1 className="mt-2 text-[30px] font-normal leading-[1.1] tracking-[-0.025em] text-ink text-balance sm:text-[36px]">
          Setting up your network
        </h1>
        <p className="mt-3 text-[15px] leading-[1.55] text-ink-3 text-balance">
          Orbit is reading your email and LinkedIn. It takes a few minutes, and the next time you open it,
          everything will be there.
        </p>
        <div className="mt-5 flex justify-center">
          <NotifyLine notify={live.notify} readiness={live.readiness} addPhone={false} />
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onFinish();
            } finally {
              setBusy(false);
            }
          }}
          className="mt-10 text-[13px] text-ink-3 underline decoration-line underline-offset-2 hover:text-ink disabled:opacity-60"
          data-testid="ob-ready-open"
        >
          Open Orbit now
        </button>
      </div>
    );
  return (
    <div data-testid="ob-ready">
      <ObHeader
        icon={
          <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-ink text-white">
            <Check size={22} aria-hidden />
          </span>
        }
        title={importing ? "You're set up" : "You're all set"}
        subtitle={
          importing ? 'Orbit is reading your network now. You can start while it finishes.' : undefined
        }
      />
      <ObPanel>
        <ul className="stagger divide-y divide-[#eef0f3]">
          {rows.map((r) => {
            // until what was saved is read, a row says nothing: "Nobody yet" for a moment, then the real line, is wrong
            const wait = !info && (r.key === 'goals' || r.key === 'linkedin');
            return (
              <li
                key={r.key}
                className="flex items-center gap-3 px-4 py-3.5"
                data-testid={`ob-ready-${r.key}`}
                data-status={wait ? 'loading' : r.ok ? 'done' : 'skipped'}
              >
                <span
                  className={cx(
                    'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full',
                    r.ok && !wait ? 'bg-good text-white' : 'bg-canvas-2 text-ink-3',
                  )}
                >
                  {wait ? null : r.ok ? <Check size={14} aria-hidden /> : <Minus size={14} aria-hidden />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-medium text-ink">{r.title}</span>
                  <span className="block text-[13px] leading-[1.45] text-ink-3">
                    {wait ? '\u00a0' : r.detail}
                  </span>
                </span>
                {!r.ok && !wait && (
                  <button
                    type="button"
                    onClick={() => onJump(r.step)}
                    className="shrink-0 rounded-md px-2 py-1 text-[13px] font-medium text-ink-2 hover:text-ink hover:bg-black/[0.04]"
                  >
                    {r.key === 'goals' ? 'Add' : 'Connect'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </ObPanel>
      <ObPrimary
        className="mt-8"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onFinish();
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? (
          <>
            <Spinner className="border-white/30 border-t-white" /> Opening Orbit…
          </>
        ) : (
          'Open Orbit'
        )}
      </ObPrimary>
    </div>
  );
}
