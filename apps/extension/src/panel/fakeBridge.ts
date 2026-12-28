/**
 * A stand-in for the background, for the sidebar's tests and its gallery: made-up people (the faces of the app's
 * demo), and answers that come when the test says so. Never part of the store's build.
 */
import type {
  ExtensionAskRequest,
  ExtensionAskResponse,
  ExtensionLookupResponse,
  ExtensionPerson,
  ExtensionProfile,
  ExtensionRoute,
  ExtensionStateResponse,
} from '@orbit/core/extension';
import { READER_DEFAULTS } from '@orbit/core/extension';
import type { OrbitBridge, PanelState, Result } from '../shared/bridge';

const face = (file: string) => `/demo-faces/${file}.webp`;
const person = (
  id: string,
  displayName: string,
  more: Partial<ExtensionPerson> & { face?: string } = {},
): ExtensionPerson => {
  const { face: file, ...rest } = more;
  return {
    id,
    displayName,
    firstName: displayName.split(' ')[0]!,
    strength: 0,
    inOrbit: true,
    linkedinUrl: `https://www.linkedin.com/in/${displayName.toLowerCase().replace(/\W+/g, '-')}/`,
    ...(file ? { photoUrl: face(file) } : {}),
    ...rest,
  };
};

export const grace = person('p_grace', 'Grace Lin', {
  face: 'grace-2',
  title: 'Product Designer',
  company: 'Figma',
  inOrbit: false,
});
export const daniel = person('p_daniel', 'Daniel Okafor', {
  face: 'daniel-1',
  title: 'Software Engineer',
  company: 'Figma',
  strength: 0.72,
  friend: true,
});
export const maya = person('p_maya', 'Maya Chen', {
  face: 'maya-1',
  title: 'Recruiter',
  company: 'Notion',
  strength: 0.46,
  linkedinConnectedOn: '2024-09-12',
});
export const kenji = person('p_kenji', 'Kenji Watanabe', {
  face: 'kenji-1',
  title: 'Design Lead',
  company: 'Linear',
  strength: 0.31,
});
export const priya = person('p_priya', 'Priya Shah', { face: 'priya-1', title: 'PM', company: 'Figma' });
export const marcus = person('p_marcus', 'Marcus Bell', {
  face: 'marcus-1',
  title: 'Investment Analyst',
  company: 'Sequoia Capital',
  strength: 0.44,
  linkedinConnectedOn: '2025-02-03',
});

export const profileOf = (p: ExtensionPerson, more: Partial<ExtensionProfile> = {}): ExtensionProfile => ({
  slug: p.displayName.toLowerCase().replace(/\W+/g, '-'),
  memberId: `ACoAA_${p.id}`,
  name: p.displayName,
  headline: p.title && p.company ? `${p.title} at ${p.company}` : undefined,
  photoUrl: p.photoUrl,
  degree: 2,
  ...more,
});
export const graceProfile = profileOf(grace);
export const marcusProfile = profileOf(marcus, { degree: 1 });

export const throughFriend = (to: ExtensionPerson, linkedin = true): ExtensionRoute => ({
  id: `friend:u_daniel:${to.id}`,
  score: 0.68,
  band: 'strong',
  via: 'friend_path',
  friend: { userId: 'u_daniel', name: daniel.displayName },
  hops: [
    { fromId: 'user', toId: daniel.id, weight: 0.9, type: 'strength', text: 'Your friend on Orbit' },
    {
      fromId: daniel.id,
      toId: to.id,
      weight: 0.75,
      type: 'strength',
      text: `Daniel is close to ${to.firstName}`,
    },
  ],
  ask: {
    kind: 'friend',
    friendUserId: 'u_daniel',
    targetPersonId: `d_${to.id}`,
    linkedin,
    ...(linkedin ? {} : { why: 'not_a_connection' }),
    closeness: 3,
  },
});
export const throughMaya = (to: ExtensionPerson): ExtensionRoute => ({
  id: `person:p_maya:${to.id}`,
  score: 0.41,
  band: 'possible',
  via: 'linkedin_mutual',
  hops: [
    {
      fromId: 'user',
      toId: maya.id,
      weight: 0.46,
      type: 'strength',
      text: "You've had 6 messages with Maya",
    },
    {
      fromId: maya.id,
      toId: to.id,
      weight: 0.4,
      type: 'linkedin_mutual',
      text: `Maya is connected to ${to.firstName} on LinkedIn`,
      band: 'connected',
    },
  ],
  ask: { kind: 'person', personId: maya.id, linkedinUrl: maya.linkedinUrl },
});
export const throughTwo = (to: ExtensionPerson): ExtensionRoute => ({
  id: `person:p_kenji:${to.id}`,
  score: 0.22,
  band: 'long_shot',
  hops: [
    { fromId: 'user', toId: kenji.id, weight: 0.31, type: 'strength', text: 'You met Kenji in Mar 2025' },
    {
      fromId: kenji.id,
      toId: priya.id,
      weight: 0.6,
      type: 'co_tenure',
      text: 'Kenji worked with Priya at Linear (2021 to 2023)',
      band: 'know',
    },
    {
      fromId: priya.id,
      toId: to.id,
      weight: 0.5,
      type: 'linkedin_mutual',
      text: `Priya is connected to ${to.firstName} on LinkedIn`,
      band: 'connected',
    },
  ],
  ask: { kind: 'person', personId: kenji.id, linkedinUrl: kenji.linkedinUrl },
});
export const directTo = (to: ExtensionPerson): ExtensionRoute => ({
  id: `direct:${to.id}`,
  score: to.strength,
  band: 'possible',
  hops: [
    {
      fromId: 'user',
      toId: to.id,
      weight: to.strength,
      type: 'strength',
      text: `You're connected with ${to.firstName} on LinkedIn`,
    },
  ],
  ask: { kind: 'write' },
});

