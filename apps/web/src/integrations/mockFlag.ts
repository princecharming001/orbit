/**
 * Whether an account runs on the made-up connectors, and nothing more: the sample student always, any account when a
 * test turns it on (setConnectorsMockForTests, or window.__ORBIT_CONNECTORS__ = 'mock' in an end-to-end test). In a
 * file of its own because nearly every engine file asks, while the made-up data itself (connectorsMock.ts) is only
 * wanted when the answer is yes, and is downloaded then.
 */
import { DEMO_USER_ID } from '../engine/demoUser';
import { automationOverride } from './connectorOutcome';

export const MOCK_ACCOUNT_ID = 'demo-linkedin-account';

let toggle: boolean | undefined;

/** Unit-test hook: true puts every account on the mock, false takes even the sample student off it. */
export function setConnectorsMockForTests(on: boolean | undefined): void {
  toggle = on;
}

/**
 * Whether the demo's email sends through Orbit (as an account with Gmail's send permission does) rather than opening
 * the mail app. On in the demo; the unit tests and the browser tests keep the mail-app hand-off they were written
 * around (a window flag the e2e helper sets), and turn this on where they test the demo's own send.
 */
export const demoSend = {
  direct: import.meta.env.MODE !== 'test',
};
export function demoSendsFromOrbit(userId: string | undefined): boolean {
  if (!usesMockConnectors(userId)) return false;
  if (
    typeof window !== 'undefined' &&
    (window as { __ORBIT_DEMO_HANDOFF__?: boolean }).__ORBIT_DEMO_HANDOFF__
  )
    return false;
  return demoSend.direct;
}

export function usesMockConnectors(userId: string | undefined): boolean {
  if (toggle !== undefined) return toggle;
  return userId === DEMO_USER_ID || automationOverride() === 'mock';
}
