// Domain types for Orbit. Mirrors docs/orbit/03-data-model.md, trimmed to what the client-side v1 stores.
import type { ContactFact, ContactMark } from './scoring/contact';
import type { RapportReading } from './scoring/rapport';
export type ID = string;

export type IntegrationProvider =
  | 'google'
  | 'linkedin_csv'
  /** the student's own LinkedIn account connected through Unipile, synced live */
  | 'linkedin_live'
  | 'granola'
  | 'fathom'
  | 'fireflies'
  /** Wispr Flow's Notetaker, read by signing in */
  | 'wispr'
  /** the student's Cal.com account: its event types become the booking link drafts offer */
  | 'calcom'
  /** the student's Calendly booking page, read the same way */
  | 'calendly'
  | 'wispr_export'
  | 'tracker_import'
  /** the Mac's Messages database, imported and read in the browser */
  | 'imessage'
  /** the student's Instagram account, connected through Unipile (plan 43) */
  | 'instagram'
  /** the student's X account, signed in with X (plan 43) */
  | 'x'
  /** the student's Zoom account: transcripts and summaries of their calls, and meeting links for invites */
  | 'zoom'
  /** Google Meet transcripts, read with the student's Google sign-in (an extra permission) */
  | 'google_meet'
  | 'demo';
export type PersonSource =
  | 'gmail'
  | 'calendar'
  | 'linkedin_csv'
  | 'enrichment'
  | 'tracker_import'
  | 'manual'
  /** found on LinkedIn beyond the student's connections and saved to contact: not someone they know yet */
  | 'linkedin_search'
  | 'note'
  | 'recommendation'
  /** someone the student texts, named in their Contacts */
  | 'imessage'
  /**
   * the person's own LinkedIn profile read live (plan 17 E): the source of truth for their current position, below
   * only the student's own edit
   */
  | 'linkedin_profile'
  /** an Instagram account that became a person: a chat partner or a bridge (plan 43 §3.3) */
  | 'instagram'
  /** an X account that became a person (plan 43 §3.3) */
  | 'x'
  | 'demo';
export type RelationshipType =
  | 'unknown'
  | 'recruiter'
  | 'alumni'
  | 'peer'
  | 'mentor'
  | 'professor'
  | 'family_friend'
  | 'colleague'
  | 'other';
export type AffiliationKind = 'employment' | 'education';
export type EdgeType =
  | 'co_tenure'
  | 'same_school_cohort'
  | 'email_cothread'
  | 'meeting_coattendee'
  | 'introduced_by'
  | 'same_current_company'
  /** both wrote on one thread (plan 16 §4.1) */
  | 'email_exchange'
  /** one wrote to the student with the other in To/Cc */
  | 'email_cc'
  /** LinkedIn mutual connection (Unipile connections_of) */
  | 'linkedin_mutual'
  /** an introducer Village returned */
  | 'village_path'
  /** one recommended the other on LinkedIn (plan 21) */
  | 'linkedin_recommendation'
  /** comments, replies, reposts and reactions on each other's LinkedIn posts (plan 21; supports, never creates, a route) */
  | 'linkedin_engagement'
  /** one named the other in a LinkedIn post (plan 21; support only) */
  | 'linkedin_mention'
  /** people with a real tie to both (plan 21; support only) */
  | 'common_contacts'
  /** the student said these two are close (plan 21) */
  | 'student_says_close'
  /**
   * Following each other on Instagram or X (plan 43 §3.7). No longer counted: retired (core RETIRED_TIE_KINDS), so a
   * row an earlier build stored is dropped by every reader. Kept in the type for those rows.
   */
  | 'instagram_mutual'
  | 'instagram_follow'
  | 'x_mutual'
  | 'x_follow';
export type TouchpointKind =
  | 'email_in'
  | 'email_out'
  | 'email_cc'
  | 'meeting'
  | 'linkedin_in'
  | 'linkedin_out'
  /**
   * A day of texts, Instagram or X messages (plan 43). No longer read or counted: Orbit reads LinkedIn, Gmail and
   * Google Calendar only. Kept in the type for rows an earlier build stored, which every reader leaves out.
   */
  | 'text_in'
  | 'text_out'
  | 'instagram_in'
  | 'instagram_out'
  | 'x_in'
  | 'x_out'
  | 'linkedin_connected'
  | 'linkedin_engaged'
  /** they commented on one of the student's LinkedIn posts (one per comment) */
  | 'linkedin_comment_in'
  /** the student commented on one of their LinkedIn posts (one per comment) */
  | 'linkedin_comment_out'
  /** they reacted to one of the student's LinkedIn posts (one per post; dated by the post, LinkedIn gives no time) */
  | 'linkedin_reaction_in'
  | 'note'
  | 'manual_log'
  | 'intro_observed';
export type ChatStage =
  | 'identified'
  | 'warming'
  | 'outreach_sent'
  | 'replied'
  | 'scheduling'
  | 'scheduled'
  | 'completed'
  | 'followed_up'
  | 'nurturing'
  | 'declined'
  | 'no_response'
  | 'archived';
export type ChatSource = 'recommendation' | 'manual' | 'detected' | 'tracker_import' | 'reach';
export type Actor = 'system' | 'user';
/** The call link on an invite Orbit books. */
export type MeetingLinkChoice = 'meet' | 'zoom' | 'none';
export type NoteSource =
  | 'granola_api'
  | 'granola_email'
  | 'fathom'
  | 'fireflies'
  /** a meeting recorded by Wispr Flow's Notetaker */
  | 'wispr_notetaker'
  | 'wispr_capture'
  | 'wispr_export'
  /** a Zoom call's transcript (and AI Companion summary), read with the student's Zoom sign-in */
  | 'zoom'
  /** a Google Meet call's transcript, read with the student's Google sign-in */
  | 'google_meet'
  | 'manual'
  | 'email_ingest'
  | 'upload'
  | 'tracker_import';
export type FactType =
  | 'role_detail'
  | 'background'
  | 'advice'
  | 'personal'
  | 'offer'
  | 'hook'
  | 'preference'
  | 'ask_made'
  | 'contact_info'
  | 'connection';
export type SuggestionKind =
  | 'new_outreach'
  | 'warm_up_engage'
  | 'report_back'
  | 'follow_up_bump'
  | 'schedule_propose'
  | 'schedule_confirm'
  | 'prep_brief'
  | 'thank_you'
  | 'action_item_reminder'
  | 'nurture_checkin'
  | 'reconnect'
  | 'congratulate'
  | 'ask_referral'
  | 'intro_request'
  | 'confirm_stage'
  | 'confirm_merge'
  | 'confirm_note_match'
  /** "Did Lena introduce you to Sam?": a group email the introduction cues could not call (see possibleIntroduction) */
  | 'confirm_intro'
  /** a reply asked something only the student knows (plan 29 §B2.3): the question, and a line to answer it */
  | 'needs_you'
  /**
   * Retired with autopilot (the trust ladder's offer, the breaker, tomorrow's batch, the plan's ask to a friend): never
   * raised any more, and never shown (RETIRED_CARD_KINDS). Kept in the union for rows an older build stored.
   */
  | 'trust_offer'
  | 'breaker'
  | 'batch_ready'
  | 'friend_ask_ready'
  /** "Is @jchen_22 on Instagram the Jason Chen you know from Stripe?" (plan 43 §3.4): payload `{ askId }` */
  | 'confirm_social_match'
  /**
   * "Dana picked Thu 2:00 pm. Book it and send the invite?": a reply named a time the student offered. Orbit never
   * books on its own. One button books the call and sends the invite; nothing happens before.
   */
  | 'book_call';
