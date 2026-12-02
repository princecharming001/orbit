/**
 * A card button's result in the side panel (plan 42): the same card the chat would draw (a draft to edit and send,
 * the routes to someone, drafts to several), with every button on it working, beside the conversation instead of
 * under it. Approving a send here goes through the same confirmation as in the thread.
 */
import { Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { PageLoading } from '../../pages/lazyPages';
import { NotFound } from '../../ui';
import { useChatEngine } from '../engineContext';
import { partialsNow, subscribePartials } from '../partials';
import type { ResultEnvelope } from '../types';
import { type CardActions, ResultCard } from '../ui/cards/ResultCard';
import { type ToolBlock, threadActions } from '../ui/threadStore';
import {
  loadPanelResult,
  type PanelPending,
  type PanelResult,
  panelPendingNow,
  panelResultNow,
  subscribePanelResult,
} from './results';

export default function ResultPanel() {
  const { id = '' } = useParams();
  const engine = useChatEngine();
  const thread = useMemo(() => threadActions(engine), [engine]);
  // this tab's run at once (finished, or still going); after a reload, the action row the run recorded
  const [result, setResult] = useState<PanelResult | null | undefined>(() => panelResultNow(id));
  const [pending, setPending] = useState<PanelPending | undefined>(() => panelPendingNow(id));
  const [parts, setParts] = useState(() => partialsNow(id));
  useEffect(() => {
    let live = true;
    const sync = () => {
      // a run started again (after it failed) shows as running, not as what it said before
      setResult((cur) => panelResultNow(id) ?? (panelPendingNow(id) ? undefined : cur));
      setPending(panelPendingNow(id));
      setParts(partialsNow(id));
    };
    setResult(panelResultNow(id));
    sync();
    if (!panelResultNow(id) && !panelPendingNow(id))
      void loadPanelResult(id).then((r) => live && setResult(r));
    const offResult = subscribePanelResult(id, sync);
    const offParts = subscribePartials(id, sync);
    return () => {
      live = false;
      offResult();
      offParts();
    };
  }, [id]);
  const [status, setStatus] = useState<ToolBlock['status']>('done');
  const [outcome, setOutcome] = useState<ResultEnvelope>();
  // still running: the same card, drawn from what has come back so far, each person named until theirs is in
  const early = !result && pending ? pendingEnvelope(pending, parts) : undefined;
  if (!result && pending && !early) return <PendingCard tool={pending.toolName} />;
  const shown: PanelResult | null | undefined =
    result ?? (pending && early ? { toolName: pending.toolName, envelope: early } : result);
  if (shown === undefined) return <PageLoading />;
  if (shown === null)
    return (
      <div className="px-5">
        <NotFound
          title="This is no longer here"
          body="It came from a chat that was closed or cleared. Ask again in the chat to bring it back."
          to="/"
          linkLabel="Back to the chat"
        />
      </div>
    );
  const env = shown.envelope;
  const block: ToolBlock = {
    type: 'tool',
    toolUseId: id,
    toolName: shown.toolName,
    status: env.kind === 'needs_confirmation' && status === 'done' ? 'pending' : status,
    envelope: env,
    outcome,
  };
  const actions: CardActions = {
    async approve(toolUseId, edited) {
      // the panel's own card, or a card drawn inside it (a warm-up choice under a person on the routes)
      const own = toolUseId === id;
      const r = await engine.approve(own ? (env.confirmationId ?? toolUseId) : toolUseId, edited);
      if (r.kind === 'error') return r.summary;
      if (own) {
        setStatus('approved');
        setOutcome(r);
      }
      return undefined;
    },
    async cancel(toolUseId) {
      await engine.cancel(env.confirmationId ?? toolUseId);
      setStatus('cancelled');
    },
    send: (text) => thread.send(text),
    runStep: (origin, step) => thread.runStep(origin, step),
    sendDraft: (origin, draftId, edited) => thread.sendDraft(origin, draftId, edited),
  };
  return (
    // the panel is the frame: the card draws flat inside it, no box within a box
    <div
      className="@container px-1 pb-6 [&>*]:!my-0 [&>*]:!border-0 [&>*]:!bg-transparent [&>*]:!shadow-none [&>*]:!px-0 [&>*]:!pt-0 [&>*]:!backdrop-blur-none"
      data-testid="panel-result"
      data-kind={env.kind}
      data-pending={result ? undefined : 'true'}
    >
      <ResultCard block={block} actions={actions} />
    </div>
  );
}

/** A tool still working that has no card to fill in as it goes: a quiet line that says so. */
function PendingCard({ tool }: { tool: string }) {
  return (
    <div
      className="flex items-center gap-2 px-1 py-2 text-[13.5px] text-ink-3"
      data-testid="panel-result"
      data-kind="pending"
      aria-busy="true"
    >
      <Loader2 size={14} className="animate-spin" aria-hidden />
      {/draft/.test(tool) ? 'Writing' : 'Working on it'}
    </div>
  );
}

/**
 * The card a run still going draws: routes to several people (each person named, filled in as their routes come
 * back), drafts being written (each person named), or nothing yet for anything else.
 */
export function pendingEnvelope(
  run: PanelPending,
  parts: { index: number; env: ResultEnvelope }[],
): ResultEnvelope | undefined {
  const names = run.names ?? [];
  const next = run.input.next;
  if (run.toolName === 'find_routes' || (run.toolName === 'add_sourced' && next === 'routes')) {
    const n = Math.max(names.length, ...parts.map((p) => p.index + 1), 1);
    const people = Array.from({ length: n }, (_, i) => {
      const hit = parts.find((p) => p.index === i);
      return hit
        ? ((hit.env.data as { ui?: unknown } | undefined)?.ui ?? hit.env.data)
        : { waiting: names[i] ?? 'Someone' };
    });
    return { kind: 'routes_many', data: { ui: { people }, forModel: {} }, summary: '' };
  }
  if (
    (run.toolName === 'create_drafts' || (run.toolName === 'add_sourced' && next === 'drafts')) &&
    names.length
  )
    return { kind: 'drafts', data: { ui: { drafts: [], waiting: names }, forModel: {} }, summary: '' };
  return undefined;
}
