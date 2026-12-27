import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { announceMembershipRequired } from '../integrations/membershipRequired';
import { MembershipRedirect, PAY_STEP_PATH } from './MembershipRedirect';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

function at(path: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <MembershipRedirect />
        <Routes>
          <Route path={PAY_STEP_PATH} element={<div>pay step</div>} />
          <Route path="*" element={<div>somewhere else</div>} />
        </Routes>
      </MemoryRouter>,
    ),
  );
}

const shown = () => host?.textContent;

describe('a paid feature refused for want of a membership', () => {
  it('opens the pay step from anywhere in the app', () => {
    at('/people');
    expect(shown()).toBe('somewhere else');
    act(() => announceMembershipRequired());
    expect(shown()).toBe('pay step');
  });

  it('leaves Settings where it is, so export and delete stay in reach', () => {
    at('/settings/account');
    act(() => announceMembershipRequired());
    expect(shown()).toBe('somewhere else');
  });

  it('leaves the pages that connect an app, which come back after paying', () => {
    at('/connect');
    act(() => announceMembershipRequired());
    expect(shown()).toBe('somewhere else');
  });

  it('takes no other address for one of those', () => {
    at('/connections');
    act(() => announceMembershipRequired());
    expect(shown()).toBe('pay step');
  });

  it('leaves setup to its own steps', () => {
    at('/onboarding/2');
    act(() => announceMembershipRequired());
    expect(shown()).toBe('somewhere else');
  });
});
