/**
 * The company on a post or a bounty: a dropdown of companies with their logos, the student's own network first and
 * LinkedIn's after a pause. Before anything is typed it opens on the companies they know most people at. The logo in
 * the field is only ever the picked company's, never a guess at half a name; what is typed still counts as it is.
 */
import type { User } from '@orbit/core';
import { type InputHTMLAttributes, useCallback, useEffect, useState } from 'react';
import { suggestCompanies, topCompanies } from '../../data/companies';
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

export function CompanyField({
  user,
  value,
  picked,
  onChange,
  small,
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
  className?: string;
  testId: string;
}) {
  const [top, setTop] = useState<Suggestion[]>();
  useEffect(() => {
    let live = true;
    void topCompanies()
      .catch(() => [])
      .then((t) => live && setTop(t));
    return () => {
      live = false;
    };
  }, []);
  const more = useCallback(
    (q: string, current: () => boolean) => linkedInCompanySuggestions(user, q, current),
    [user.id],
  );
  const known = !!picked && picked === value;
  return (
    <div className={cx('relative', className)}>
      {known && (
        <span className="pointer-events-none absolute left-2.5 top-1/2 z-10 -translate-y-1/2">
          <CompanyLogo name={value} size={small ? 14 : 20} decorative />
        </span>
      )}
      <Suggest
        value={value}
        onChange={(v) => onChange(v)}
        suggest={suggestCompanies}
        more={more}
        initial={top}
        onPick={(o) => {
          onChange(o.value, o.value);
          void keepLinkedInPick(user, o);
        }}
        highlightFirst={false}
        input={small ? (known ? SmallFieldWithLogo : SmallField) : known ? FieldWithLogo : Field}
        placeholder="Company (optional)"
        aria-label="Company, optional"
        maxLength={80}
        data-testid={testId}
      />
    </div>
  );
}
