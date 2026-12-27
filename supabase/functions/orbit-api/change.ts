/** What a pushed change is checked with, shared by the push itself (sync.ts) and the student's own records (ownRecords.ts). */
import { z } from 'zod/v4';
import { isUuid } from '../_shared/crypto.ts';

export type ColType =
  | 'text'
  | 'int'
  | 'real'
  | 'boolean'
  | 'uuid'
  | 'timestamptz'
  | 'date'
  | 'jsonb'
  | 'text[]'
  | 'uuid[]';

export class ChangeError extends Error {
  constructor(
    readonly code: 'invalid' | 'not_found' | 'conflict' | 'not_allowed' | 'missing_ref',
    message: string,
  ) {
    super(message);
  }
}

export const uuidS = z.string().refine(isUuid, 'must be a uuid');
export const tsS = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'must be a date-time');
/** A day that exists, written 2026-02-28, in a year someone could mean. */
export function isDay(s: string): boolean {
  const d = /^(19|20|21)\d\d-\d\d-\d\d$/.test(s) ? new Date(`${s}T00:00:00Z`) : undefined;
  return !!d && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}
export const dateS = z.string().refine(isDay, 'must be a day, as YYYY-MM-DD');
export const obj = (maxBytes: number) =>
  z
    .record(z.string(), z.unknown())
    .refine((v) => JSON.stringify(v).length <= maxBytes, `must be under ${maxBytes} bytes`);
