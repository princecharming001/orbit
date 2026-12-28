import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rememberTier } from '../engine/tier';
import { announceMembershipRequired } from '../integrations/membershipRequired';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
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

  it('leaves the page the Chrome extension connects on', () => {
    at('/extension');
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

describe('a student on the free tier', () => {
  beforeEach(async () => {
    await signInToFakeApi();
    rememberTier({ member: false, freeTier: true });
  });
  afterEach(async () => {
    localStorage.clear();
    await leaveFakeApi();
  });

  it('is not sent to pay by what a page asks for itself', () => {
    at('/map');
    act(() => announceMembershipRequired('/search/read'));
    act(() => announceMembershipRequired('/drafts/compose'));
    act(() => announceMembershipRequired());
    expect(shown()).toBe('somewhere else');
  });

  it('gets the pay step from something they pressed', () => {
    at('/people/p1');
    act(() => host!.click());
    act(() => announceMembershipRequired('/replies/list'));
    expect(shown()).toBe('somewhere else');
    act(() => announceMembershipRequired('/drafts/compose'));
    expect(shown()).toBe('pay step');
  });

  it('is sent as before once the free tier is over', () => {
    rememberTier({ member: false });
    at('/map');
    act(() => announceMembershipRequired('/search/read'));
    expect(shown()).toBe('pay step');
  });
});
