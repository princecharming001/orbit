/**
 * Orbit on LinkedIn's pages: draws the button on profiles, and answers the background's questions about the page.
 *
 * What a student looks at stays here. This script never calls Orbit and holds no key to it. It tells the background
 * only "the page changed", without saying which page, and hands over the profile on screen only when asked; the
 * background asks only while the student has Orbit's sidebar open. Browsing LinkedIn with the sidebar closed leaves
 * no trace anywhere.
 *
 * It also makes the two requests of the import (voyager.ts), one at a time and only when the background asks, which
 * is only after the student pressed Import.
 */
import type { ContentMessage, ContentState, ToContent } from '../shared/messages';
import { ButtonHost } from './button';
import { readConnections, readSelf } from './voyager';
import { Watch } from './watch';

/** a page with no row of buttons by now gets the small pill at the edge */
const PATIENCE = 4000;

function run() {
  let state: ContentState = { signedIn: false };
  let ready = false;
  let over = false;

  const alive = () => {
    if (over) return false;
    // updated, switched off or removed: Chrome takes the runtime away from the copy left on the page
    if (chrome.runtime?.id) return true;
    end();
    return false;
  };

  const say = async (m: ContentMessage): Promise<unknown> => {
    if (!alive()) return undefined;
    try {
      return await chrome.runtime.sendMessage(m);
    } catch {
      // the background was asleep and is waking, or this copy has just been left behind
      alive();
      return undefined;
    }
  };

  const button = new ButtonHost(document, () => void say({ type: 'content:press' }));

  const watch = new Watch(window, {
    alive,
    onView: () => void say({ type: 'content:page' }),
    onLook(slug, own, age) {
      if (!slug || !ready || own || slug.toLowerCase() === state.selfSlug?.toLowerCase()) {
        button.remove();
        return;
      }
      // own is unknown until the card has been read: a button must not flash on the student's own profile
      if (own === undefined && age < PATIENCE) return;
      button.place(age < PATIENCE);
      if (!button.connected) setTimeout(() => watch.poke(), PATIENCE - age + 50);
    },
  });

  const take = (s: ContentState) => {
    state = s;
    ready = true;
    button.label(s.signedIn);
    watch.poke();
  };

  const onMessage = (
    m: ToContent,
    sender: chrome.runtime.MessageSender,
    reply: (r: unknown) => void,
  ): boolean | undefined => {
    if (sender.id !== chrome.runtime.id) return undefined;
    switch (m.type) {
      case 'bg:state':
        take({ signedIn: m.signedIn, selfSlug: m.selfSlug });
        reply(true);
        return undefined;
      case 'bg:ping':
        reply(true);
        return undefined;
      case 'bg:view':
        reply(watch.view());
        return undefined;
      case 'bg:read-self':
        void readSelf().then(reply);
        return true;
      case 'bg:read-page':
        void readConnections(m.start, m.count).then(reply);
        return true;
      default:
        return undefined;
    }
  };

  const onShow = (e: PageTransitionEvent) => {
    // back from Chrome's page cache: what was true then may not be now
    if (e.persisted) void hello();
  };

  function end() {
    if (over) return;
    over = true;
    watch.stop();
    button.remove();
    window.removeEventListener('pageshow', onShow);
    try {
      chrome.runtime.onMessage.removeListener(onMessage);
    } catch {
      // already taken away
    }
  }

  async function hello() {
    const s = (await say({ type: 'content:hello' })) as ContentState | undefined;
    if (!over) take(s ?? state);
  }

  chrome.runtime.onMessage.addListener(onMessage);
  window.addEventListener('pageshow', onShow);
  watch.start();
  void hello();
}

// Chrome runs this file on every LinkedIn page, and the background runs it once more on the tabs that were open
// before the extension was: never twice in one page
const flag = globalThis as { __orbitOnPage?: string };
if (flag.__orbitOnPage !== chrome.runtime.id && window.top === window) {
  flag.__orbitOnPage = chrome.runtime.id;
  run();
}
