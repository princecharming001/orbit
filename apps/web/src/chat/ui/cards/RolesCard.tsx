/**
 * Plan 44 §2.6: roles the chat found, as the Roles table (the same component, folded to fit a card): Role, Company and
 * Fit, with the reason and the way in under each role. Save and Not for me work here; a role opens on Roles in the
 * side panel. Each row reads the kept copy, so saving it on Roles shows here too. No card while Roles is off.
 */
import type { DismissReason, RoleMatch } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { RolesTable } from '../../../components/roles/RolesTable';
import { usePeople } from '../../../db/rows';
import { db } from '../../../db/schema';
import { useFeature } from '../../../engine/features';
import { whyFailed } from '../../../engine/instant';
import { actOnMatch, pathsFor, roleOpened } from '../../../engine/roles';
import { useSession } from '../../../state/session';
import { useToast } from '../../../ui';
import { usePanel } from '../../panel/PanelProvider';
import type { ResultEnvelope } from '../../types';
import { findInternships, wayIntoRole } from './next';
import { NextSteps, OpenInApp } from './parts';
import { readRoles } from './shapes';

export function RolesCard({
  env,
  send,
}: {
  env: ResultEnvelope;
  /** sends a next step as the student's turn */
  send?: (text: string) => Promise<void> | void;
}) {
  const { userId } = useSession();
  const toast = useToast();
  const on = useFeature('roles', userId);
  const data = readRoles(env.data);
  const panel = usePanel();
  const nav = useNavigate();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<string>();
  const anchor = useRef<string | undefined>(undefined);
  const ids = data?.matches.map((m) => `${userId}:${m.id}`) ?? [];
  // the kept copy wins: a role saved or hidden since shows as it stands now
  const kept = useLiveQuery(
    async () =>
      new Map((await db.roleMatches.bulkGet(ids)).filter((r) => !!r).map((r) => [r!.match.id, r!.match])),
    [ids.join('|')],
  );
  const companies = data?.matches.map((m) => m.job.companyName) ?? [];
  const everyone = usePeople(userId);
  const paths = useLiveQuery(
    () => (userId && everyone ? pathsFor(userId, companies, everyone.list) : undefined),
    [userId, companies.join('|'), everyone],
  );
  if (!on || !userId || !data) return null;
  const rows = data.matches.map((m) => kept?.get(m.id) ?? m).filter((m) => m.status !== 'dismissed');
  const open = (m: RoleMatch) => {
    roleOpened(userId, m);
    const href = `/roles?role=${encodeURIComponent(m.id)}`;
    if (panel) panel.open(href, { focus: true });
    else nav(href);
  };
  const act = async (m: RoleMatch, status: RoleMatch['status'], reason?: DismissReason) => {
    // the row changes on the press (actOnMatch keeps it here first); only a refusal says anything
    const r = await actOnMatch({ id: userId }, m, status, reason).catch((e: unknown) => ({
      ok: false as const,
      message: whyFailed(e),
    }));
    if (!r.ok)
      toast.push({
        text: `${m.job.title} at ${m.job.companyName} did not change. ${r.message}`,
        tone: 'bad',
      });
  };
  // the picked rows still on screen (a role saved or hidden since may be gone)
  const chosen = rows.filter((r) => picked.has(r.id));
  const actOnPicked = async (status: RoleMatch['status']) => {
    // saving skips the ones already saved; hiding takes them off the list
    const todo = chosen.filter((m) => (status === 'saved' ? m.status !== 'saved' : true));
    setPicked(new Set());
    await Promise.all(todo.map((m) => act(m, status)));
  };
  const pick = (id: string, isOn: boolean, range: boolean) => {
    const from = range && anchor.current ? rows.findIndex((r) => r.id === anchor.current) : -1;
    const to = rows.findIndex((r) => r.id === id);
    setPicked((p) => {
      const next = new Set(p);
      const span =
        from >= 0 && to >= 0 ? rows.slice(Math.min(from, to), Math.max(from, to) + 1) : [rows[to]!];
      for (const r of span) if (r) isOn ? next.add(r.id) : next.delete(r.id);
      return next;
    });
    anchor.current = id;
  };
  return (
    <div className="rounded-[14px] border border-line bg-canvas p-3 @container" data-testid="result-roles">
      <div className="mb-2 flex min-h-8 items-center justify-between gap-3 px-1">
        {chosen.length > 0 ? (
          // the rows ticked below, and what to do with them: the same Save and Not for me each row has. In the card's
          // top line, where it is seen however long the list is.
          <div
            className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px]"
            role="group"
            aria-label="Picked roles"
            data-testid="roles-selection-bar"
          >
            <span className="text-ink-3" data-testid="selection-count">
              {chosen.length} picked
            </span>
            <button
              type="button"
              className="text-ink-3 underline underline-offset-2 hover:text-ink"
              onClick={() =>
                setPicked(chosen.length === rows.length ? new Set() : new Set(rows.map((r) => r.id)))
              }
              data-testid="selection-all"
            >
              {chosen.length === rows.length ? 'None' : 'All'}
            </button>
            <span className="flex flex-wrap gap-1.5">
              <button
                type="button"
                className="inline-flex items-center min-h-7 px-2.5 py-1 rounded-[6px] border border-ink bg-ink text-canvas text-[12.5px] font-medium leading-tight hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50 disabled:pointer-events-none"
                onClick={() => void actOnPicked('saved')}
                data-testid="roles-save-picked"
              >
                Save
              </button>
              <button
                type="button"
                className="inline-flex items-center min-h-7 px-2.5 py-1 rounded-[6px] border border-line bg-canvas text-ink text-[12.5px] font-medium leading-tight hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50 disabled:pointer-events-none"
                onClick={() => void actOnPicked('dismissed')}
                data-testid="roles-dismiss-picked"
              >
                Not for me
              </button>
            </span>
          </div>
        ) : (
          <span className="min-w-0 truncate text-[13px] text-ink-3" title={data.query}>
            {data.stretch ? `${data.query}: nothing fits 6 or more yet, these are the closest` : data.query}
          </span>
        )}
        <OpenInApp href={env.href ?? '/roles'} label="Roles" className="shrink-0 -mr-1.5" />
      </div>
      {rows.length ? (
        <RolesTable
          rows={rows}
          paths={paths}
          picked={picked}
          onPick={pick}
          onPickAll={(isOn) => setPicked(isOn ? new Set(rows.map((r) => r.id)) : new Set())}
          active={active}
          onActive={setActive}
          onOpen={open}
          onSave={(m) => void act(m, m.status === 'new' ? 'saved' : 'new')}
          onDismiss={(m, r) => void act(m, 'dismissed', r)}
          compact
          testId="roles-card-table"
        />
      ) : (
        <p className="px-1 py-2 text-[13.5px] text-ink-2">{env.summary}</p>
      )}
      {send && rows[0] && (
        <NextSteps
          steps={[
            wayIntoRole(rows[0].job.title, rows[0].job.companyName),
            ...(rows.some((r) => r.job.level === 'intern') ? [] : [findInternships]),
          ]}
          send={send}
        />
      )}
    </div>
  );
}
