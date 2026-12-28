/** Bringing in the student's LinkedIn connections: what it does, said once before the first run, and how it is going. */
import type { ExtensionStateResponse } from '@orbit/core/extension';
import { READER_DEFAULTS } from '@orbit/core/extension';
import { Users } from 'lucide-react';
import { Button, cx } from '../../../web/src/ui/basics';
import { StateCardView } from '../../../web/src/ui/StateCardView';
import type { ImportState, OrbitBridge } from '../shared/bridge';
import { connections, count, minutesPerThousand, pausedWords } from './words';

/** The first run: what is read, how long it takes, and that LinkedIn does not allow it. */
export function ImportIntro({
  account,
  onStart,
  onLater,
}: {
  account?: ExtensionStateResponse;
  onStart: () => void;
  onLater?: () => void;
}) {
  const minutes = minutesPerThousand(account?.reader ?? READER_DEFAULTS);
  return (
    <StateCardView
      icon={Users}
      title="Add your LinkedIn connections"
      body={
        <>
          Orbit reads your own connections list from LinkedIn, slowly: about {minutes}{' '}
          {minutes === 1 ? 'minute' : 'minutes'} for every 1,000 people. Keep a LinkedIn tab open until it is
          done. Friends you add on Orbit can see who you know.
          <span className="mt-3 block">
            LinkedIn's rules do not allow tools like this, and it can limit accounts that use them.
          </span>
        </>
      }
      action={{ label: 'Add my connections', onClick: onStart, testId: 'import-start' }}
      secondary={onLater && { label: 'Not now', onClick: onLater, testId: 'import-later' }}
      testId="import-intro"
    />
  );
}

const share = (s: { read: number; total?: number }) =>
  s.total ? Math.min(1, s.read / Math.max(1, s.total)) : undefined;

function Bar({ of, className }: { of: { read: number; total?: number }; className?: string }) {
  const part = share(of);
  // without a total there is nothing to measure against: the count alone says it moves
  if (part === undefined) return null;
  return (
    <div
      role="progressbar"
      aria-label="Connections added"
      aria-valuemin={0}
      aria-valuemax={of.total}
      aria-valuenow={Math.min(of.read, of.total ?? of.read)}
      aria-valuetext={`${count(of.read)} of ${count(of.total ?? 0)}`}
      className={cx('relative h-1.5 rounded-full bg-line', className)}
    >
      <div
        className="absolute inset-y-0 left-0 rounded-full bg-accent transition-[width] duration-700 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
        style={{ width: `${Math.round(part * 100)}%` }}
      />
    </div>
  );
}

const soFar = (s: { read: number; total?: number }) =>
  s.total ? `${count(s.read)} of ${count(s.total)}` : s.read ? `${count(s.read)} so far` : 'Starting';

/** The import with the sidebar to itself, when nobody's profile is on screen. */
export function ImportFull({ bridge, at }: { bridge: OrbitBridge; at: ImportState }) {
  if (at.phase !== 'running' && at.phase !== 'paused') return null;
  const paused = at.phase === 'paused';
  return (
    <div className="space-y-3" data-testid="import-full">
      <div>
        <p className="font-medium">Adding your connections</p>
        <p className="tabular text-[13px] text-ink-2" data-testid="import-count">
          {soFar(at)}
        </p>
      </div>
      <Bar of={at} />
      {paused && (
        <p className="text-[13px] text-ink-2" role="status" data-testid="import-why">
          {pausedWords(at)}
        </p>
      )}
      {paused ? (
        <Button size="sm" variant="primary" onClick={() => void bridge.startImport()}>
          Continue
        </Button>
      ) : (
        <Button size="sm" onClick={() => void bridge.stopImport()}>
          Stop
        </Button>
      )}
    </div>
  );
}

/** The import as one line under the routes. */
export function ImportLine({ bridge, at }: { bridge: OrbitBridge; at: ImportState }) {
  if (at.phase === 'idle') return null;
  return (
    <div className="flex min-h-8 items-center gap-3 text-[13px] text-ink-2" data-testid="import-line">
      {at.phase === 'done' ? (
        <span role="status">{connections(at.read)} read</span>
      ) : at.phase === 'paused' ? (
        <>
          <span className="min-w-0 flex-1" role="status">
            {pausedWords(at)}
          </span>
          <Button size="sm" className="shrink-0" onClick={() => void bridge.startImport()}>
            Continue
          </Button>
        </>
      ) : (
        <>
          <span className="tabular shrink-0">{soFar(at)}</span>
          <span className="flex-1">
            <Bar of={at} />
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="-mr-3 shrink-0"
            aria-label="Stop adding connections"
            onClick={() => void bridge.stopImport()}
          >
            Stop
          </Button>
        </>
      )}
    </div>
  );
}
