/**
 * sync.calendar {reason?, resync?} (§12.3): the first run reads the primary calendar from 2 years back to 90 days
 * ahead, single events, 2,500 a page, and saves nextSyncToken in sync_state.calendar; later runs read with the sync
 * token only. A sync token keeps the window it was made with, so once a week (`resync`, Sundays) the window moves on:
 * the last 7 days to 90 days ahead, without which meetings past the first 90 days would never arrive. An expired
 * token (410 Gone) reads that same short window, starting before the last read. The 2 years are read once only: read
 * again every week they used up the function's CPU and died 11 times in a row for a student with a full calendar
 * (December 20 and 27 2026). Events go through ingest/calendar.ts (people from attendees, one-on-ones, then score.person, which refreshes co-attendance ties).
 */

import { type CalendarPage, calendarApi } from '../../_shared/calendar.ts';
import { NeedsReauth } from '../../_shared/google.ts';
import { GoogleApiError } from '../../_shared/googleApi.ts';
import { ingestEvents } from '../../_shared/ingest/calendar.ts';
import { patchSyncState } from '../../_shared/ingest/util.ts';
import type { JobHandler } from '../worker.ts';
import { googleFor, type HandlerDeps, JobSkipped, jobAccount, LONG_VT_SEC } from './deps.ts';

const DAY = 86_400_000;
const FIRST_READ_DAYS = 730;
const REREAD_DAYS = 7;
const AHEAD_DAYS = 90;
const PAGES_MAX = 20;

export function calendarHandlers(deps: HandlerDeps): Record<string, JobHandler> {
  const google = googleFor(deps);
  return {
    'sync.calendar': async (job, ctx) => {
      // the Google account this job is for (payload.accountId; the primary when it names none)
      const { userId, acct } = await jobAccount(job, ctx);
      if (acct.status !== 'active') throw new JobSkipped(acct.status);
      if (!acct.scopes.some((s) => /calendar\.(readonly|events)$/.test(s)))
        throw new JobSkipped('missing_scope');
      const api = calendarApi(google(ctx.db), userId, acct.id);
      await ctx.queue.setVt(job.queue, job.msgId, LONG_VT_SEC);
      const now = ctx.now();
      const state = acct.syncState.calendar;
      const saved = state?.syncToken;
      // the last time everything up to then was in: a week before it is far enough back once the 2 years are read
      const lastRead = Date.parse(String(state?.readAt ?? state?.fullSyncAt ?? ''));
      const from = new Date(
        Number.isNaN(lastRead)
          ? now.getTime() - FIRST_READ_DAYS * DAY
          : Math.min(lastRead, now.getTime()) - REREAD_DAYS * DAY,
      );
      let syncToken = typeof saved === 'string' && !job.payload.resync ? saved : undefined;
      let pageToken: string | undefined;
      let nextSyncToken: string | undefined;
      let whole = !syncToken;
      let events = 0;
      try {
        for (let i = 0; i < PAGES_MAX; i++) {
          let page: CalendarPage;
          try {
            page = await api.events(
              syncToken
                ? { syncToken, pageToken }
                : {
                    timeMin: from.toISOString(),
                    timeMax: new Date(now.getTime() + AHEAD_DAYS * DAY).toISOString(),
                    pageToken,
                  },
            );
          } catch (e) {
            // the sync token expired: list the window again
            if (e instanceof GoogleApiError && e.status === 410 && syncToken) {
              syncToken = undefined;
              pageToken = undefined;
              whole = true;
              continue;
            }
            throw e;
          }
          const r = await ingestEvents(
            {
              db: ctx.db,
              queue: ctx.queue,
              userId,
              accountId: acct.id,
              now,
              jobKey: `calendar:${job.msgId}:${i}`,
            },
            page.items ?? [],
          );
          events += r.stored + r.cancelled;
          pageToken = page.nextPageToken;
          if (!pageToken) {
            nextSyncToken = page.nextSyncToken;
            break;
          }
        }
      } catch (e) {
        if (e instanceof NeedsReauth) throw new JobSkipped('needs_reauth');
        throw e;
      }
      await patchSyncState(
        ctx.db,
        userId,
        'google',
        'calendar',
        {
          ...(nextSyncToken ? { syncToken: nextSyncToken, readAt: now.toISOString() } : {}),
          ...(nextSyncToken && whole ? { fullSyncAt: now.toISOString() } : {}),
          lastEvents: events,
        },
        { lastSyncedAt: now, lastError: null, accountId: acct.id },
      );
      // past PAGES_MAX pages (50,000 events) the rest of the window is left unread and no sync token is saved,
      // so the next run reads the window again from the start
    },
  };
}
