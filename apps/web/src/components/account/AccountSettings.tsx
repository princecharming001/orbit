import { useLiveQuery } from 'dexie-react-hooks';
import { type ReactNode, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../../db/schema';
import { deleteAccount, exportAccount, signOutHere } from '../../engine/accountMode';
import { type MembershipState, membershipStatus } from '../../engine/membership';
import { planPrice } from '../../engine/membershipPlans';
import { outreachSettings, setPostalAddress } from '../../engine/outreach';
import {
  acceptResumeProposal,
  describeResumeProfile,
  dismissResumeProposal,
  resumeProposal,
} from '../../engine/resume';
import { setUsageOn, usageAvailable, usageOn } from '../../lib/analytics';
import { useAccount } from '../../state/account';
import { useSession } from '../../state/session';
import { Button, Input, Modal, Spinner, Switch, Textarea, useToast, useWorking } from '../../ui';
import { TextAction } from '../settings/Connector';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsStack } from '../settings/kit';

function download(json: string, name: string) {
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

/** The postal address commercial email carries (kept in this browser, so it works with any account). */
function PostalAddressCard({ userId, initial }: { userId: string; initial?: string }) {
  const [postal, setPostal] = useState(initial ?? '');
  return (
    <SettingsCard title="Postal address" description="Added to sales email, as the law asks.">
      <div className="py-3">
        <label htmlFor="settings-postal" className="sr-only">
          Postal address
        </label>
        <Textarea
          id="settings-postal"
          rows={2}
          value={postal}
          onChange={(e) => setPostal(e.target.value)}
          onBlur={() => setPostalAddress(userId, postal)}
          placeholder="123 College Ave, Ithaca, NY 14850"
          data-testid="settings-postal"
        />
      </div>
    </SettingsCard>
  );
}

/**
 * Settings, Account, signed in to an Orbit account: who is signed in with Sign out, Download my data and
 * a quiet Delete account in one list, then the postal address. Delete account asks in a dialog (type DELETE) first.
 * `more` is anything the page adds below; `policy` its policy line.
 */
export function AccountSection({ more, policy }: { more?: ReactNode; policy?: ReactNode } = {}) {
  const account = useAccount();
  const { signOut } = useSession();
  const nav = useNavigate();
  const toast = useToast();
  const [signingOut, setSigningOut] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [plan, setPlan] = useState<MembershipState['plan']>();
  useEffect(() => {
    let live = true;
    void membershipStatus().then((s) => {
      if (live) setPlan(s.plan);
    });
    return () => {
      live = false;
    };
  }, []);
  const doExport = async () => {
    setBusy('export');
    setError(undefined);
    try {
      const r = await exportAccount();
      if (!r.ok) setError(r.message);
      else {
        download(r.json, `orbit-account-${new Date().toISOString().slice(0, 10)}.json`);
        toast.push({ text: 'Export downloaded.', tone: 'good' });
      }
    } finally {
      setBusy(undefined);
    }
  };
  const doDelete = async () => {
    setBusy('delete');
    setError(undefined);
    try {
      const r = await deleteAccount();
      if (!r.ok) {
        setError(r.message);
        return;
      }
      await signOut();
      nav('/');
    } finally {
      setBusy(undefined);
    }
  };
  const closeDelete = () => {
    setDeleting(false);
    setConfirmText('');
  };
  return (
    <div data-testid="settings-account">
      <SettingsHeader title="Account" />
      <SettingsStack className="-mt-4 space-y-6!">
        <SettingsCard>
          <SettingsRow
            label={<span data-testid="settings-account-email">{account.user?.email}</span>}
            control={
              <TextAction
                disabled={signingOut}
                onClick={async () => {
                  setSigningOut(true);
                  try {
                    await signOutHere();
                    toast.push({ text: 'Signed out. Orbit stopped syncing on this device.' });
                  } finally {
                    setSigningOut(false);
                  }
                }}
                testId="settings-sign-out"
              >
                {signingOut ? 'Signing out…' : 'Sign out'}
              </TextAction>
            }
          />
          {plan ? (
            <SettingsRow
              label={<span data-testid="settings-plan">{planPrice(plan)}</span>}
              control={
                plan.manageUrl ? (
                  <a
                    href={plan.manageUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[13px] font-medium text-ink hover:underline"
                    data-testid="settings-plan-manage"
                  >
                    Change or cancel
                  </a>
                ) : undefined
              }
            />
          ) : null}
          <SettingsRow
            label={
              <TextAction onClick={doExport} disabled={!!busy} testId="settings-account-export">
                {busy === 'export' ? 'Gathering your data…' : 'Download my data'}
              </TextAction>
            }
          />
          <UsageRow />
          <div id="danger-zone">
            <SettingsRow
              label={
                <TextAction tone="bad" onClick={() => setDeleting(true)} testId="settings-delete-open">
                  Delete account
                </TextAction>
              }
            />
          </div>
        </SettingsCard>
        <PostalAddress />
        {more}
        {error && !deleting ? (
          <p className="text-[13px] text-bad" role="alert">
            {error}
          </p>
        ) : null}
        {policy}
      </SettingsStack>
      <Modal open={deleting} onClose={closeDelete} title="Delete your account?" width={440}>
        <form
          className="space-y-4 text-[13.5px] text-ink-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (confirmText === 'DELETE' && !busy) void doDelete();
          }}
          data-testid="settings-delete-dialog"
        >
          <p>
            It removes everything Orbit keeps for you and unlinks Gmail and LinkedIn, and it cannot be undone.
          </p>
          {plan ? (
            <p data-testid="settings-delete-plan">
              It does not stop your payments.{' '}
              {plan.manageUrl ? (
                <a
                  href={plan.manageUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-ink underline"
                >
                  Cancel your plan first
                </a>
              ) : (
                'Cancel your plan first'
              )}
              .
            </p>
          ) : null}
          <div>
            <label htmlFor="settings-delete-confirm" className="text-[12.5px] text-ink-3">
              Type DELETE to confirm
            </label>
            <Input
              id="settings-delete-confirm"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder="DELETE"
              autoComplete="off"
              className="mt-1"
              data-testid="settings-delete-confirm"
            />
          </div>
          {error && (
            <p className="text-[13px] text-bad" role="alert">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={closeDelete}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="danger"
              disabled={confirmText !== 'DELETE' || !!busy}
              data-testid="settings-delete-account"
            >
              {busy === 'delete' ? <Spinner /> : null} Delete
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

/** The switch for counting how Orbit is used. Not shown in a build that counts nothing, or where the browser says no. */
function UsageRow() {
  const [on, setOn] = useState(usageOn);
  if (!usageAvailable()) return null;
  return (
    <SettingsRow
      label="Count which features I use"
      description="Never what you write, or who to. In this browser."
      control={
        <Switch
          checked={on}
          onChange={(next) => {
            setUsageOn(next);
            setOn(next);
          }}
          label="Count which features I use"
          data-testid="settings-usage"
        />
      }
    />
  );
}

/**
 * The postal address on the account's page, saved in this browser. The law asks for it on commercial email only,
 * which is a first email under a sales goal (the server holds one back without it): shown to a student with a sales
 * goal, and to one who already gave an address so they can change it, and to no one else.
 */
export function PostalAddress() {
  const { user } = useSession();
  const settings = useLiveQuery(() => (user ? outreachSettings(user.id) : undefined), [user?.id]);
  const sells = useLiveQuery(
    async () =>
      user
        ? (await db.userGoals
            .where('userId')
            .equals(user.id)
            .filter((g) => g.kind === 'sales')
            .count()) > 0
        : false,
    [user?.id],
  );
  if (!user || !settings || sells === undefined) return null;
  if (!sells && !settings.postalAddress) return null;
  return <PostalAddressCard userId={user.id} initial={settings.postalAddress} />;
}

/**
 * Your resume names a school, majors or a graduation year your profile does not: use them, or say no. One row under
 * the resume on Profile. Orbit never changes the profile on its own, and never offers an employer as the school.
 */
export function ResumeProfileOffer({ userId }: { userId: string }) {
  const toast = useToast();
  const working = useWorking();
  const offer = useLiveQuery(async () => {
    // read again whenever the resume, the profile or the offer changes
    await Promise.all([db.kv.get(`resumeProfile:${userId}`), db.users.get(userId)]);
    return (await resumeProposal(userId)) ?? null;
  }, [userId]);
  if (!offer) return null;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3.5"
      data-testid="resume-profile-offer"
    >
      <p className="min-w-0 flex-1 text-[13.5px] text-ink-2">
        Your resume says {describeResumeProfile(offer)}. Use that in your profile?
      </p>
      <div className="flex shrink-0 gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void dismissResumeProposal(userId)}
          data-testid="resume-profile-dismiss"
        >
          Keep my profile
        </Button>
        <Button
          size="sm"
          variant="primary"
          loading={working.isBusy('accept')}
          onClick={() =>
            working.run('accept', 'Updating your profile…', async () => {
              await acceptResumeProposal(userId);
              toast.push({ text: 'Profile updated from your resume.', tone: 'good' });
            })
          }
          data-testid="resume-profile-accept"
        >
          Use it
        </Button>
      </div>
    </div>
  );
}
