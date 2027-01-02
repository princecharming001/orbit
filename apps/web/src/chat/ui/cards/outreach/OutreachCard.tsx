/**
 * /email and /linkedin, from who was found to who wrote back, in one card (docs/plan/47-outreach-commands.md §0.3).
 * Where it stands comes from the outreach itself, never from the card, so a chat opened again a week later shows the
 * step it is on. Nothing is saved before "Choose who gets what", and nothing goes before Send.
 */
import { useEffect, useMemo, useState } from 'react';
import { changePicked, lookUpAddresses, startOutreach } from '../../../../engine/outreachBatch';
import type { OutreachPerson } from '../../../../engine/outreachFind';
import { defaultGroupBy, groupsNeeding, suggestGroups } from '../../../../engine/outreachGroups';
import { groupsFromMessage } from '../../../../engine/outreachSplit';
import { useSession } from '../../../../state/session';
import { Button, ButtonLink } from '../../../../ui';
import type { OutreachData } from '../../../tools/outreach';
import type { ToolBlock } from '../../threadStore';
import { GroupsStep } from './GroupsStep';
import { PeopleStep } from './PeopleStep';
import { Foot, Shell, type StepName } from './parts';
import { RepliesStep } from './RepliesStep';
import { SamplesStep, sampledGroups } from './SamplesStep';
import { SendStep } from './SendStep';
import { membersOf, type OutreachView, useOutreach } from './useOutreach';
import { sendKey, useJob } from './work';

type At = StepName | 'replies';

/** The step an outreach is on, from what is done. */
export function stepOf(view: OutreachView | null): At {
  if (!view) return 'people';
  for (const s of view.standing.values()) if (WENT.has(s)) return 'replies';
  return nextOf(view);
}

const WENT = new Set(['sent', 'requested', 'replied']);

/** The step that has to be done next for whoever nothing went to yet. */
export function nextOf(view: OutreachView): StepName {
  if (groupsNeeding(view.batch).length) return 'groups';
  const read = sampledGroups(view).filter((g) =>
    membersOf(view, g.id).some((p) => !WENT.has(view.standing.get(p.id) ?? '')),
  );
  if (read.every((g) => g.sample?.approvedAt))
    // all of it is the student's own: they say when it is ready
    return read.length || view.drafts.size ? 'send' : 'groups';
  return read.some((g) => g.sample) ? 'samples' : 'groups';
}

/** The steps whose names open them from anywhere: what their own button on the step before would do, never more. */
export function reachOf(view: OutreachView | null): ReadonlySet<StepName> {
  const out = new Set<StepName>(['people']);
  if (!view) return out;
  out.add('groups');
  if (groupsNeeding(view.batch).length) return out;
  if (sampledGroups(view).some((g) => membersOf(view, g.id).length)) out.add('samples');
  if (nextOf(view) === 'send') out.add('send');
  return out;
}

/** "Seed investors in New York": who this is to, for the end of the replies' line. */
function aboutOf(query: string): string {
  const t = query.trim().replace(/^\d+\s+/, '');
  const short = t.length > 34 ? `${t.slice(0, 33).trimEnd()}…` : t;
  return short && short[0]!.toUpperCase() + short.slice(1);
}

export function OutreachCard({
  data,
  block,
  send,
}: {
  data: OutreachData;
  block: ToolBlock;
  send: (text: string) => Promise<void> | void;
}) {
  const { user, userId } = useSession();
  const view = useOutreach(userId ?? '', block.toolUseId);
  const job = useJob(view ? sendKey(view.batch.id) : '');
  const [at, setAt] = useState<At>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const batchId = view?.batch.id;
  // addresses still missing are looked up while the student chooses who gets what
  useEffect(() => {
    if (user && batchId) void lookUpAddresses(user, batchId).catch(() => undefined);
  }, [user, batchId]);
  const start = useMemo(() => {
    const inIt = view && new Set(view.batch.personIds);
    return new Set(data.people.filter((p) => (inIt ? rowsPerson(p, view, inIt) : p.picked)).map((p) => p.id));
  }, [data, view]);

  if (data.blocked)
    return (
      <Shell at="people">
        <div className="border-t border-line-2">
          <Foot note={data.blocked.error}>
            {!data.ask.pasted && (
              <Button variant="ghost" onClick={() => void send(data.ask.turn)}>
                Try again
              </Button>
            )}
            <ButtonLink variant="primary" to={data.blocked.fix.to}>
              {data.blocked.fix.label}
            </ButtonLink>
          </Foot>
        </div>
      </Shell>
    );
  if (!data.people.length)
    return (
      <Shell at="people">
        <div className="border-t border-line-2">
          <Foot note={data.notes[0] ?? 'No one matched. Try other words.'} />
        </div>
      </Shell>
    );
  if (!user || view === undefined) return null;

  const reach = reachOf(view);
  const choose = async (picked: OutreachPerson[]) => {
    setBusy(true);
    setError(undefined);
    try {
      if (view) {
        const r = await changePicked(user, view.batch.id, picked);
        if (!r.ok) return setError(r.error);
      } else {
        const { ask } = data;
        const named = ask.message ? await groupsFromMessage(user, ask.message, picked) : undefined;
        const by = defaultGroupBy(ask.channel);
        const r = await startOutreach(
          user,
          {
            channel: ask.channel,
            purpose: ask.purpose,
            title: ask.title,
            query: ask.query,
            count: ask.count,
            sourceActionId: block.toolUseId,
            ...(named ? { by: 'own' as const } : { by }),
          },
          picked,
          named?.map((g) => (g.say ? { ...g, say: g.say[0]!.toUpperCase() + g.say.slice(1) } : g)) ??
            suggestGroups(picked, by),
        );
        if (!r.ok) return setError(r.error);
      }
      setAt('groups');
    } catch {
      setError('That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  // while it sends, the list ticks off where the press was; the replies come after
  const step: At = job?.running ? 'send' : (at ?? stepOf(view));
  if (!view || step === 'people')
    return (
      <PeopleStep
        key={batchId ?? 'new'}
        data={data}
        start={start}
        busy={busy}
        error={error}
        onNext={(p) => void choose(p)}
        onStep={setAt}
        reach={reach}
      />
    );
  if (step === 'groups')
    return (
      <GroupsStep
        view={view}
        reach={reach}
        onStep={setAt}
        onNext={() => setAt(sampledGroups(view).length ? 'samples' : 'send')}
      />
    );
  if (step === 'samples' && sampledGroups(view).some((g) => membersOf(view, g.id).length))
    return <SamplesStep view={view} reach={reach} onStep={setAt} onNext={() => setAt('send')} />;
  if (step === 'replies')
    return <RepliesStep view={view} about={aboutOf(data.ask.query)} onMore={() => setAt(nextOf(view))} />;
  return <SendStep view={view} onStep={setAt} onSent={() => setAt('replies')} />;
}

/** Whether a found person is in the outreach already: by who they became, or by their name when they were new. */
function rowsPerson(p: OutreachPerson, view: OutreachView, inIt: ReadonlySet<string>): boolean {
  if (p.personId) return inIt.has(p.personId);
  const email = p.email?.toLowerCase();
  return [...view.people.values()].some(
    (x) => (!!email && x.primaryEmail?.toLowerCase() === email) || x.displayName === p.name,
  );
}