export type SuggestionStatus =
  | 'pending'
  | 'approved'
  | 'edited'
  | 'snoozed'
  | 'dismissed'
  | 'sent'
  | 'expired'
  | 'done';
/**
 * How a draft goes out. `instagram` and `x` send from Orbit with the student's tap (plan 43); `imessage` is handed to
 * Messages with the draft written, and is sent only when the student says so.
 */
export type Channel = 'gmail' | 'linkedin' | 'clipboard' | 'instagram' | 'x' | 'imessage';
/**
 * `queued`: approved for a provider send, waiting out the undo window until `sendAt`.
 * `handed_off`: opened in the student's mail app or LinkedIn; not `sent` until the student confirms they sent it.
 */
export type OutboundStatus =
  | 'draft'
  | 'approved'
  | 'queued'
  | 'sending'
  | 'handed_off'
  | 'sent'
  | 'failed'
  | 'cancelled';
export type MessageKind =
  | 'outreach'
  | 'bump'
  | 'schedule'
  | 'thank_you'
  | 'nurture'
  | 'congratulate'
  | 'referral_ask'
  | 'intro_request'
  | 'reply'
  | 'report_back'
  /** a first message to someone new (plan 16 §7.2) */
  | 'first_touch'
  /** a first message that names the mutual connection */
  | 'warm_first_touch'
  /** a third-person note the introducer can forward unchanged (≤ 90 words, double opt-in) */
  | 'forwardable_blurb'
  /**
   * a friend's intro ask passed on to the student's own contact (plan 29 §A4): the friend's blurb quoted unchanged,
   * the friend in cc; approved like any draft, never sent on its own, never on LinkedIn
   */
  | 'forward_intro'
  /** a genuine update to a dormant tie (score ≥ 30, no contact in 180 days); no ask unless the student wants one */
  | 'reengage';
export type Sector = 'finance' | 'consulting' | 'tech' | 'general';
export type Seniority = 'junior' | 'mid' | 'senior' | 'exec';
export type EmailCategory =
  | 'networking'
  | 'recruiting_process'
  | 'personal'
  | 'transactional'
  | 'newsletter'
  | 'automated'
  | 'other';
export type ReplySignal =
  | 'reply_positive'
  | 'reply_neutral'
  | 'reply_decline'
  | 'scheduling_proposal'
  | 'scheduling_confirmation'
  | 'reschedule'
  | 'thank_you'
  | 'referral_offer'
  | 'intro_offer'
  | 'question'
  | 'out_of_office'
  | 'other';
export type EmailDirection = 'inbound' | 'outbound';

export interface User {
  id: ID;
  email: string;
  fullName: string;
  firstName: string;
  lastName: string;
  avatarUrl?: string;
  school: string;
  schoolDomain?: string;
  graduationYear?: number;
  degree?: string;
  majors: string[];
  homeCity?: string;
  currentCity?: string;
  timezone: string;
  linkedinUrl?: string;
  onboardingStep: number; // 1..10, 11 = done
  onboardingCompletedAt?: string;
  createdAt: string;
}

/** Which emails Orbit sends: all it thinks worth it, only when a person is waiting, or none. */
export type EmailChoice = 'all' | 'people' | 'none';

export interface UserSettings {
  userId: ID;
  briefTimeLocal: string; // "07:00"
  briefChannels: ('email' | 'in_app')[];
  quietDays: number[];
  weeklyOutreachTarget: number;
  dailySendCapGmail: number;
  dailySendCapLinkedin: number;
  perPersonCooldownHours: number;
  maxBumps: number;
  tonePreset: 'warm' | 'direct' | 'formal';
  schedulingLink?: string;
  /**
   * The call link Orbit puts on an invite it books: a Google Meet link, a Zoom meeting (Zoom must be connected), or
   * none. Google Meet when unset; synced as users.settings.meeting_link.
   */
  meetingLink?: MeetingLinkChoice;
  warmUpEnabled: boolean;
  /**
   * No longer used: a warm-up always takes two calendar days (WARMUP_DAYS in warmup/rules.ts). Old settings still
   * carry a number here; it is read and ignored.
   */
  warmUpDays?: number;
  /**
   * "Run warm-ups for me": with an Orbit account and LinkedIn connected, one press of Warm up starts the run and
   * Orbit does the steps from the student's LinkedIn. On unless turned off (false); off, the steps are reminders
   * the student does by hand. Synced as users.settings.warmup_auto (stored only when off).
   */
  warmUpAuto?: boolean;
  anthropicApiKey?: string;
  googleClientId?: string;
  /** first-run hints the student closed; they never come back */
  dismissedHints?: string[];
  /** the morning debrief in the corner of the screen; on unless turned off */
  morningBrief?: boolean;
  /** the local day (YYYY-MM-DD) the debrief was last opened or closed, so it shows once a day */
  morningSeenOn?: string;
  /**
   * The note an introducer can forward (plan 23 §4.3): who the student is and the one thing that makes them worth 15
   * minutes, in the third person. Every intro ask reuses it, with a last line written for that ask.
   */
  introNote?: { text: string; editedAt: string };
  /** plan 38 §G: each group's funnel, with this browser's person ids (the server keeps its own ids) */
  replyFunnels?: import('./email/funnel').ReplyFunnel[];
  /** the local Sunday (YYYY-MM-DD) whose weekly review the student last opened or closed (plan 23 §4.8) */
  weekReviewSeenOn?: string;
  /** read the tone of replies for closeness (plan 27); on unless turned off */
  readReplyTone?: boolean;
  /** set aside people who only ever pitched the student (they go to People, Hidden); on unless turned off */
  hideMarketers?: boolean;
  /** set aside people whose LinkedIn profile is empty, and leave them out of searches; on unless turned off */
  hideEmptyProfiles?: boolean;
  /** email about bounty chats while the app is closed; on unless turned off */
  bountyEmails?: boolean;
  /** the one email about inviting friends; on unless turned off */
  friendsEmails?: boolean;
  /** which emails Orbit sends; all unless chosen */
  emails?: EmailChoice;
  /** Find people shows only those who posted on LinkedIn in the last year; off unless turned on */
  onlyActiveOnLinkedIn?: boolean;
  /**
   * What the student shares with friends by default (plan 29 §A1): everyone they know, only people at some companies,
   * or nothing yet; the server's copy is users.settings.friend_share_mode. A friend can have their own setting.
   */
  friendShareMode?: 'all' | 'companies' | 'none';
  friendShareDomains?: string[];
  /**
   * What Orbit learned from the student's edits (plan 29 §B2.4), kept or forgotten in Settings, Voice: this
   * browser's notes in local mode, and a copy of the server's users.settings.voice_notes for an account
   */
  voiceNotes?: import('./server/api').VoiceNote[];
}

