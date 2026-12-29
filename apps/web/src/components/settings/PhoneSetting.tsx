/**
 * Settings, Profile: the phone number Orbit texts when the first import is done (plan 40), and the two ways to hear
 * about it. The number saves when it is whole and the field is left; removing every digit removes it. The text and
 * the email are sent by the Orbit account's server, so without an account the row is not shown: no number is taken
 * that nothing could be sent to.
 */
import { countryForTimeZone, type EmailChoice, type User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { db } from '../../db/schema';
import { type Contact, loadContact, saveContact } from '../../engine/notify';
import { setBountyEmails, setEmails, setFriendsEmails } from '../../engine/settings';
import { useAccount } from '../../state/account';
import { Label, Select, Switch } from '../../ui';
import { PhoneField, type PhoneValue } from '../PhoneField';

export function PhoneSetting({ user }: { user: Pick<User, 'id' | 'email' | 'timezone'> }) {
  const account = useAccount();
  const signedIn = account.signedIn && account.user?.id === user.id;
  const [contact, setContact] = useState<Contact>();
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState<string>();
  const settings = useLiveQuery(() => db.settings.get(user.id), [user.id]);
  useEffect(() => {
    let live = true;
    void loadContact(user).then((c) => live && setContact(c));
    return () => {
      live = false;
    };
  }, [user.id]);

  const save = async (patch: Parameters<typeof saveContact>[1]) => {
    setState('saving');
    setError(undefined);
    const r = await saveContact(user, patch);
    if (r.ok) {
      setContact(r.contact);
      setState('saved');
    } else {
      setError(r.message);
      setState('error');
    }
  };

  // the switch turns on the press; a save that did not go puts it back
  const saveBountyEmails = async (on: boolean) => {
    setError(undefined);
    if (await setBountyEmails(user.id, on)) return setState('saved');
    await db.settings.update(user.id, { bountyEmails: !on });
    setError('That did not save. Try again.');
    setState('error');
  };

  const saveFriendsEmails = async (on: boolean) => {
    setError(undefined);
    if (await setFriendsEmails(user.id, on)) return setState('saved');
    await db.settings.update(user.id, { friendsEmails: !on });
    setError('That did not save. Try again.');
    setState('error');
  };

  const saveEmails = async (emails: EmailChoice) => {
    setError(undefined);
    const before = settings?.emails;
    if (await setEmails(user.id, emails)) return setState('saved');
    await db.settings.update(user.id, { emails: before });
    setError('That did not save. Try again.');
    setState('error');
  };

  // a whole new number saves when the field is left; an emptied field removes the saved one
  const onLeave = (v: PhoneValue) => {
    if (!contact) return;
    if (v.valid && v.e164 && v.e164 !== contact.phone)
      void save({ phone: v.e164, country: v.country, smsOn: true });
    else if (v.empty && contact.phone) void save({ phone: null, smsOn: false });
  };

  const hasPhone = !!contact?.phone;
  // the text and the email are sent by the Orbit account's server: in a browser-only Orbit there is nothing to set,
  // so the row is not there at all (a line about something that does nothing is noise)
  if (!signedIn) return null;
  return (
    <div className="@[40rem]:col-span-2" data-testid="settings-phone">
      <Label htmlFor="profile-phone">Phone</Label>
      {contact ? (
        <>
          <div>
            <PhoneField
              id="profile-phone"
              label="Phone"
              variant="line"
              value={{ e164: contact.phone, country: contact.country }}
              defaultCountry={countryForTimeZone(user.timezone) ?? 'US'}
              onBlur={onLeave}
            />
          </div>
          <div className="mt-5" data-testid="settings-emails">
            <Label htmlFor="profile-emails">Emails from Orbit</Label>
            <Select
              id="profile-emails"
              value={settings?.emails ?? 'all'}
              onChange={(e) => void saveEmails(e.target.value as EmailChoice)}
              className="w-full"
            >
              <option value="all">When it’s worth it</option>
              <option value="people">Only when a person is waiting</option>
              <option value="none">Never</option>
            </Select>
          </div>
          <div className="mt-3 flex flex-col gap-2 text-[13px]">
            {settings?.emails !== 'none' && (
              <>
                <label className="flex items-center gap-2.5">
                  <Switch
                    checked={contact.emailOn}
                    label="Email me when Orbit is ready"
                    onChange={(on) => void save({ emailOn: on })}
                    data-testid="settings-phone-email-on"
                  />
                  <span className="text-ink-2">
                    Email me when Orbit is ready{contact.email ? ` at ${contact.email}` : ''}
                  </span>
                </label>
                <label className="flex items-center gap-2.5">
                  <Switch
                    checked={settings?.bountyEmails !== false}
                    label="Email me about bounty chats"
                    onChange={(on) => void saveBountyEmails(on)}
                    data-testid="settings-bounty-emails"
                  />
                  <span className="text-ink-2">Email me about bounty chats</span>
                </label>
                <label className="flex items-center gap-2.5">
                  <Switch
                    checked={settings?.friendsEmails !== false}
                    label="Email me about inviting friends"
                    onChange={(on) => void saveFriendsEmails(on)}
                    data-testid="settings-friends-emails"
                  />
                  <span className="text-ink-2">Email me about inviting friends</span>
                </label>
              </>
            )}
            <label className="flex items-center gap-2.5">
              <Switch
                checked={hasPhone && contact.smsOn}
                disabled={!hasPhone}
                label="Text me when Orbit is ready"
                onChange={(on) => void save({ smsOn: on })}
                data-testid="settings-phone-sms-on"
              />
              <span className={hasPhone ? 'text-ink-2' : 'text-ink-3'}>
                Text me when Orbit is ready
                {hasPhone ? '' : <span className="text-ink-3"> · add a number above first</span>}
              </span>
            </label>
          </div>
          <p
            className="mt-2 min-h-[18px] text-[12px] text-ink-3"
            aria-live="polite"
            data-testid="settings-phone-state"
          >
            {state === 'saving' ? (
              'Saving…'
            ) : state === 'saved' ? (
              'Saved'
            ) : state === 'error' ? (
              <span className="text-bad">{error}</span>
            ) : null}
          </p>
        </>
      ) : (
        <div className="h-10" aria-busy />
      )}
    </div>
  );
}
