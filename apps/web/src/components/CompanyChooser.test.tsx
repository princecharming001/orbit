import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wipeDatabase } from '../db/schema';

const h = vi.hoisted(() => ({
  options: vi.fn(async (): Promise<unknown> => ({ ok: true, options: [] })),
}));
vi.mock('../engine/companyPick', async (orig) => ({
  ...(await orig<typeof import('../engine/companyPick')>()),
  companyOptions: h.options,
}));

import { UnsettledCompany } from './CompanyChooser';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * "Which Figma?" is asked only when Orbit is unsure AND LinkedIn lists a real choice. A company with a logo the app
 * ships, or one LinkedIn lists nothing for, is never put to the student as a question with no answer.
 */
describe('Which company?', () => {
  let host: HTMLDivElement;
  let root: Root;
  const user = { id: 'u1' };

  const show = async (name: string) => {
    await act(async () => root.render(<UnsettledCompany user={user} name={name} />));
    for (let i = 0; i < 8; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  };
  const which = () => host.querySelector('[data-testid="company-which"]');

  beforeEach(async () => {
    await wipeDatabase();
    h.options.mockReset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('a company whose logo ships with the app is settled: no question, no LinkedIn lookup', async () => {
    await show('Figma');
    expect(which()).toBeNull();
    expect(h.options).not.toHaveBeenCalled();
  });

  it('an unknown name with several companies on LinkedIn asks which one', async () => {
    h.options.mockResolvedValue({
      ok: true,
      options: [
        { id: 'a', name: 'Triumph Labs' },
        { id: 'b', name: 'TRIUMPH' },
      ],
    });
    await show('Triumph');
    expect(which()?.textContent).toBe('Which Triumph?');
  });

  it('an unknown name LinkedIn lists nothing for does not ask', async () => {
    h.options.mockResolvedValue({ ok: true, options: [] });
    await show('Zzqx Holdings');
    expect(which()).toBeNull();
  });

  it('with LinkedIn not connected there is no list to choose from, so it does not ask', async () => {
    h.options.mockResolvedValue({ ok: false, reason: 'not_connected', message: 'Connect LinkedIn' });
    await show('Triumph');
    expect(which()).toBeNull();
  });
});
