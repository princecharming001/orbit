#!/usr/bin/env node
/**
 * Makes the ORBIT_WAIVER_CODE_HASH entry for a fee-waiver code of the owner's choice (orbit-api routes/membership.ts):
 * "<salt>:<hash>", where salt is 16 random bytes in hex and hash is the hex HMAC-SHA256 of the code (trimmed,
 * upper-cased) keyed with the salt. The code is read from standard input, so it never lands in the shell's history,
 * and is printed nowhere; only the entry is printed.
 *
 *   node scripts/waiver-code-hash.mjs                 then type the code and press Enter
 *   printf %s "$CODE" | node scripts/waiver-code-hash.mjs
 *
 * Then store the entry as a function secret (several codes: entries split by commas):
 *   supabase secrets set ORBIT_WAIVER_CODE_HASH='<entry>' --project-ref <ref>
 */
import { createHmac, randomBytes } from 'node:crypto';

let input = '';
process.stdin.setEncoding('utf8');
if (process.stdin.isTTY) process.stderr.write('Code: ');
for await (const chunk of process.stdin) {
  input += chunk;
  if (process.stdin.isTTY && input.includes('\n')) break;
}
const code = input.split('\n')[0].trim().toUpperCase();
if (!code || code.length > 64) {
  process.stderr.write('Give a code of 1 to 64 characters.\n');
  process.exit(1);
}
const salt = randomBytes(16).toString('hex');
const hash = createHmac('sha256', salt).update(code, 'utf8').digest('hex');
process.stdout.write(`${salt}:${hash}\n`);