const everyone = [daniel, maya, kenji, priya];
export const answerFor = (target: ExtensionPerson, routes: ExtensionRoute[]): ExtensionLookupResponse => ({
  target,
  routes,
  people: Object.fromEntries([...everyone, target].map((p) => [p.id, p])),
});
export const graceAnswer = answerFor(grace, [throughFriend(grace), throughMaya(grace), throughTwo(grace)]);
export const marcusAnswer = answerFor(marcus, [
  directTo(marcus),
  { ...throughFriend(marcus), other: 'first' },
  { ...throughMaya(marcus), other: 'more' },
]);

export const account = (more: Partial<ExtensionStateResponse> = {}): ExtensionStateResponse => ({
  user: { id: 'u_alex', name: 'Alex Rivera', firstName: 'Alex', photoUrl: face('alex-rivera') },
  network: { connections: 1284, from: 'extension', lastImportAt: '2026-12-20T10:00:00Z', waiting: 0 },
  friends: 3,
  reader: READER_DEFAULTS,
  ...more,
});
export const newAccount = account({
  network: { connections: 0, from: null, waiting: 0 },
  friends: 0,
});
export const panelState = (more: Partial<PanelState> = {}): PanelState => ({
  ready: true,
  signedIn: true,
  userId: 'u_alex',
  account: account(),
  import: { phase: 'idle' },
  onLinkedIn: true,
  ...more,
});

type Answer<T> = Result<T> | Promise<Result<T>>;
export interface FakeBridge extends OrbitBridge {
  /** what the sidebar asked for, in order */
  calls: { op: string; args: unknown[] }[];
  /** the background says something changed */
  change: (more: Partial<PanelState>) => void;
}

export function createFakeBridge(
  opts: {
    state?: Partial<PanelState>;
    lookup?: (
      p: ExtensionProfile,
      how: { fresh?: boolean; deep?: boolean },
    ) => Answer<ExtensionLookupResponse>;
    ask?: (r: ExtensionAskRequest) => Answer<ExtensionAskResponse>;
    openMessage?: () => Promise<void>;
  } = {},
): FakeBridge {
  let state = panelState(opts.state);
  const listeners = new Set<(s: PanelState) => void>();
  const calls: FakeBridge['calls'] = [];
  const change = (more: Partial<PanelState>) => {
    state = { ...state, ...more };
    for (const on of listeners) on(state);
  };
  const log =
    (op: string) =>
    async (...args: unknown[]) => {
      calls.push({ op, args });
    };
  return {
    calls,
    change,
    state: async () => state,
    subscribe(on) {
      listeners.add(on);
      return () => void listeners.delete(on);
    },
    signIn: log('signIn'),
    signOut: log('signOut'),
    async lookup(p, how = {}) {
      calls.push({ op: 'lookup', args: [p, how] });
      if (opts.lookup) return opts.lookup(p, how);
      return { ok: true, value: p.slug === marcusProfile.slug ? marcusAnswer : graceAnswer };
    },
    async ask(req) {
      calls.push({ op: 'ask', args: [req] });
      return opts.ask
        ? opts.ask(req)
        : {
            ok: true,
            value: {
              at: new Date().toISOString(),
              ...(req.kind === 'friend' ? { sent: req.linkedin } : {}),
            },
          };
    },
    async openMessage(to, text) {
      calls.push({ op: 'openMessage', args: [to, text] });
      await opts.openMessage?.();
    },
    startImport: log('startImport'),
    stopImport: log('stopImport'),
    openOrbit: log('openOrbit'),
  };
}
