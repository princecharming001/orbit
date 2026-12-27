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
export const dateS = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
export const obj = (maxBytes: number) =>
  z
    .record(z.string(), z.unknown())
    .refine((v) => JSON.stringify(v).length <= maxBytes, `must be under ${maxBytes} bytes`);