/** What a goal is for (plan 16 §2.1); it changes the register, the ask and the routing rules. */
export type GoalKind =
  | 'recruiting'
  | 'fundraising'
  | 'sales'
  | 'hiring'
  | 'advice'
  | 'cofounder'
  | 'community'
  | 'collaboration';

export const GOAL_KINDS: readonly GoalKind[] = [
  'recruiting',
  'fundraising',
  'sales',
  'hiring',
  'advice',
  'cofounder',
  'community',
  'collaboration',
];

/** A goal the student is working toward (orbit.goals, plan 16 §11.3). A student has 0–5 active goals. */
export interface Goal {
  id: ID;
  userId: ID;
  kind: GoalKind;
  title: string;
  description?: string;
  targets: { organizations: string[]; roles: string[]; geographies: string[]; people: string[] };
  /** sourcing filters: sector, stage, seniority, skills, keywords */
  criteria: Record<string, unknown>;
  /** "8 coffee chats with PMs by Dec 1" */
  successMetric?: string;
  priority: 1 | 2 | 3;
  status: 'active' | 'paused' | 'done';
  /** an autonomy level an older build stored for this goal; read by nothing (Orbit never sends on its own) */
  autonomyLevel?: 0 | 1 | 2;
  /** YYYY-MM-DD */
  dueAt?: string;
  source: 'user' | 'onboarding' | 'inferred';
  /** the student's words an inferred goal came from */
  evidence?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

export interface RecruitingGoals {
  userId: ID;
  cycleLabel: string;
  targetRoles: string[];
  targetFunctions: string[];
  targetIndustries: string[];
  targetLocations: string[];
  ambition: 1 | 2 | 3;
  // ---- in the student's own words (plan 24): each optional, trimmed, never an empty string ----
  /** what they are going for, and why ("Product roles at fintech startups, because ...") */
  aim?: string;
  /** what would make this cycle a win, and by when */
  success?: string;
  /** their story in two lines, as they would say it in an intro (prep's 30-second intro opens with it) */
  story?: string;
  /** what they are good at or proud of */
  proudOf?: string;
  /** who they most want to meet, in their words (Discover and recommendations read it) */
  wantToMeet?: string;
  /** what is hard about networking for them today: the tone Orbit takes with them */
  networkingHard?: string;
  /** what Orbit must never do ("Never mention my GPA. No exclamation marks.") */
  neverDo?: string;
  /**
   * A job the student is going for right now, as they gave it in setup or Settings: the posting's link, the company
   * or role in their words, or both. Plan 24 asks for it; plan 23 reads it to build a plan for that job.
   */
  currentJob?: { url?: string; text?: string };
}

export interface TargetCompany {
  id: ID;
  userId: ID;
  organizationId?: ID;
  nameRaw: string;
  priority: 1 | 2 | 3;
  status: 'researching' | 'applied' | 'interviewing' | 'offer' | 'closed';
  /** when the student last changed `status` (drives the applied, interviewing and offer updates) */
  statusChangedAt?: string;
  deadline?: string;
  notes?: string;
  /** the role the student is going for there, as the posting names it ("Software Engineer Intern") (plan 23 §4.1) */
  role?: string;
  /** the team the posting names ("Payments") */
  team?: string;
  /** the job posting the student pasted */
  postingUrl?: string;
  /** when Orbit last read the posting */
  postingSeenAt?: string;
}

/** What Orbit read from a job posting (plan 23 §4.1): the fixed shape the posting route returns. */
export interface PostingInfo {
  company: string;
  role: string;
  team?: string;
  location?: string;
  level?: string;
  /** YYYY-MM-DD */
  deadline?: string;
  requisitionId?: string;
  /** names the page gives for who recruits and who manages, as written */
  namesOnPage?: { recruiters: string[]; managers: string[] };
  url?: string;
}

/** One person in a target plan, with why they are in it, the way in, and when. */
export interface TargetPlanStep {
  personId: ID;
  /** recruiter: recruits for the posting; team: on the team; manager: leads it; alum: went to the student's school */
  role: 'recruiter' | 'team' | 'manager' | 'alum';
  /** "recruits for this posting", "knows the team", "the hiring manager" */
  roleText: string;
  route: {
    kind: 'direct' | 'warm' | 'cold';
    /** who is asked for the intro on a warm route */
    viaId?: ID;
    /** 0..1, as the badge shows it out of 100 */
    score: number;
    band?: 'strong' | 'possible' | 'long_shot';
    /** the route in the Map's words */
    line: string;
    hops?: ReachHop[];
  };
  /** today; on a day (a warm ask two days on); after someone else replies, or by `at` when nobody has */
  when: { kind: 'today' | 'on' | 'after_reply'; at: string; afterPersonId?: ID };
  /** what gets drafted: a first message, an intro ask with the note to forward, or a warm-up first */
  draft: 'outreach' | 'intro_request' | 'warm_up';
  /** proposed: nothing drafted yet; drafted: a card waits in Drafts; held: waits for a reply; done: sent or started */
  status: 'proposed' | 'drafted' | 'held' | 'done';
  suggestionId?: ID;
  /** a person found on LinkedIn for the plan, not yet in Orbit: added only when the student picks them */
  found?: {
    id: string;
    name: string;
    headline?: string;
    pictureUrl?: string;
    slug?: string;
    /** the search result as LinkedIn gave it, so the find can be added after a reload */
    raw?: unknown;
  };
}

/** The plan for one posting at one target company (plan 23 §4.1), kept in this browser. */
export interface TargetPlan {
  id: ID;
  userId: ID;
  targetCompanyId: ID;
  builtAt: string;
  posting: PostingInfo;
  steps: TargetPlanStep[];
  /** people already in the student's pipeline there, never redrafted: "already in your pipeline · replied Thu" */
  inPipeline: { personId: ID; line: string }[];
  /** how many more people the student can reach there (the company page lists them) */
  more: number;
  /** the network does not touch the company: the three are LinkedIn finds, cold, warm up first */
  cold?: boolean;
  /** when the card last looked on LinkedIn for people there (Find people at X), so it says what it found */
  linkedInSearchedAt?: string;
  suggestionIds: ID[];
}

export interface ResumeFacet {
  id: ID;
  resumeId: ID;
  kind: 'experience' | 'education' | 'project' | 'skill_group' | 'interest' | 'summary';
  title?: string;
  organizationName?: string;
  startDate?: string;
  endDate?: string;
  text: string;
  keywords: string[];
  confirmed: boolean;
  /** The student unchecked it when reviewing the parse: it is never used for matching or in messages. */
  excluded?: boolean;
}

export interface Resume {
  id: ID;
  userId: ID;
  filename: string;
  text: string;
  parsedAt?: string;
  parseSource?: 'heuristic' | 'llm';
  isCurrent: boolean;
  createdAt: string;
}

export interface Organization {
  id: ID;
  name: string;
  nameNormalized: string;
  domains: string[];
  linkedinSlug?: string;
  /** LinkedIn's own id for the company (from a profile's current position), for looking its page up again */
  linkedinCompanyId?: string;
  /**
   * the LinkedIn company was settled exactly: a position on a profile of the student's people named it, or the
   * student picked it. Otherwise it came from LinkedIn's search for the name, which a position later overrides.
   */
  linkedinCompanyExact?: boolean;
  industry?: string;
  sizeBucket?: string;
  /** the company's logo, from its LinkedIn page; LinkedIn's image links expire, so it is fetched again when it does */
  logoUrl?: string;
}

export type PersonField =
  | 'displayName'
  | 'currentTitle'
  | 'currentOrganizationId'
  | 'headline'
  | 'location'
  | 'school';

/** What a read of someone's LinkedIn posts said about how active they are, and when (warmup/activity.ts). */
export interface LinkedinActivityMark {
  verdict: 'active' | 'quiet';
  /** when their posts were read */
  at: string;
  /** posts of their own in the window that was counted */
  posts?: number;
  /** their newest post of their own, when LinkedIn gave a date */
  newestAt?: string;
  /** the same read showed no post of their own in the last year (linkedin/substance.ts) */
  yearQuiet?: true;
}

/** Something missing from a LinkedIn profile that a source which would have shown it did not (linkedin/substance.ts). */
export type ProfileSign =
  | 'no_photo'
  /** no photo for someone the student is not connected to: it may only be hidden from strangers */
  | 'no_photo_seen'
  | 'no_headline'
  | 'no_role'
  | 'no_about'
  | 'no_jobs'
  /** a read came back with neither an About nor jobs, and LinkedIn did not say whether it left anything out */
  | 'nothing_read'
  | 'few_connections'
  | 'some_connections'
  | 'silent';

/** A profile with little or nothing on it, as the last look found it; absent for one that is fine or unseen. */
export interface LinkedinProfileMark {
  verdict: 'empty' | 'thin';
  signs: ProfileSign[];
  at: string;
}

/** Whether someone cold-pitched the student, and who said so (text/coldPitch.ts). */
export interface ColdPitchMark {
  verdict: 'pitch' | 'not';
  by: 'orbit' | 'student';
  /** what in their messages says so, in plain words */
  reasons?: string[];
  at: string;
}

export interface Person {
  id: ID;
  userId: ID;
  displayName: string;
  firstName: string;
  lastName: string;
  nameNormalized: string;
  primaryEmail?: string;
  /** the primary address as the student's source wrote it ("marcus.bell@gmail.com"); `primaryEmail` is the matching key */
  primaryEmailAsWritten?: string;
  /**
   * how the primary address was found, when Orbit found it for someone sourced (plan 35 C3): `verified` or read on a
   * `page`, built from the company's `pattern`, a `guess`, or `invalid` once a verifier refused it. Absent for an
   * address from the student's own mail or contacts. A pattern or guess is shown as unconfirmed before a send
   */
  emailConfidence?: 'verified' | 'page' | 'pattern' | 'guess' | 'invalid';
  emails: string[];
  /** phone numbers, as +15551234567 (from the student's Contacts when they import their texts) */
  phones?: string[];
  /**
   * Instagram and X handles the student's own Contacts card for them lists (plan 43 §3.4): hard proof that an account
   * is theirs, kept for the matcher. Read in the browser from the exported contacts file
   */
  contactHandles?: { instagram?: string[]; x?: string[] };
  linkedinUrl?: string;
  linkedinSlug?: string;
  /** LinkedIn's member id, kept from a live (Unipile) sync so mutual-connection lookups can name this person */
  linkedinMemberId?: string;
  headline?: string;
  currentTitle?: string;
  currentOrganizationId?: ID;
  currentOrganizationRaw?: string;
  location?: string;
  /** their IANA time zone, from where they are (plan 23 §4.9: what Orbit sends on its own goes in their morning) */
  timezone?: string;
  photoUrl?: string;
  school?: string;
  isAlumni?: boolean;
  relationshipType: RelationshipType;
  /** tie score / 100 (0 when there is no tie at all) */
  strength: number;
  strengthBreakdown?: StrengthBreakdown;
  /** tie score 0–100 (plan 16 §3) */
  tieScore?: number;
  tieBand?: TieScoreSummary['band'];
  /** why the score is what it is, in plain sentences */
  tieExplanation?: string[];
  firstSeenAt?: string;
  lastInteractionAt?: string;
  interactionCount: number;
  sources: PersonSource[];
  linkedinConnectedOn?: string;
  /** LinkedIn followers, from their profile (plan 21: how much their posts' engagement means) */
  linkedinFollowers?: number;
  /** LinkedIn recommendations they gave or received, by the other person's member id; no text but a short caption */
  linkedinRecommendations?: {
    direction: 'given' | 'received';
    actorMemberId: string;
    actorName?: string;
    year?: number;
    caption?: string;
  }[];
  isHuman: boolean;
  /** displayName is only a stand-in derived from the email address; the first real name replaces it */
  namePlaceholder?: boolean;
  /** which source last wrote each profile field, for source precedence (manual > enrichment > CSV > ... ) */
  fieldSources?: Partial<Record<PersonField, PersonSource>>;
  hiddenAt?: string;
  /**
   * why Orbit hid them ('marketer': they only ever pitched the student; 'not_person': an organisation, an event, a
   * team or a system, entity/notPerson.ts; 'empty_profile': nothing on their LinkedIn, linkedin/substance.ts), or that
   * the student brought them back
   */
  hiddenReason?: 'marketer' | 'not_person' | 'empty_profile' | 'kept';
  /** what is missing from their LinkedIn profile, when that is most of it (linkedin/substance.ts) */
  linkedinProfile?: LinkedinProfileMark;
  /**
   * Cold pitch (text/coldPitch.ts): someone who wrote to sell the student something. `pitch` keeps them out of every
   * suggestion (follow-ups, drafts, the brief, Discover, warm paths, Send to many); they stay findable by name. Orbit
   * sets it from their messages; the student's own word (`by: 'student'`) is final either way.
   */
  coldPitch?: ColdPitchMark;
  /**
   * Whether the student has talked to them, from their mail, meetings and LinkedIn (scoring/contact.ts, plan 48).
   * Read it with `contactViewOf`, which adds their pipeline cards and the student's own mark. Absent until worked out.
   */
  contact?: ContactFact;
  /** the student's own word on it, for a call or a meeting Orbit cannot see */
  contactMark?: ContactMark;
  /**
   * How active they are on LinkedIn, from the last time Orbit read their posts (warmup/activity.ts): a warm-up is
   * only worth it for someone who posts often and lately. Read it with `linkedinActivityOf`, which forgets a verdict
   * after about two weeks.
   */
  linkedinActivity?: LinkedinActivityMark;
  /**
   * In the warm-connector pool (graph/connectors.ts): why they may be asked for an introduction, the strongest reason
   * that holds. Stored when the tie is scored (the browser in local mode, people.connector_reason on the server);
   * absent for someone who is only a connection
   */
  connectorReason?: import('./graph/connectors').ConnectorReason;
  /** 0..1, every reason that holds counted */
  connectorStrength?: number;
  /** the newest date of that evidence */
  connectorAt?: string;
  /** they asked not to be contacted (an `unsubscribe` reply, plan 16 §8.1): nothing is drafted or sent to them */
  doNotContact?: boolean;
  /** hidden from friends (plan 29 §A1): never in the projection a friend may read, whatever the student shares */
  private?: boolean;
  summary?: string;
  summaryUpdatedAt?: string;
  talkingPoints?: string[];
  tags: string[];
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Affiliation {
  id: ID;
  userId: ID;
  personId: ID;
  kind: AffiliationKind;
  organizationId?: ID;
  nameRaw: string;
  title?: string;
  degree?: string;
  field?: string;
  startDate?: string;
  endDate?: string;
  isCurrent: boolean;
  source: PersonSource;
}

export interface Edge {
  id: ID;
  userId: ID;
  personAId: ID;
  personBId: ID;
  type: EdgeType;
  /** w·c for ties inferred with a confidence (graph/ties.ts); w alone for v1 edges */
  weight: number;
  /** c of the kind (§4.1); absent on v1 edges */
  confidence?: number;
  /** kinds behind the edge (one per kind today) */
  kinds?: EdgeType[];
  evidence: Record<string, unknown> & { text?: string };
}

export interface Touchpoint {
  id: ID;
  userId: ID;
  personId: ID;
  kind: TouchpointKind;
  occurredAt: string;
  refTable: string;
  refId: ID;
  summary?: string;
  weight: number;
  /** on a comment on the student's post: how warm it reads (plan 27) */
  rapport?: RapportReading;
  /**
   * A chat day (texts, Instagram, X; plan 43 §3.8): false when nothing was written that day, only reactions or shared
   * posts, which counts as light engagement rather than a conversation. Unset means words were written.
   */
  words?: boolean;
  /** A chat day: everyone in the chat, the student included (2 for one to one), which weighs a group down */
  group?: number;
  /** The social account the touch came from (plan 43 §3.4), so a wrong match can be undone */
  accountId?: string;
}

export interface StrengthBreakdown {
  raw: number;
  recency: number;
  counts: Partial<Record<TouchpointKind, number>>;
  /** latest touch of any kind, CC and LinkedIn connection included */
  lastInteractionAt?: string;
  /** latest email, meeting, logged chat or LinkedIn message: what the student would call talking */
  lastConversationAt?: string;
  /** the 0–100 tie score behind `strength` (plan 16 §3; strength = score / 100) */
  tieScore?: TieScoreSummary;
}

/** What is kept of a tie score on the person (orbit.tie_scores in account mode). */
export interface TieScoreSummary {
  score: number;
  band: 'faint' | 'light' | 'warm' | 'strong' | 'close';
  explanation: string[];
  /** w_i · (f_i − baseline_i) per feature */
  contributions: Record<string, number>;
  features: Record<string, number>;
  modelVersion: string;
  /** the top mutual contacts behind the structural feature, kept so a single-person rescore can reuse them */
  mutuals?: { name: string; score: number }[];
}

/** Where a stored conversation happened: Gmail (the default, when unset) or a LinkedIn 1:1 chat (plan 22). */
export type ConversationChannel = 'gmail' | 'linkedin' | 'instagram' | 'x';

export interface EmailThread {
  id: ID;
  userId: ID;
  /** Gmail's thread id, or `linkedin:<chat id>` for a LinkedIn chat */
  externalThreadId: string;
  /** unset is Gmail */
  channel?: ConversationChannel;
  /** a LinkedIn chat that is not a plain one, as LinkedIn names it: `inmail`, `sponsored`, `linkedin_offer` */
  contentType?: string;
  subject?: string;
  snippet?: string;
  firstMessageAt?: string;
  lastMessageAt?: string;
  messageCount: number;
  participantEmails: string[];
  participantPersonIds: ID[];
  category?: EmailCategory;
  categoryConfidence?: number;
  isNetworking: boolean;
  chatId?: ID;
  classifiedAt?: string;
  classifiedBy?: 'heuristic' | 'llm';
  /** set when a message in the thread introduced the student to someone (see detectIntroduction) */
  introduction?: { introducerId: ID; introducedIds: ID[]; messageId: ID; at: string };
  /**
   * A message in the thread that may have introduced the student to someone, which the cues could not call: Orbit
   * asks ("Did Lena introduce you to Sam?"). `confirmed` recorded it as `introduction`; `dismissed` is the student's
   * no, remembered for the thread; `retired` means the question stopped being true (an introduction was recorded
   * from a later message, or the student already writes to the person).
   */
  possibleIntroduction?: {
    introducerId: ID;
    personIds: ID[];
    messageId: ID;
    at: string;
    status: 'open' | 'confirmed' | 'dismissed' | 'retired';
    decidedAt?: string;
  };
}

export interface EmailMessage {
  id: ID;
  userId: ID;
  threadId: ID;
  /** Gmail's message id, or `linkedin:<message id>` */
  externalMessageId: string;
  /** unset is Gmail */
  channel?: ConversationChannel;
  direction: EmailDirection;
  fromEmail: string;
  fromName?: string;
  toEmails: string[];
  ccEmails: string[];
  fromPersonId?: ID;
  sentAt: string;
  subject?: string;
  bodyText: string; // quotes stripped
  headers: Record<string, string>;
  isAutomated: boolean;
  signal?: ReplySignal;
  signalConfidence?: number;
  /** the reply class (plan 16 §8.1) and its confidence, set by the server's classifier */
  replyClass?: string;
  replyConfidence?: number;
  extraction?: MessageExtraction;
  processedAt?: string;
}

export interface ProposedTime {
  startIso: string;
  endIso?: string;
  raw: string;
  /** IANA zone the sender stated ("2pm ET"); absent when the time was read in the student's own zone */
  timeZone?: string;
}

export interface MessageExtraction {
  proposedTimes: ProposedTime[];
  asksOfUser: string[];
  offers: string[];
  factsAboutSender: { type: FactType; text: string }[];
  sentiment: 'warm' | 'neutral' | 'cool';
  /** out-of-office return date (YYYY-MM-DD) when the auto-reply states one */
  returnDate?: string;
  /** a soft "not now" that says when to try again ("ping me in January"): first day to follow up (YYYY-MM-DD) */
  followUpAfter?: string;
  /** they declined a call but offered to answer questions over email: reply by email, never propose times */
  prefersEmail?: boolean;
  /** an intro or redirect that hands the student to someone else (named, cc'd): the next step is with them */
  handoff?: boolean;
  /** on a decline: "hard" is a no; "soft" is a not now, a wrong person, or a bare "best of luck" to a pending ask */
  decline?: 'hard' | 'soft';
  /** how warm the reply reads toward the student (plan 27): lexical at ingest, replaced by the classifier's reading */
  rapport?: RapportReading;
}

export interface CalendarEvent {
  id: ID;
  userId: ID;
  externalEventId: string;
  title?: string;
  description?: string;
  startAt: string;
  endAt: string;
  status: 'confirmed' | 'tentative' | 'cancelled';
  attendees: { email: string; displayName?: string; responseStatus?: string; self?: boolean }[];
  attendeePersonIds: ID[];
  conferenceUrl?: string;
  /** when Orbit put it on the student's Google Calendar and Google emailed the invite to the other person */
  inviteSentAt?: string;
  isCoffeeChat?: boolean;
  coffeeChatConfidence?: number;
  chatId?: ID;
}

export interface CoffeeChat {
  id: ID;
  userId: ID;
  personId: ID;
  organizationId?: ID;
  stage: ChatStage;
  stageEnteredAt: string;
  source: ChatSource;
  goalTags: string[];
  /** the goal this chat serves (plan 16 §2.1: every chat carries one in account mode) */
  goalId?: ID;
  outreachChannel?: Channel;
  firstOutreachAt?: string;
  lastOutboundAt?: string;
  lastInboundAt?: string;
  bumpCount: number;
  /** the person's out-of-office return date (YYYY-MM-DD); bumps wait until the day after */
  outOfOfficeUntil?: string;
  /** an out-of-office reply pushed the next bump back: not before this time (return date plus two business days) */
  bumpNotBefore?: string;
  scheduledEventId?: ID;
  completedAt?: string;
  followedUpAt?: string;
  threadId?: ID;
  warmUp?: WarmUpPlan;
  /** who introduced or pointed the student to this person (for the opener and the report-back) */
  referrerPersonId?: ID;
  referrerName?: string;
  /** questions the student picked on the Prep tab for the next conversation */
  prepQuestions?: string[];
  /** when the referrer introduced the student to this person by email (the chat was opened from that intro) */
  introducedAt?: string;
  /**
   * when a LinkedIn connection request went to them from Orbit (Connect in a people search, a request sent without a
   * note while the note waits for after they accept, or a note sent as a request); until they accept (the person then
   * has `linkedinConnectedOn`) the request is waiting and no second one is offered
   */
  connectionRequestedAt?: string;
  priority: 1 | 2 | 3;
  archivedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StageEvent {
  id: ID;
  userId: ID;
  chatId: ID;
  fromStage?: ChatStage;
  toStage: ChatStage;
  status: 'applied' | 'proposed' | 'confirmed' | 'rejected';
  actor: Actor;
  reason: string;
  evidenceRefTable?: string;
  evidenceRefId?: ID;
  confidence?: number;
  createdAt: string;
  decidedAt?: string;
}

export interface WarmUpAction {
  id: ID;
  /**
   * `connect` and `message` are the last step of a plan, the thing the warm-up leads to: the connection request, or
   * the message to someone the student can already write to (warmup/rules.ts).
   */
  kind: 'view_profile' | 'react_post' | 'comment_post' | 'follow' | 'connect' | 'message';
  label: string;
  url: string;
  dueAt: string;
  doneAt?: string;
  skippedAt?: string;
  note?: string; // what the student engaged with (post topic / their comment), used as the warm-up hook in outreach
  /** a step Orbit ran or could not run: what happened, in a few plain words ("The post is gone") */
  autoNote?: string;
}

export interface WarmUpPlan {
  startedAt: string;
  readyAt: string; // when the last step (the connection request) is due
  actions: WarmUpAction[];
  /**
   * Orbit runs this warm-up from the student's LinkedIn (warmup/auto.ts): the server run it mirrors and where that
   * run stands. `stopped` hands the steps left back to the student. Unset: the student does every step by hand.
   */
  auto?: WarmUpAutoState;
}

export interface WarmUpAutoState {
  runId: ID;
  status: 'running' | 'done' | 'stopped';
  /** why a run stopped before its last step (WarmUpStopReason in warmup/auto.ts) */
  stopReason?: string;
  finishedAt?: string;
  /** the comment the student approved, exactly as it is posted; null when not approved (yet) or left out */
  comment?: string | null;
  /** the comment Orbit drafted, waiting for the student's OK; never posted without it */
  commentDraft?: string | null;
  /** when the student decided on the comment (approved it, or left it out); unset: it waits for their OK */
  commentApprovedAt?: string;
  /** the post the like and the comment go on */
  postUrl?: string;
  postExcerpt?: string;
  /**
   * The words of the connection request Orbit sends on day 2 (at most 200 characters; empty: no note), and the
   * follow-up that goes 5 to 15 minutes after they accept. Written when the warm-up starts; the student's press of
   * Warm up approves them, and they can change them until the request goes.
   */
  note?: string | null;
  followUp?: string | null;
  /** what their posts said when the run started (warmup/activity.ts); unset on a run from before Orbit asked */
  activity?: 'active' | 'quiet' | 'unknown';
}

export interface MeetingNote {
  id: ID;
  userId: ID;
  source: NoteSource;
  externalId?: string;
  title?: string;
  occurredAt: string;
  rawText: string;
  rawSummary?: string;
  attendees: { name?: string; email?: string }[];
  personIds: ID[];
  chatId?: ID;
  calendarEventId?: ID;
  matchStatus: 'auto' | 'confirmed' | 'unmatched' | 'rejected';
  matchConfidence?: number;
  /**
   * What the note records about its people: `meeting`, a conversation with them (they met or talked: a meeting
   * touch, their chat completed, a thank-you next); `group_meeting`, a large recorded meeting (a light touch for
   * people the student already has a chat with, nothing more); `mention`, a note that only names them (what it says
   * about them is filed, no meeting). Absent on notes saved before it existed, which were all filed as meetings.
   */
  noteKind?: 'meeting' | 'group_meeting' | 'mention';
  extraction?: NoteExtraction;
  summary?: string;
  processedAt?: string;
  createdAt: string;
}

export interface NoteExtraction {
  summary: string;
  /**
   * `about` is the person the fact is about (a person id from the heuristic path, a name from the LLM);
   * `text` is a clause addressed to them ("you lead a small team on payments"); `evidence` is the sentence
   * it came from.
   */
  facts: { about: string; type: FactType; text: string; confidence: number; evidence?: string }[];
  actionItems: { owner: 'user' | 'counterpart'; text: string; dueHint?: string; about?: string }[];
  offers: string[];
  hooks: string[];
  warmth: 'warm' | 'neutral' | 'cool';
  suggestedNextStep: string;
}

export interface PersonFact {
  id: ID;
  userId: ID;
  personId: ID;
  type: FactType;
  text: string;
  sourceTable: string;
  sourceId: ID;
  occurredAt?: string;
  confidence: number;
  /** the raw sentence the fact was extracted from (the fact text itself is a cleaned clause) */
  evidence?: string;
  deletedAt?: string;
  createdAt: string;
}

export interface ActionItem {
  id: ID;
  userId: ID;
  personId?: ID;
  chatId?: ID;
  text: string;
  dueAt?: string;
  status: 'open' | 'done' | 'dismissed';
  sourceTable?: string;
  sourceId?: ID;
  createdAt: string;
}

export interface OutboundMessage {
  id: ID;
  userId: ID;
  personId: ID;
  chatId?: ID;
  suggestionId?: ID;
  /** the goal this draft serves (plan 16 §2.1) */
  goalId?: ID;
  channel: Channel;
  kind: MessageKind;
  externalThreadId?: string;
  inReplyToMessageId?: string;
  toEmail?: string;
  /** blind copies: the introducer, moved to bcc on a reply-all to their introduction */
  bccEmails?: string[];
  toLinkedinUrl?: string;
  subject?: string;
  bodyDraft: string;
  bodyFinal?: string;
  bodyFinalHash?: string;
  status: OutboundStatus;
  /**
   * How a hand-off left Orbit (status `handed_off`): opened in the mail app, opened on LinkedIn, or copied for the
   * student to paste into Gmail in the browser, or opened in Messages with the draft written (`sms`, plan 43). Either
   * way it waits for the student's "I sent it".
   */
  /** `instagram_dm` / `x_dm`: the platform's own chat opened with the draft copied (plan 43 §4, §5) */
  handoffVia?: 'mailto' | 'linkedin_compose' | 'linkedin_connect' | 'copy' | 'sms' | 'instagram_dm' | 'x_dm';
  approvedAt?: string;
  queuedAt?: string;
  /** end of the undo window for a queued provider send; for a planned send, the time the student set for it */
  sendAt?: string;
  /**
   * a planned send: the student approved it to go at `sendAt` (a time they set, or a batch they spread out), and Orbit
   * sends it then, after checking it again. The name is older than the feature it now marks.
   */
  autopilot?: boolean;
  /**
   * The student picked `sendAt` themselves (Schedule send). With pacing off (PACING_ENABLED in core) only such a
   * planned send goes at its time; one Orbit timed waits for the student's Send now.
   */
  pickedTime?: boolean;
  /**
   * A LinkedIn message kept for after a connection request (linkedin/afterAccept.ts), approved by the press that sent
   * the request to go on its own once the person accepts: the hash of the words approved, and when.
   */
  afterAccept?: { hash: string; approvedAt: string };
  /** when Orbit saw the person accept the request this message follows (it goes at least 5 minutes after) */
  acceptedAt?: string;
  sentAt?: string;
  providerMessageId?: string;
  error?: string;
  generatedBy: 'template' | 'llm';
  claims?: DraftClaim[];
  needsInput?: DraftNeed[];
  opening?: string;
  /** the thread says to wait: send no earlier than this (the student's own note to them went out days ago) */
  holdUntil?: string;
  /** when the draft's words were last written: a draft that says "yesterday" is rewritten the next day */
  draftedAt?: string;
  /**
   * The words are Orbit's template, standing in until the draft is opened: an account's draft is then written on the
   * server from the whole conversation (plan 53). Gone once written, and never set on words the student or their
   * group chose.
   */
  placeholder?: boolean;
  /** the state between the two of them the words were written from (relationship/brief.ts) */
  briefVersion?: string;
  /** why the words say what they say, in one line each, for under the draft */
  plan?: DraftPlanLine;
  /** why the student threw it away, when they said */
  discardReason?: DiscardReason;
  /**
   * Orbit approved it itself, under the trust ladder or autopilot an older build ran. Both are gone: such a message
   * is never sent, and the outbox puts it back as a draft for the student.
   */
  autoSent?: boolean;
  /**
   * An intro ask's note for the introducer to forward (plan 23 §4.3), kept beside the ask: by email it goes in the
   * same message under a rule; on LinkedIn it becomes its own message the student sends with a tap.
   */
  forwardNote?: string;
  /** files sent with it (a resume), kept in this browser's files table; email only */
  attachments?: DraftAttachment[];
  /** when the student starred it in Drafts (starred ones are listed first); absent when it has no star */
  starredAt?: string;
  createdAt: string;
}

/** What the planner decided about a draft (relationship/plan.ts), as the student sees it. */
export interface DraftPlanLine {
  /** "Answers Maya's question from Tuesday first" */
  reason?: string;
  /** one quiet line about how it reads ("Longer than you usually write to Maya") */
  note?: string;
  /** Orbit started this one and it should wait: another draft is open, they asked for later, they said no */
  held?: 'hold' | 'skip' | 'ask_student';
  /** where the two stood when it was written, kept with the student's edit of it */
  stage?: string;
  move?: string;
  basis?: string;
}

/** A file on a draft: the bytes live in the browser's files table (and, for an account, in orbit.user_files). */
export interface DraftAttachment {
  id: ID;
  name: string;
  mimeType: string;
  size: number;
}

/** A file the student keeps in Orbit to attach (their resume, or anything they attached once). */
export interface StoredFile {
  id: ID;
  userId: ID;
  kind: 'resume' | 'file';
  name: string;
  mimeType: string;
  size: number;
  /** the file's bytes (kept as bytes rather than a Blob, which some browsers' storage hands back unreadable) */
  bytes: Uint8Array;
  createdAt: string;
}

/** A composed message (plan 16 §7.3): what the composer, LLM or template, hands to the validator and the send path. */
export interface ComposedMessage {
  id: ID;
  goalId: ID | null;
  personId: ID;
  kind: MessageKind;
  channel: 'gmail' | 'linkedin';
  /** gmail only */
  subject: string | null;
  body: string;
  ask: { kind: 'call' | 'question' | 'interest' | 'intro' | 'none'; text: string };
  /** at least one for first touches, each with the dossier or history item it came from */
  hooks: { text: string; sourceId: string }[];
  via?: { introducerId: ID; pathScore: number };
  sendWindow: { notBefore: string; tz: string };
  validator: { ok: boolean; issues: string[]; words: number; grade: number };
  /** e.g. 'compose-v2.0', or 'template-v2' for the fallback */
  promptVersion: string;
  /** A/B arm */
  variant: string | null;
}

/** What a draft is missing that only the student can supply (the needs-input prompt in the editor). */
export type DraftNeed =
  | 'connection'
  | 'update'
  | 'post'
  | 'news'
  | 'target'
  | 'answer'
  | 'role'
  | 'takeaway'
  | 'posting'
  /** the name of a mutual tie the connection line mentions without one ("my roommate") */
  | 'mutual'
  /** a reminder, not a line to write: the message says the resume is attached, so the student attaches it */
  | 'resume';

export interface DraftClaim {
  text: string;
  factId?: string;
  kind: 'about_person' | 'about_user' | 'shared' | 'logistics';
}

export interface Suggestion {
  id: ID;
  userId: ID;
  kind: SuggestionKind;
  personId?: ID;
  chatId?: ID;
  outboundMessageId?: ID;
  briefId?: ID;
  priorityScore: number;
  reasonText: string;
  signals: Record<string, unknown>;
  payload: Record<string, unknown>;
  status: SuggestionStatus;
  dedupeKey: string;
  snoozedUntil?: string;
  carriedOver: number;
  expiresAt: string;
  decidedAt?: string;
  /** why the system retired it (status `expired`): the trigger went away, the chat moved on, the time passed */
  expiredReason?: string;
  /** still true but did not make today's brief; kept (without a draft) for the next brief and listed under "more" */
  deferred?: boolean;
  createdAt: string;
}

export interface Brief {
  id: ID;
  userId: ID;
  kind: 'welcome' | 'daily' | 'recap';
  briefDate: string; // YYYY-MM-DD
  generatedAt: string;
  openedAt?: string;
  suggestionIds: ID[];
  summaryText: string;
  stats: Record<string, number>;
}

/** A research dossier on a person (orbit.dossiers, plan 16 §5). `content` is the synthesis, `sources` its citations. */
export interface Dossier {
  id: ID;
  userId: ID;
  personId: ID;
  goalId?: ID;
  status: 'pending' | 'ready' | 'partial' | 'needs_disambiguation' | 'failed';
  content?: Record<string, unknown>;
  sources: { id: string; url?: string; title?: string; [k: string]: unknown }[];
  candidates?: unknown[];
  costUsd: number;
  model?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  /** deep research (docs/plan/20): how a brief made in the browser came to be, kept with it */
  research?: DossierResearch;
}

/** How a deep-research brief was made: quick or deeper, what LinkedIn said then, and what the run skipped. */
export interface DossierResearch {
  kind: 'quick' | 'deeper';
  /** their LinkedIn as the brief saw it: a new job or headline since then makes Refresh worth it */
  snapshot?: { headline?: string; title?: string; org?: string };
  notes?: string[];
  /** the support check ran: only then do its claims become facts and draft lines */
  checked?: boolean;
  /** web pages surely about them, beyond LinkedIn */
  strongPages?: number;
  provider?: string;
  /** the person picked from "which one?" */
  chosen?: { org?: string; url?: string };
  deeperAt?: string;
  /** a sample brief in the demo */
  sample?: boolean;
}

export interface Recommendation {
  id: ID;
  userId: ID;
  personId: ID;
  score: number;
  fitScore: number;
  reachScore: number;
  responsePrior: number;
  reasons: { code: string; text: string }[];
  bestPath?: ReachPath;
  status: 'new' | 'saved' | 'dismissed' | 'converted' | 'expired';
  dismissedReason?: string;
  batchDate: string;
  /** a Refresh moved this one out for a new set; it is not suggested again for two weeks */
  rotatedAt?: string;
}

export interface ReachHop {
  fromId: ID; // 'user' for the student
  toId: ID;
  weight: number;
  type: EdgeType | 'strength' | 'alumni' | 'former';
  text: string;
  /** hops after the first: how well the two know each other (plan 21 §3.7) */
  band?: 'close' | 'know' | 'connected' | 'unclear';
  /** the pair's evidence has gone quiet */
  fading?: boolean;
}

export interface ReachPath {
  hops: ReachHop[];
  score: number;
  band: 'strong' | 'possible' | 'long_shot';
}

export interface StyleCard {
  greetingPatterns: string[];
  signoffs: string[];
  formality: number;
  avgSentenceWords: number;
  avgMessageWords: number;
  contractions: boolean;
  exclamationsPerMessage: number;
  emoji: boolean;
  characteristicPhrases: string[];
  avoid: string[];
  notes: string;
  builtFromCount: number;
  version: number;
  /** how many of the samples it was learned from came from each place */
  sources?: Partial<Record<StyleSource, number>>;
  /** the student set some of it by hand: their choices win over anything learned later */
  custom?: boolean;
}

/** Where a writing sample came from: sent email, LinkedIn messages, messages sent from Orbit, or pasted in. */
export type StyleSource = 'email' | 'linkedin' | 'orbit' | 'pasted';

export interface FeedbackEvent {
  id: ID;
  userId: ID;
  kind:
    | 'approve'
    | 'edit'
    | 'dismiss'
    | 'snooze'
    | 'expire'
    | 'stage_confirm'
    | 'stage_correct'
    | 'merge_accept'
    | 'merge_reject'
    | 'fact_delete'
    | 'recommendation_dismiss'
    | 'warmup_done'
    | 'warmup_skip'
    | 'intro_confirm'
    | 'intro_reject';
  suggestionId?: ID;
  outboundMessageId?: ID;
  refTable?: string;
  refId?: ID;
  reason?: string;
  editDistance?: number;
  /** an edited send: what Orbit wrote and what the student sent instead (the typed row is a DraftEdit) */
  editBefore?: string;
  editAfter?: string;
  createdAt: string;
}

/**
 * One edit the student made to a draft before it went (plan 29 §B2.4): what Orbit wrote, what they sent, and how
 * many words changed. Every edited send writes one, in both modes; an account pushes them to orbit.draft_edits,
 * where the nightly distillation reads them into notes.
 */
/** Why the student threw a draft away, when they said. */
export type DiscardReason = 'too_long' | 'too_formal' | 'too_casual' | 'wrong_context' | 'not_now';

export interface DraftEdit {
  id: ID;
  userId: ID;
  draftId?: ID;
  kind: MessageKind;
  replyClass?: string;
  before: string;
  after: string;
  /** words taken out or put in */
  distance: number;
  createdAt: string;
  /** who it was to and where the two stood, so a lesson stays where it belongs */
  personId?: ID;
  channel?: string;
  stage?: string;
  move?: string;
  basis?: string;
}

export interface Notification {
  id: ID;
  userId: ID;
  kind:
    | 'brief'
    | 'reply_received'
    | 'chat_tomorrow'
    | 'action_item_due'
    | 'integration_problem'
    | 'weekly_recap'
    | 'system';
  title: string;
  body?: string;
  link?: string;
  readAt?: string;
  createdAt: string;
}

/**
 * The student's own line for one bounty chat (plan 52, orbit.bounty_chats): what the lists, the unread dots and the
 * badge read. Pulled only; the server writes both sides' lines on every move, and `updatedAt` moves with each.
 */
export interface BountyChat {
  id: ID;
  userId: ID;
  claimId: ID;
  bountyId: ID;
  groupSlug: import('./text/schoolGroups').SchoolGroupSlug;
  /** the student's side of it */
  role: 'asker' | 'helper';
  otherUserId?: ID;
  otherName: string;
  otherAvatarUrl?: string;
  ask: string;
  company?: string;
  /** the newest words, at most 140 characters */
  lastText?: string;
  lastAt?: string;
  /** the student wrote them */
  lastMine: boolean;
  unread: number;
  /** the claim's status */
  state: import('./server/api').BountyClaimStatus;
  bountyState: import('./server/api').BountyStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEntry {
  id: ID;
  userId: ID;
  actor: Actor;
  action: string;
  objectTable?: string;
  objectId?: ID;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface MergeSuggestion {
  id: ID;
  userId: ID;
  personAId: ID;
  personBId: ID;
  score: number;
  features: Record<string, number>;
  status: 'pending' | 'accepted' | 'rejected' | 'stale';
  createdAt: string;
}
