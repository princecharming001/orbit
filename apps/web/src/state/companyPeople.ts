import { normalizeCompany } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePeople } from '../db/rows';
import {
  type CompanyFind,
  type CompanyFindsRecord,
  type CompanyLookup,
  canSearchCompanyAgain,
  companyFindsView,
  findCompanyPeople,
} from '../engine/companyFinds';
import { autoWarmUpMode } from '../engine/warmupAuto';
import { useSession } from './session';

export type CompanyPeopleStatus =
  /** not asked for (no company, no student, or `enabled: false`) */
  | 'idle'
  /** LinkedIn is not connected or not ready: nothing was searched */
  | 'not_connected'
  /** looking (or reading the kept answer) */
  | 'searching'
  | 'found'
  /** LinkedIn found nobody there */
  | 'none'
  /** today's searches are used: Discover's share, or LinkedIn's own limit */
  | 'budget'
  /** `search: false` and nothing fresh is kept: Orbit has not looked yet */
  | 'not_looked'
  | 'error';

export interface CompanyPeople {
  status: CompanyPeopleStatus;
  company: string;
  /** best first; empty unless `found` (or an older answer kept when today's searches are used) */
  people: CompanyFind[];
  /** when Orbit last looked */
  at?: string;
  /** Search again may run now: LinkedIn is ready and today's searches are not used up */
  canSearchAgain: boolean;
  /** Orbit can run warm-ups for the student: a row's action reads Warm up, else Write first message */
  warmUp: boolean;
  /** look again now (one search, within today's budget) */
  searchAgain: () => Promise<void>;
}

function statusOf(r: CompanyLookup): CompanyPeopleStatus {
  if (r.status === 'limit') return 'budget';
  return r.status;
}

/**
 * The people at a company the student has no warm path into, looked up on LinkedIn by Orbit itself
 * (engine/companyFinds.ts): at most one search per company per week per student, counted against today's Discover
 * searches, and nobody added to Orbit by looking. Pass `enabled: false` while the company does have a warm path (or
 * before that is known): nothing is read or searched. The list follows the student's People live, so someone saved
 * from it shows as in Orbit at once.
 */
export function useCompanyPeople(
  company: string | undefined,
  /**
   * `enabled`: false while the company has a warm path (or that is not known yet). `search`: false reads only the
   * kept answer, never searching by itself (a card under a chat answer, whose turn already looked); Search again
   * still can.
   */
  opts: { enabled?: boolean; search?: boolean } = {},
): CompanyPeople {
  const { user } = useSession();
  const name = company?.trim() ?? '';
  const norm = normalizeCompany(name);
  const on = opts.enabled !== false && !!user && !!norm;
  const [status, setStatus] = useState<CompanyPeopleStatus>(on ? 'searching' : 'idle');
  const [record, setRecord] = useState<CompanyFindsRecord>();
  const [canSearchAgain, setCanSearchAgain] = useState(false);
  const [warmUp, setWarmUp] = useState(false);
  // the answer for the company asked last: a slow answer for one shown before is dropped
  const asked = useRef('');
  const take = useCallback(
    async (r: CompanyLookup, key: string) => {
      if (asked.current !== key || !user) return;
      setRecord('record' in r ? r.record : undefined);
      setStatus(statusOf(r));
      const again =
        r.status === 'not_connected' ? false : await canSearchCompanyAgain(user).catch(() => false);
      if (asked.current === key) setCanSearchAgain(again);
    },
    [user],
  );
  useEffect(() => {
    if (!on || !user) {
      asked.current = '';
      setStatus('idle');
      setRecord(undefined);
      return;
    }
    const key = `${user.id}|${norm}`;
    asked.current = key;
    setStatus('searching');
    setRecord(undefined);
    void findCompanyPeople(user, name, { cacheOnly: opts.search === false })
      .then((r) => take(r, key))
      .catch(() => asked.current === key && setStatus('error'));
    void autoWarmUpMode(user)
      .then((m) => asked.current === key && setWarmUp(!!m))
      .catch(() => undefined);
    // the lookup is per student and company; `name` changes only in how it is written
  }, [on, user?.id, norm]);
  const searchAgain = useCallback(async () => {
    if (!on || !user) return;
    const key = `${user.id}|${norm}`;
    asked.current = key;
    setStatus('searching');
    setCanSearchAgain(false);
    const r = await findCompanyPeople(user, name, { force: true }).catch(
      () => ({ status: 'error' }) as const,
    );
    await take(r, key);
  }, [on, user, norm, name, take]);
  const everyone = usePeople(record ? user?.id : undefined);
  const people = useLiveQuery(
    async () => (record && user && everyone ? companyFindsView(user, record, everyone.list) : []),
    [record, user?.id, user?.school, everyone],
  );
  return {
    status,
    company: name,
    people: status === 'searching' ? [] : (people ?? []),
    at: record?.at,
    canSearchAgain: canSearchAgain && status !== 'searching',
    warmUp,
    searchAgain,
  };
}
