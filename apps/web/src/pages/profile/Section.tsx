import type { ReactNode } from 'react';

/** One part of the Profile page: every part has the same title, the same space above, and the same left edge. */
export function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mt-[68px]">
      <div className="mb-[22px] flex items-baseline justify-between gap-3">
        <h2 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}
