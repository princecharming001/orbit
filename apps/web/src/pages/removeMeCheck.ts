import { cleanLinkedInUrl, emailProblem, linkedInLinkProblem } from '../data/profileInput';

export type RemoveMeFields = { name: string; linkedinUrl: string; email: string; company: string };

export type RemoveMeCheck = {
  /** What is wrong with each field the person filled in; a field left empty has no entry. */
  problems: { name?: string; linkedinUrl?: string; email?: string };
  /** Whether the request can be sent: a name, no detail that is wrong, and at least one detail to match on. */
  ready: boolean;
  /** The one line saying what stops it, or undefined when it can go. */
  blocker?: string;
  /** The LinkedIn address in the form Orbit matches on (https://www.linkedin.com/in/jane), when it is a good one. */
  linkedinClean?: string;
  /** True when the company is the only detail given, which is the weakest way to be found. */
  companyOnly: boolean;
};

/**
 * Checks the public "remove me" form. Orbit finds a person by exactly the details typed here, so a LinkedIn address or
 * an email that is not one would match nobody and the person would still be researched: those are refused outright
 * rather than saved. A company alone is allowed (a namesake at another company is still safe) but it is the weakest.
 */
export function checkRemoveMe(f: RemoveMeFields): RemoveMeCheck {
  const name = f.name.trim();
  const li = f.linkedinUrl.trim();
  const email = f.email.trim();
  const company = f.company.trim();
  const problems: RemoveMeCheck['problems'] = {};
  if (name && name.length < 2) problems.name = 'Add your full name.';
  if (li) problems.linkedinUrl = linkedInLinkProblem(li);
  if (email) problems.email = emailProblem(email);
  const linkedinClean = li ? cleanLinkedInUrl(li) : undefined;
  const goodEmail = !!email && !problems.email;
  const hasDetail = !!linkedinClean || goodEmail || !!company;
  const wrong = !!(problems.name || problems.linkedinUrl || problems.email);
  let blocker: string | undefined;
  if (name.length < 2) blocker = 'Add your name to continue.';
  else if (wrong) blocker = 'Fix the details marked above to continue.';
  else if (!hasDetail) blocker = 'Add a LinkedIn address, an email or a company to continue.';
  return {
    problems,
    ready: !blocker,
    blocker,
    linkedinClean,
    companyOnly: !!company && !linkedinClean && !goodEmail,
  };
}
