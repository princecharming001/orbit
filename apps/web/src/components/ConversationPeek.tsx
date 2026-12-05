/**
 * The last few messages with someone, shown over a line that names what they asked: hover (after a short pause) or a
 * tap on a touch screen opens it, and it stays while the pointer is over it. A press inside opens the whole
 * conversation. It replaces a "See the conversation" link and the browser's own title tooltip, which showed whatever
 * row the pointer had last rested on.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { db } from '../db/schema';
import { conversationWith, textInstead } from '../engine/conversation';
import { useSession } from '../state/session';

/** How long the pointer rests before it opens, and how long it may leave before it closes. */
export const PEEK_OPEN_MS = 300;
export const PEEK_CLOSE_MS = 200;
/** Messages shown, newest at the bottom. */
export const PEEK_MESSAGES = 4;

/** Where the conversation with them is, with the reply composer: their page's Messages tab. */
export const conversationHref = (personId: string) => `/people/${personId}?tab=conversation`;

const short = (t: string, n = 140) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')}...` : s;
};

export function ConversationPeek({
  personId,
  children,
  className,
}: {
  personId: string;
  children: ReactNode;
  className?: string;
}) {
  const { user } = useSession();
  const anchor = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ left: number; top: number; width: number }>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const touch = useRef(false);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = undefined;
  };
  const openSoon = () => {
    clear();
    timer.current = setTimeout(() => setOpen(true), PEEK_OPEN_MS);
  };
  const closeSoon = useCallback(() => {
    clear();
    timer.current = setTimeout(() => setOpen(false), PEEK_CLOSE_MS);
  }, []);
  useEffect(() => clear, []);
  const items = useLiveQuery(
    async () => (open && user ? (await conversationWith(user.id, personId)).slice(-PEEK_MESSAGES) : []),
    [open, user?.id, personId],
  );
  const name = useLiveQuery(
    async () => (open ? (await db.people.get(personId))?.firstName : undefined),
    [open, personId],
  );
  // below the line, inside the window; above it when there is no room below
  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const r = anchor.current.getBoundingClientRect();
    const pad = 8;
    const width = Math.min(360, window.innerWidth - pad * 2);
    const h = card.current?.offsetHeight ?? 0;
    const left = Math.min(Math.max(pad, r.left), window.innerWidth - width - pad);
    const top =
      r.bottom + 4 + h > window.innerHeight - pad && r.top - h - 4 > pad ? r.top - h - 4 : r.bottom + 4;
    setAt({ left, top, width });
  }, [open, items?.length]);
  useEffect(() => {
    if (!open) return;
    const off = (e: Event) => {
      if (e.type === 'scroll' && card.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!anchor.current?.contains(t) && !card.current?.contains(t)) setOpen(false);
    };
    window.addEventListener('scroll', off, true);
    window.addEventListener('resize', off);
    document.addEventListener('pointerdown', away);
    return () => {
      window.removeEventListener('scroll', off, true);
      window.removeEventListener('resize', off);
      document.removeEventListener('pointerdown', away);
    };
  }, [open]);
  return (
    <div
      ref={anchor}
      className={className}
      data-testid="conversation-peek-anchor"
      onPointerDown={(e) => {
        touch.current = e.pointerType === 'touch';
      }}
      onMouseEnter={() => {
        if (!touch.current) openSoon();
      }}
      onMouseLeave={() => {
        if (!touch.current) closeSoon();
      }}
      onClick={() => {
        // a touch screen has no hover: a tap shows it, another tap hides it
        if (!touch.current) return;
        clear();
        setOpen((v) => !v);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      {children}
      {open &&
        createPortal(
          <div
            ref={card}
            role="dialog"
            aria-label="Recent messages"
            className="fixed z-[70] rounded-[var(--radius-card)] border border-line bg-canvas shadow-[0_6px_20px_rgba(20,20,15,0.12)]"
            style={at ? { left: at.left, top: at.top, width: at.width } : { left: -9999, top: -9999 }}
            onMouseEnter={clear}
            onMouseLeave={closeSoon}
            data-testid="conversation-peek"
          >
            <Link
              to={conversationHref(personId)}
              className="block px-3 py-2 hover:bg-canvas-2 rounded-[var(--radius-card)]"
              onClick={() => setOpen(false)}
              data-testid="conversation-peek-open"
            >
              {items === undefined ? null : items.length ? (
                <ul className="space-y-1.5">
                  {items.map((m) => (
                    <li
                      key={m.id}
                      className="text-[12.5px] leading-snug"
                      data-testid="conversation-peek-message"
                    >
                      <span className="font-medium text-ink">{m.out ? 'You' : (name ?? 'Them')}</span>
                      <span className="text-ink-2">: {short(m.text || textInstead(m))}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12.5px] text-ink-3">No messages here yet.</p>
              )}
              <span className="mt-1.5 block text-[12px] text-ink-3">Open the conversation</span>
            </Link>
          </div>,
          document.body,
        )}
    </div>
  );
}
