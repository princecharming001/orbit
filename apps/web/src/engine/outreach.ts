/**
 * The student's rules for their outreach (plan 16 §9.3, §14.3): a pause until a date, and the postal address
 * commercial email needs. In account mode the server keeps them; the browser keeps a copy in the settings row for the
 * screens and the chat. Orbit drafts and the student sends: there is no level of sending on Orbit's own to set.
 */
import type { User, UserSettings } from '@orbit/core';
import { db } from '../db/schema';
import { callApi, isAccountMode, isServerUser, NO_SERVER, SIGN_IN_FIRST } from '../integrations/orbitApi';
import { pushProfileSettings } from './settings';

/** The outreach fields kept beside the v1 settings (the core type does not carry them). */
export interface OutreachSettings {
  /** YYYY-MM-DD: nothing is drafted until then */
  quietUntil?: string;
  /** the sender's postal address, required before the first sales email (CAN-SPAM) */
  postalAddress?: string;
}

type SettingsRow = UserSettings & OutreachSettings;

type Fail = { ok: false; message: string };
const notHere = (): Fail => ({ ok: false, message: isAccountMode() ? SIGN_IN_FIRST : NO_SERVER });

export async function outreachSettings(userId: string): Promise<OutreachSettings> {
  const row = (await db.settings.get(userId)) as SettingsRow | undefined;
  return {
    quietUntil: row?.quietUntil,
    postalAddress: row?.postalAddress,
  };
}

async function patch(userId: string, p: Partial<OutreachSettings>): Promise<void> {
  await db.settings.update(userId, p as Partial<UserSettings>);
}

/** Pause all outreach until a date (YYYY-MM-DD), or resume with null: the server drafts nothing until then. */
export async function pauseOutreach(
  user: Pick<User, 'id'>,
  until: string | null,
): Promise<{ ok: true; until: string | null } | Fail> {
  if (!isServerUser(user.id)) return notHere();
  if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until))
    return { ok: false, message: 'Give the date as YYYY-MM-DD.' };
  const r = await callApi('/settings/pause', { until });
  if (!r.ok) return { ok: false, message: r.message };
  await patch(user.id, { quietUntil: until ?? undefined });
  return { ok: true, until };
}

/** Keep the postal address sales emails must carry; in account mode the server's copy is the one drafts read. */
export async function setPostalAddress(userId: string, address: string): Promise<void> {
  const clean = address.trim() || undefined;
  const before = (await outreachSettings(userId)).postalAddress;
  await patch(userId, { postalAddress: clean });
  if (clean !== before) await pushProfileSettings(userId, { postalAddress: clean ?? null });
}
