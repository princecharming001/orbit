/** Screenshots with a message or a "/fb": the strip in the message box, the ones in a sent message, and the owner's. */
import type { AppFeedbackRow } from '@orbit/core';
import { ImagePlus, X } from 'lucide-react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { srcOf } from '../../engine/feedbackShots';
import { callApi } from '../../integrations/orbitApi';
import type { Tile } from './useShots';
import './shots.css';

/** One picture, as large as the window lets it be. A press anywhere or Escape puts it away. */
function Large({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!box.current?.open) box.current?.showModal?.();
  }, []);
  return (
    <dialog
      ref={box}
      className="shot-large"
      aria-label={alt}
      onClose={onClose}
      onClick={() => box.current?.close()}
      // Escape is for this one, not for what it was opened from
      onKeyDown={(e) => e.stopPropagation()}
      data-testid="shot-large"
    >
      <img src={src} alt={alt} />
      <button type="button" className="shot-x" aria-label="Close">
        <X size={16} aria-hidden />
      </button>
    </dialog>
  );
}

function Thumb({ src, alt }: { src: string; alt: string }) {
  const [large, setLarge] = useState(false);
  return (
    <>
      <button type="button" className="shot-thumb" aria-label={`Open ${alt}`} onClick={() => setLarge(true)}>
        <img src={src} alt="" draggable={false} />
      </button>
      {large && <Large src={src} alt={alt} onClose={() => setLarge(false)} />}
    </>
  );
}

const nameOf = (i: number) => `screenshot ${i + 1}`;

function One({ tile, i, onRemove }: { tile: Tile; i: number; onRemove: (id: number) => void }) {
  return (
    <li data-testid="shot" data-gone={tile.gone} aria-hidden={tile.gone}>
      <Thumb src={tile.url} alt={nameOf(i)} />
      <button
        type="button"
        className="shot-x"
        aria-label={`Remove ${nameOf(i)}`}
        onClick={() => onRemove(tile.id)}
        data-testid="shot-remove"
      >
        <X size={12} strokeWidth={2.5} aria-hidden />
      </button>
    </li>
  );
}

/** The ones being added, in the message box over the words. */
export function ShotStrip({ tiles, onRemove }: { tiles: Tile[]; onRemove: (id: number) => void }) {
  if (!tiles.length) return null;
  return (
    // the box opens for the first and closes with the last, in the same movement as the picture
    <div className="shot-tray" data-closing={tiles.every((t) => t.gone) || undefined}>
      <ul className="shot-strip" aria-label="Screenshots" data-testid="shot-strip">
        {tiles.map((t, i) => (
          <One key={t.id} tile={t} i={i} onRemove={onRemove} />
        ))}
      </ul>
    </div>
  );
}

/** The ones a message was sent with. */
export const SentShots = ({ urls }: { urls: string[] }) => (
  <div className="shot-strip" data-testid="shots-sent">
    {urls.map((u, i) => (
      <Thumb key={`${i}:${u.slice(-40)}`} src={u} alt={nameOf(i)} />
    ))}
  </div>
);

/** Picks from the device: on a phone this is the way in, and the photo library opens. */
export function AddShots({
  onFiles,
  className,
  size = 17,
  inputRef,
  hidden,
}: {
  onFiles: (files: File[]) => void;
  className: string;
  size?: number;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** no button of its own: something else presses `inputRef` */
  hidden?: boolean;
}) {
  const own = useRef<HTMLInputElement>(null);
  const input = inputRef ?? own;
  return (
    <>
      {!hidden && (
        <button
          type="button"
          className={className}
          aria-label="Add a screenshot"
          title="Add a screenshot"
          onClick={() => input.current?.click()}
          data-testid="shot-add"
        >
          <ImagePlus size={size} aria-hidden />
        </button>
      )}
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        hidden
        data-testid="shot-file"
        onChange={(e) => {
          onFiles([...(e.target.files ?? [])]);
          // the same file can be picked again after it was removed
          e.target.value = '';
        }}
      />
    </>
  );
}

/** What the box turns into while a picture is held over the page. */
export const DropHere = () => (
  <div className="shot-drop" aria-hidden data-testid="shot-drop">
    <span>
      <ImagePlus size={16} /> Drop it here
    </span>
  </div>
);

type OwnerShot = NonNullable<AppFeedbackRow['shots']>[number];
const got = new Map<string, string>();

/** One of a student's, for the owner: fetched when it is scrolled to, not with the list. */
function Theirs({ shot, alt }: { shot: OwnerShot; alt: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState(() => got.get(shot.id));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (src || failed || !el) return;
    let live = true;
    const load = async () => {
      const r = await callApi('/admin/feedback/shot', { id: shot.id }).catch(() => undefined);
      if (!live) return;
      if (!r?.ok) return setFailed(true);
      const next = srcOf(r.value);
      got.set(shot.id, next);
      setSrc(next);
    };
    if (typeof IntersectionObserver === 'undefined') {
      void load();
      return () => {
        live = false;
      };
    }
    const seen = new IntersectionObserver((all) => {
      if (!all.some((x) => x.isIntersecting)) return;
      seen.disconnect();
      void load();
    });
    seen.observe(el);
    return () => {
      live = false;
      seen.disconnect();
    };
  }, [src, failed, shot.id]);
  if (src) return <Thumb src={src} alt={alt} />;
  return failed ? (
    <button type="button" className="shot-thumb" onClick={() => setFailed(false)}>
      Try again
    </button>
  ) : (
    <span ref={box} className="shot-thumb" data-loading role="img" aria-label={`${alt}, loading`} />
  );
}
export const TheirShots = ({ shots }: { shots: OwnerShot[] }) => (
  <div className="shot-strip" data-testid="shots-theirs">
    {shots.map((s, i) => (
      <Theirs key={s.id} shot={s} alt={nameOf(i)} />
    ))}
  </div>
);
