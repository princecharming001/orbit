/** Every state of the sidebar, with the presses that lead to the ones a student reaches by pressing. */
import type { Failure, PanelState } from '../../shared/bridge';
import {
  account,
  answerFor,
  createFakeBridge,
  type FakeBridge,
  grace,
  graceAnswer,
  graceProfile,
  marcusProfile,
  newAccount,
  throughFriend,
  throughMaya,
  throughTwo,
} from '../fakeBridge';

export interface Scene {
  bridge: () => FakeBridge;
  /** test ids pressed in turn once it has drawn */
  press?: string[];
}
type Lookup = NonNullable<NonNullable<Parameters<typeof createFakeBridge>[0]>['lookup']>;
const never = <T>() => new Promise<T>(() => {});
const at = (state: Partial<PanelState>, press?: string[]): Scene => ({
  bridge: () => createFakeBridge({ state }),
  press,
});
const onGrace = (opts: Parameters<typeof createFakeBridge>[0] = {}, press?: string[]): Scene => ({
  bridge: () => createFakeBridge({ ...opts, state: { profile: graceProfile, ...opts.state } }),
  press,
});
const only = (routes: ReturnType<typeof throughMaya>[]) => ({
  lookup: () => ({ ok: true as const, value: answerFor(grace, routes) }),
});
const nothing = only([]);
/** the quick answer knows the way through Maya; LinkedIn's comes after it */
const quickThen =
  (deep: () => ReturnType<Lookup>): Lookup =>
  (_, how) =>
    how.deep ? deep() : { ok: true, value: { ...answerFor(grace, [throughMaya(grace)]), more: true } };
const failing = (error: Failure) => ({
  lookup: () => ({ ok: false as const, error }),
});
const yesterday = () => new Date(Date.now() - 26 * 3_600_000).toISOString();
const askedFriend = throughFriend(grace);
const askedMaya = throughMaya(grace);
const network = newAccount.network;

export const SCENES: Record<string, Scene> = {
  'signed-out': at({ signedIn: false, account: undefined }),
  'first-run': at({ account: newAccount }),
  'first-run-on-profile': onGrace({ ...nothing, state: { account: newAccount } }),
  'import-running': at({ account: newAccount, import: { phase: 'running', read: 1240, total: 6400 } }),
  'import-running-no-total': at({ account: newAccount, import: { phase: 'running', read: 40 } }),
  'import-paused': at({
    account: newAccount,
    import: { phase: 'paused', read: 1240, total: 6400, why: 'no_linkedin_tab' },
  }),
  'import-refused': at({
    account: newAccount,
    import: { phase: 'paused', read: 1240, total: 6400, why: 'linkedin_said_no' },
  }),
  'import-orbit-down': at({
    account: newAccount,
    import: { phase: 'paused', read: 1240, total: 6400, why: 'orbit_down' },
  }),
  'import-orbit-limit': at({
    account: newAccount,
    import: { phase: 'paused', read: 5000, total: 6400, why: 'orbit_limit' },
  }),
  routes: onGrace(),
  'routes-known': at({ profile: marcusProfile }),
  'routes-long-names': onGrace({
    lookup: () => ({
      ok: true,
      value: {
        ...graceAnswer,
        target: {
          ...grace,
          displayName: 'Maximiliana Konstantinopoulou-Featherstonehaugh',
          firstName: 'Maximiliana',
          title: 'Senior Staff Product Designer, Growth and Monetization Platform',
          photoUrl: undefined,
        },
        people: {
          ...graceAnswer.people,
          [grace.id]: {
            ...grace,
            displayName: 'Maximiliana Konstantinopoulou-Featherstonehaugh',
            firstName: 'Maximiliana',
            photoUrl: undefined,
          },
        },
      },
    }),
  }),
  'routes-while-importing': onGrace({ state: { import: { phase: 'running', read: 1240, total: 6400 } } }),
  'routes-import-paused': onGrace({
    state: { import: { phase: 'paused', read: 1240, total: 6400, why: 'linkedin_signed_out' } },
  }),
  'looking-for-more': onGrace({ lookup: quickThen(() => never()) }),
  'looking-with-none-yet': onGrace({
    lookup: (_, how) => (how.deep ? never() : { ok: true, value: { ...answerFor(grace, []), more: true } }),
  }),
  'order-changed': onGrace({ lookup: quickThen(() => ({ ok: true, value: graceAnswer })) }),
  'order-changed-while-writing': onGrace({ lookup: quickThen(() => ({ ok: true, value: graceAnswer })) }, [
    'route-action',
  ]),
  'order-refreshed': onGrace({ lookup: quickThen(() => ({ ok: true, value: graceAnswer })) }, [
    'reach-order-changed',
  ]),
  loading: onGrace({ lookup: () => never() }),
  'ask-friend': onGrace({}, ['route-action']),
  'ask-friend-orbit-only': onGrace(only([throughFriend(grace, false)]), ['route-action']),
  'ask-friend-sending': onGrace({ ask: () => never() }, ['route-action', 'friend-ask-send']),
  'ask-friend-sent': onGrace({}, ['route-action', 'friend-ask-send']),
  'ask-friend-offline': onGrace({ ask: () => ({ ok: false, error: 'offline' }) }, [
    'route-action',
    'friend-ask-send',
  ]),
  'ask-friend-no-answer': onGrace({ ask: () => ({ ok: false, error: 'no_answer' }) }, [
    'route-action',
    'friend-ask-send',
  ]),
  'ask-friend-day-limit': onGrace(
    {
      ask: () => ({
        ok: false,
        error: 'day_limit',
        message: 'You asked Daniel 2 times today. Ask again tomorrow, or add them as a friend.',
      }),
    },
    ['route-action', 'friend-ask-send'],
  ),
  'ask-friend-already': onGrace({ ask: () => ({ ok: false, error: 'already_asked' }) }, [
    'route-action',
    'friend-ask-send',
  ]),
  'ask-person': onGrace(only([throughMaya(grace), throughTwo(grace)]), ['route-action']),
  'ask-person-opened': onGrace(only([throughMaya(grace), throughTwo(grace)]), [
    'route-action',
    'friend-ask-send',
  ]),
  'ask-through-two': onGrace(only([throughTwo(grace)]), ['route-action']),
  'asked-before': onGrace(
    only([
      { ...askedFriend, ask: { ...askedFriend.ask, asked: { at: yesterday(), sent: true } } as never },
      { ...askedMaya, ask: { ...askedMaya.ask, asked: { at: yesterday() } } as never },
    ]),
  ),
  'no-routes-no-friends': onGrace({ ...nothing, state: { account: account({ friends: 0 }) } }),
  'no-routes': onGrace(nothing),
  'no-routes-importing': onGrace({
    ...nothing,
    state: { account: newAccount, import: { phase: 'running', read: 1240, total: 6400 } },
  }),
  'own-profile': at({ ownProfile: true }),
  'no-profile': at({}),
  'not-linkedin': at({ onLinkedIn: false }),
  offline: onGrace(failing('offline')),
  'rate-limited': onGrace(failing('rate_limited')),
  'day-limit': onGrace(failing('day_limit')),
  'no-answer': onGrace(failing('no_answer')),
  failed: onGrace(failing('failed')),
  'account-menu': onGrace({}, ['account-menu']),
  'update-from-another-source': onGrace(
    { state: { account: account({ network: { ...network, connections: 1284, from: 'linkedin' } }) } },
    ['account-menu', 'menu-update'],
  ),
};
