/**
 * The company on a post or a bounty: a dropdown of companies with their logos, the student's own network first and
 * LinkedIn's after a pause. Before anything is typed it opens on the companies they know most people at; schools come
 * up once typed. The logo in the field is only ever the picked company's, never a guess at half a name; what is typed
 * still counts as it is.
 */
import type { User } from '@orbit/core';
import { type InputHTMLAttributes, useCallback, useEffect, useState } from 'react';
import { placeKey, suggestCompanies, topCompanies } from '../../data/companies';
import { cx, Input } from '../../ui';
import { Suggest, type Suggestion } from '../../ui/Suggest';
import { keepLinkedInPick, linkedInCompanySuggestions } from '../CompanyChooser';
import { CompanyLogo } from '../CompanyLogo';

const Field = (p: InputHTMLAttributes<HTMLInputElement>) => <Input {...p} />;
const FieldWithLogo = (p: InputHTMLAttributes<HTMLInputElement>) => <Input {...p} className="pl-10" />;
const SmallField = (p: InputHTMLAttributes<HTMLInputElement>) => <Input {...p} className="h-8 text-[13px]" />;
const SmallFieldWithLogo = (p: InputHTMLAttributes<HTMLInputElement>) => (
  <Input {...p} className="h-8 pl-8 text-[13px]" />
);

/** On a card's own row, with no box around it: the row's label names it. */
const BareField = ({ className: _, ...p }: InputHTMLAttributes<HTMLInputElement>) => (
  <input
    {...p}
    className="block h-12 w-full border-0 bg-transparent p-0 text-[14px] text-ink outline-none placeholder:text-ink-3 pointer-coarse:text-[16px]"
  />
);

/** A school is one row here, however people write it. */
const suggest = (q: string) => suggestCompanies(q, [], 8, true);

export function CompanyField({
  user,
  value,
  picked,
  onChange,
  small,
  bare,
  className,
  testId,
}: {
  user: User;
  value: string;
  /** the company chosen from the list; anything typed over it clears it */
  picked?: string;
  onChange: (value: string, picked?: string) => void;
  /** the 32px field in a composer's bottom row */
  small?: boolean;
  /** no box, and no logo of its own: the card shows the picked company's */
  bare?: boolean;
  className?: string;
  testId: string;
}) {
  const [top, setTop] = useState<Suggestion[]>();
  // asked again each time the field is entered: the people may still have been arriving when it first showed
  const loadTop = useCallback(() => {
    void topCompanies()
      .catch(() => [])
      .then(setTop);
  }, []);
  useEffect(loadTop, [loadTop]);
  const more = useCallback(
    async (q: string, current: () => boolean) => {
      const found = await linkedInCompanySuggestions(user, q, current);
      // LinkedIn's own row for a place already in the list says nothing new here
      const have = new Set((await suggest(q)).map((s) => placeKey(s.value)));
      return found.filter((s) => !have.has(placeKey(s.value)));
    },
    [user.id],
  );
  const known = !!picked && picked === value;
  return (
    <div className={cx('relative', className)} onFocusCapture={loadTop}>
      {known && !bare && (
        <span className="pointer-events-none absolute left-2.5 top-1/2 z-10 -translate-y-1/2">
          <CompanyLogo name={value} size={small ? 14 : 20} decorative />
        </span>
      )}
      <Suggest
        value={value}
        onChange={(v) => onChange(v)}
        suggest={suggest}
        more={more}
        initial={top}
        onPick={(o) => {
          onChange(o.value, o.value);
          void keepLinkedInPick(user, o);
        }}
        highlightFirst={false}
        input={
          bare ? BareField : small ? (known ? SmallFieldWithLogo : SmallField) : known ? FieldWithLogo : Field
        }
        placeholder={bare ? 'Optional' : 'Company (optional)'}
        aria-label="Company, optional"
        maxLength={80}
        data-testid={testId}
      />
    </div>
  );
}
