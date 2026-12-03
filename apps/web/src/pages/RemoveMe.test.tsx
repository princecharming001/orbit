import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const removeMe = vi.hoisted(() => vi.fn());
vi.mock('../integrations/researchProxy', () => ({ removeMe }));

import { RemoveMePage } from './RemoveMe';
import { checkRemoveMe } from './removeMeCheck';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const form = { name: '', linkedinUrl: '', email: '', company: '' };

describe('checkRemoveMe', () => {
  it('needs a name and one good detail', () => {
    expect(checkRemoveMe(form).ready).toBe(false);
    expect(checkRemoveMe({ ...form, name: 'Dana Liu' }).blocker).toBe(
      'Add a LinkedIn address, an email or a company to continue.',
    );
    expect(checkRemoveMe({ ...form, company: 'Ramp' }).blocker).toBe('Add your name to continue.');
    expect(checkRemoveMe({ ...form, name: 'D', company: 'Ramp' }).ready).toBe(false);
    expect(checkRemoveMe({ ...form, name: 'Dana Liu', email: 'dana@ramp.com' }).ready).toBe(true);
    expect(checkRemoveMe({ ...form, name: 'Dana Liu', linkedinUrl: 'linkedin.com/in/dana-liu' }).ready).toBe(
      true,
    );
  });

  it('refuses a LinkedIn address that is not one', () => {
    for (const bad of ['not a url', 'x', 'https://example.com/in/dana', 'javascript:alert(1)']) {
      const c = checkRemoveMe({ ...form, name: 'Dana Liu', linkedinUrl: bad });
      expect(c.ready, bad).toBe(false);
      expect(c.problems.linkedinUrl, bad).toMatch(/not a LinkedIn profile link/);
    }
  });

  it('refuses an email that is not one', () => {
    for (const bad of ['x', 'dana@', 'dana@ramp', 'dana liu@ramp.com']) {
      const c = checkRemoveMe({ ...form, name: 'Dana Liu', email: bad });
      expect(c.ready, bad).toBe(false);
      expect(c.problems.email, bad).toMatch(/does not look like an email/);
    }
  });

  it('does not let a good company hide a wrong address', () => {
    const c = checkRemoveMe({ ...form, name: 'Dana Liu', company: 'Ramp', email: 'x' });
    expect(c.ready).toBe(false);
    expect(c.blocker).toBe('Fix the details marked above to continue.');
  });

  it('allows a company alone and says it is the weakest match', () => {
    const c = checkRemoveMe({ ...form, name: 'Dana Liu', company: 'Ramp' });
    expect(c.ready).toBe(true);
    expect(c.companyOnly).toBe(true);
    expect(
      checkRemoveMe({ ...form, name: 'Dana Liu', company: 'Ramp', email: 'dana@ramp.com' }).companyOnly,
    ).toBe(false);
  });

  it('hands on the LinkedIn address in the form Orbit matches on', () => {
    const c = checkRemoveMe({
      ...form,
      name: 'Dana Liu',
      linkedinUrl: 'http://www.linkedin.com/in/Dana-Liu/?utm=x',
    });
    expect(c.linkedinClean).toBe('https://www.linkedin.com/in/dana-liu');
  });

  it('uses no dash or exclamation mark in what it says', () => {
    const said = [
      checkRemoveMe(form).blocker,
      checkRemoveMe({ ...form, name: 'Dana Liu' }).blocker,
      checkRemoveMe({ ...form, name: 'Dana Liu', email: 'x', linkedinUrl: 'x' }).blocker,
      ...Object.values(checkRemoveMe({ ...form, name: 'D', email: 'x', linkedinUrl: 'x' }).problems),
    ];
    for (const s of said) expect(s).not.toMatch(/[—–!]/);
  });
});

describe('the remove me page', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    removeMe.mockReset();
    removeMe.mockResolvedValue({ ok: true, value: { message: 'Done. Orbit will not research you.' } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const submit = () => q('remove-me-submit') as HTMLButtonElement;
  const setValue = async (id: string, value: string) => {
    const el = host.querySelector<HTMLInputElement>(`#${id}`)!;
    await act(async () => {
      el.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const leave = async (id: string) => {
    const el = host.querySelector<HTMLInputElement>(`#${id}`)!;
    await act(async () => {
      el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
  };
  const render = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <RemoveMePage />
        </MemoryRouter>,
      );
    });
  };

  it('keeps the button off for a name with a LinkedIn address of "not a url", and says why', async () => {
    await render();
    expect(submit().disabled).toBe(true);
    // nothing typed yet: no scolding
    expect(q('remove-me-blocker')).toBeNull();
    await setValue('rm-name', 'Dana Liu');
    await setValue('rm-li', 'not a url');
    expect(submit().disabled).toBe(true);
    // the note waits until the field is left
    expect(q('rm-li-note')).toBeNull();
    await leave('rm-li');
    expect(q('rm-li-note')?.textContent).toMatch(/not a LinkedIn profile link/);
    expect(q('remove-me-blocker')?.textContent).toBe('Fix the details marked above to continue.');
    await setValue('rm-li', 'linkedin.com/in/dana-liu');
    expect(q('rm-li-note')).toBeNull();
    expect(submit().disabled).toBe(false);
    expect(q('remove-me-blocker')).toBeNull();
  });

  it('keeps the button off for an email of "x"', async () => {
    await render();
    await setValue('rm-name', 'Dana Liu');
    await setValue('rm-email', 'x');
    await leave('rm-email');
    expect(submit().disabled).toBe(true);
    expect(q('rm-email-note')?.textContent).toMatch(/does not look like an email/);
    await setValue('rm-email', 'dana@ramp.com');
    expect(submit().disabled).toBe(false);
  });

  it('explains that a wrong detail matches nobody', async () => {
    await render();
    expect(host.textContent).toContain('a wrong one matches nobody');
  });

  it('takes a company alone, with a note that it is the weakest match', async () => {
    await render();
    await setValue('rm-name', 'Dana Liu');
    await setValue('rm-company', 'Ramp');
    expect(submit().disabled).toBe(false);
    expect(q('remove-me-company-note')?.textContent).toMatch(/weakest match/);
    await setValue('rm-email', 'dana@ramp.com');
    expect(q('remove-me-company-note')).toBeNull();
  });

  it('sends the LinkedIn address cleaned up, and shows the answer', async () => {
    await render();
    await setValue('rm-name', 'Dana Liu');
    await setValue('rm-li', 'http://www.linkedin.com/in/Dana-Liu/?utm=x');
    await act(async () => {
      submit().click();
    });
    expect(removeMe).toHaveBeenCalledTimes(1);
    expect(removeMe).toHaveBeenCalledWith({
      name: 'Dana Liu',
      linkedinUrl: 'https://www.linkedin.com/in/dana-liu',
      email: undefined,
      company: undefined,
    });
    expect(q('remove-me-done')?.textContent).toBe('Done. Orbit will not research you.');
  });

  it('never sends a wrong address', async () => {
    await render();
    await setValue('rm-name', 'Dana Liu');
    await setValue('rm-company', 'Ramp');
    await setValue('rm-email', 'x');
    const f = host.querySelector('form')!;
    await act(async () => {
      f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(removeMe).not.toHaveBeenCalled();
  });
});
