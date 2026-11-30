import { type MouseEvent, type ReactNode, useContext, useMemo } from 'react';
import { createPath, UNSAFE_NavigationContext as NavigationContext, type To } from 'react-router-dom';
import { legacyHref } from '../../legacyRoutes';
import { PanelHost } from '../panel/PanelHost';
import { PanelProvider, usePanel } from '../panel/PanelProvider';
import { BASENAME, internalHrefOf, panelizable } from '../panel/routes';
import { ChatHome } from './ChatHome';

/**
 * Navigation made by code inside the conversation (a card's button that calls the router: "Open their page", "Open
 * Drafts") goes to the side panel, the way a link there does. Without this a button on a card replaced the chat with
 * a page while the link next to it opened beside the chat. Everything the panel cannot show (the chat's own address,
 * Send to many) and every Back still goes to the app's router.
 */
function ThreadNavigation({ children }: { children: ReactNode }) {
  const panel = usePanel();
  const outer = useContext(NavigationContext);
  const value = useMemo(() => {
    if (!panel) return outer;
    const real = outer.navigator;
    /** the in-app page a router target names, when the panel can show it */
    const pageOf = (to: To): string | undefined => {
      let path = typeof to === 'string' ? to : createPath(to);
      if (BASENAME) {
        if (path !== BASENAME && !path.startsWith(`${BASENAME}/`) && !path.startsWith(`${BASENAME}?`))
          return undefined;
        path = path.slice(BASENAME.length) || '/';
      }
      const href = legacyHref(path) ?? path;
      return panelizable(href) ? href : undefined;
    };
    const through =
      (go: typeof real.push): typeof real.push =>
      (to, state, opts) => {
        const page = pageOf(to);
        if (page) panel.open(page, { focus: true });
        else go(to, state, opts);
      };
    return { ...outer, navigator: { ...real, push: through(real.push), replace: through(real.replace) } };
  }, [outer, panel]);
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

/**
 * The chat and its side panel. Any link to one of the app's pages inside the conversation (a card's "Open profile",
 * a person's name, a draft's "Open in Drafts") opens that page in the panel instead of leaving the chat. Holding
 * a modifier key or middle-clicking still opens the real page.
 */
function ChatColumn() {
  const panel = usePanel();
  const onClickCapture = (e: MouseEvent) => {
    if (!panel || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
      return;
    const a = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a || a.target === '_blank' || a.hasAttribute('download') || 'noPanel' in a.dataset) return;
    const href = internalHrefOf(a);
    if (!href) return;
    e.preventDefault();
    e.stopPropagation();
    panel.open(href, { focus: true });
  };
  return (
    <div className="flex-1 min-w-0 h-full" onClickCapture={onClickCapture}>
      <ThreadNavigation>
        <ChatHome />
      </ThreadNavigation>
    </div>
  );
}

export function ChatWithPanel() {
  return (
    <PanelProvider>
      <div className="relative h-full flex" data-testid="chat-with-panel">
        <ChatColumn />
        <PanelHost />
      </div>
    </PanelProvider>
  );
}
