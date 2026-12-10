/**
 * Settings, AI: what Orbit's AI has used this month, the student's own key (Claude, OpenAI, Gemini or any
 * OpenAI-compatible service), and the monthly limit Orbit keeps to on that key. The key stays on this device, in the
 * local prefs, like every other key Orbit holds.
 */
import { AlertCircle, Check, ChevronDown, ExternalLink, Eye, EyeOff, Plug } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { AppMark } from '../../components/IntegrationRow';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsStack } from '../../components/settings/kit';
import { type LlmFailureReason, saveAndTestKey, testApiKey } from '../../integrations/anthropic';
import { currentAccessToken } from '../../integrations/orbitApi';
import {
  type AiProvider,
  keyRejected,
  type LocalPrefs,
  monthsLlmUsage,
  NO_KEY,
  ownKey,
  readPrefs,
  savedAiKey,
  subscribePrefs,
  writePrefs,
} from '../../integrations/prefs';
import { baseUrlProblem, PROVIDER_ORDER, PROVIDERS, providerModel } from '../../integrations/providers';
import { fetchSharedUsage, type SharedUsage, sharedClaudeUrl } from '../../integrations/shared-claude';
import { Button, cx, Input, Skeleton, Spinner } from '../../ui';

/** "1.2M", "950K", "800": a token count in a few characters. */
export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1))}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(Math.round(n));
}

/** The stops on the monthly limit slider; the last one is no limit. */
export const MONTHLY_STEPS: (number | undefined)[] = [
  500_000,
  1_000_000,
  2_000_000,
  5_000_000,
  10_000_000,
  20_000_000,
  50_000_000,
  100_000_000,
  undefined,
];

/** The slider position for a stored limit: the nearest stop, or the end for none. */
export function monthlyStepIndex(cap: number | undefined): number {
  if (!cap) return MONTHLY_STEPS.length - 1;
  let best = 0;
  for (let i = 0; i < MONTHLY_STEPS.length - 1; i++)
    if (Math.abs(MONTHLY_STEPS[i]! - cap) < Math.abs(MONTHLY_STEPS[best]! - cap)) best = i;
  return best;
}

const resetDay = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });

/** The first of next month on this device, said as a date. */
function nextMonthOnDevice(now = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
  });
}

export function AiSettings() {
  const [prefs, setPrefs] = useState<LocalPrefs>(readPrefs);
  useEffect(() => subscribePrefs(setPrefs), []);
  return (
    <div data-testid="settings-ai">
      <SettingsHeader
        title="AI"
        description="Orbit uses AI to chat with you and write your drafts. See what you've used, or bring your own key."
      />
      <SettingsStack>
        <UsageSection prefs={prefs} />
        <KeySection prefs={prefs} />
        <MonthlyLimitSection prefs={prefs} />
      </SettingsStack>
    </div>
  );
}

/** A thin bar with what it measures on the left and how far along on the right. */
function Meter({
  label,
  value,
  pct,
  note,
  testId,
}: {
  label: string;
  value: string;
  /** 0 to 100, or undefined for a count with nothing to measure it against */
  pct?: number;
  note?: string;
  testId?: string;
}) {
  const p = pct === undefined ? undefined : Math.max(0, Math.min(100, pct));
  return (
    <div className="py-3.5" data-testid={testId}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[14px] text-ink">{label}</span>
        <span
          className="text-[14px] font-medium tabular-nums text-ink"
          data-testid={testId && `${testId}-value`}
        >
          {value}
        </span>
      </div>
      {p !== undefined && (
        <div
          className="mt-2 h-2 w-full overflow-hidden rounded-full bg-canvas-2"
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(p)}
        >
          <div
            className={cx(
              'h-full rounded-full transition-[width] duration-500',
              p >= 100 ? 'bg-bad' : p >= 80 ? 'bg-warn' : 'bg-accent',
            )}
            style={{ width: `${Math.max(p, p > 0 ? 2 : 0)}%` }}
          />
        </div>
      )}
      {note && <p className="mt-1.5 text-[12.5px] text-ink-3">{note}</p>}
    </div>
  );
}

function UsageSection({ prefs }: { prefs: LocalPrefs }) {
  const own = ownKey(prefs);
  const included = !!sharedClaudeUrl();
  const month = monthsLlmUsage(prefs);
  const [usage, setUsage] = useState<SharedUsage | null>();
  useEffect(() => {
    if (own || !included) return;
    const ctl = new AbortController();
    void fetchSharedUsage(currentAccessToken(), ctl.signal).then((u) => {
      if (!ctl.signal.aborted) setUsage(u ?? null);
    });
    return () => ctl.abort();
  }, [own, included]);

  if (own) {
    const cap = prefs.ownKeyMonthlyTokens;
    const name = PROVIDERS[savedAiKey(prefs)!.provider].name;
    return (
      <SettingsCard title="This month" data-testid="ai-usage">
        <Meter
          label={`Your ${name === 'Other' ? '' : `${name} `}key`}
          value={
            cap
              ? `${fmtTokens(month.own.tokens)} of ${fmtTokens(cap)}`
              : `${fmtTokens(month.own.tokens)} tokens`
          }
          pct={cap ? (month.own.tokens / cap) * 100 : undefined}
          note={`${month.own.requests} ${month.own.requests === 1 ? 'request' : 'requests'} on this device. Resets ${nextMonthOnDevice()}.`}
          testId="ai-usage-own"
        />
      </SettingsCard>
    );
  }
  if (!included)
    return (
      <SettingsCard title="This month" data-testid="ai-usage">
        <p className="py-3.5 text-[13.5px] text-ink-3" data-testid="ai-usage-none">
          This copy of Orbit has no AI included. Add your own key below to turn it on.
        </p>
      </SettingsCard>
    );
  return (
    <SettingsCard
      title="This month"
      description="Orbit includes AI with your account, up to a daily and a monthly amount."
      data-testid="ai-usage"
    >
      {usage === undefined ? (
        <div className="py-3.5" data-testid="ai-usage-loading">
          <Skeleton className="h-4 w-40 rounded" />
          <Skeleton className="mt-3 h-2 w-full rounded-full" />
        </div>
      ) : usage ? (
        <>
          {usage.month && (
            <Meter
              label="Included AI this month"
              value={`${Math.round((usage.month.spentUsd / usage.month.capUsd) * 100)}% used`}
              pct={(usage.month.spentUsd / usage.month.capUsd) * 100}
              note={`Resets ${resetDay(usage.month.resetsAt)}.`}
              testId="ai-usage-month"
            />
          )}
          <Meter
            label="Today"
            value={`${Math.round((usage.day.spentUsd / usage.day.capUsd) * 100)}% used`}
            pct={(usage.day.spentUsd / usage.day.capUsd) * 100}
            note={usage.month ? undefined : 'Resets every day. Sign in to see your monthly amount.'}
            testId="ai-usage-day"
          />
        </>
      ) : (
        <Meter
          label="Requests this month"
          value={String(month.shared.requests)}
          note="On this device. Orbit couldn't load your allowance just now, so this is the count it keeps here."
          testId="ai-usage-local"
        />
      )}
    </SettingsCard>
  );
}

type Result = { ok: boolean; text: string };

/** What a failed save or test says, in plain words. */
export function failureText(
  provider: AiProvider,
  r: { rejected?: boolean; kept?: boolean; reason?: LlmFailureReason; error?: string },
): string {
  const { maker } = PROVIDERS[provider];
  const who = provider === 'compatible' ? 'that service' : maker;
  if (r.rejected) return `Didn't work. ${who} didn't accept this key, so it wasn't saved.`;
  if (r.reason === 'network')
    return `Didn't work. Your browser couldn't reach ${who}. If you're online, ${provider === 'anthropic' ? 'try again in a minute' : 'it may not accept requests from web pages, so Orbit can only use it from a server'}.`;
  if (r.reason === 'rate_limit')
    return `Didn't work just now. ${who} is limiting requests on this key. Try again shortly.`;
  return `Didn't work. ${r.error ?? `${who} did not answer.`}${r.kept ? ' The key is saved, so you can test it again.' : ''}`;
}

function ProviderTiles({ value, onChange }: { value: AiProvider; onChange: (p: AiProvider) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2 @[34rem]:grid-cols-4" role="radiogroup" aria-label="AI provider">
      {PROVIDER_ORDER.map((id) => {
        const p = PROVIDERS[id];
        const on = id === value;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(id)}
            className={cx(
              'flex min-w-0 items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25',
              on
                ? 'border-ink bg-canvas shadow-[0_0_0_1px_var(--color-ink)]'
                : 'border-line hover:border-ink-3',
            )}
            data-testid={`ai-provider-${id}`}
          >
            <AppMark logo={p.logo}>
              {id === 'compatible' ? <Plug size={15} strokeWidth={1.75} /> : p.name[0]}
            </AppMark>
            <span className="min-w-0">
              <span className={cx('block truncate text-[14px]', on ? 'font-medium text-ink' : 'text-ink-2')}>
                {p.name}
              </span>
              <span className="block truncate text-[12px] text-ink-3">
                {id === 'compatible' ? 'OpenAI-compatible' : p.maker}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function KeySection({ prefs }: { prefs: LocalPrefs }) {
  const saved = savedAiKey(prefs);
  const rejected = keyRejected(prefs);
  const [provider, setProvider] = useState<AiProvider>(saved?.provider ?? 'anthropic');
  const [key, setKey] = useState('');
  const [show, setShow] = useState(false);
  const [baseUrl, setBaseUrl] = useState(saved?.provider === 'compatible' ? (saved.baseUrl ?? '') : '');
  const [model, setModel] = useState(saved?.provider === provider ? (saved.model ?? '') : '');
  const [busy, setBusy] = useState<'save' | 'test'>();
  const [result, setResult] = useState<Result>();
  const keyId = useId();
  const urlId = useId();
  const modelId = useId();
  const info = PROVIDERS[provider];
  const savedHere = saved?.provider === provider;
  const pick = (p: AiProvider) => {
    setProvider(p);
    setResult(undefined);
    setModel(saved?.provider === p ? (saved.model ?? '') : '');
    if (p === 'compatible' && saved?.provider === 'compatible') setBaseUrl(saved.baseUrl ?? '');
  };
  const urlProblem = provider === 'compatible' ? baseUrlProblem(baseUrl) : undefined;
  const modelMissing = provider === 'compatible' && !model.trim();

  const save = async () => {
    const value = key.trim();
    if (!value) return;
    if (/\s/.test(value)) {
      setResult({
        ok: false,
        text: 'That key has a space in it. Paste it again, without spaces. Nothing was saved.',
      });
      return;
    }
    if (urlProblem || modelMissing) {
      setResult({ ok: false, text: urlProblem ?? 'Add the model to use.' });
      return;
    }
    setBusy('save');
    setResult(undefined);
    try {
      const r = await saveAndTestKey(value, {
        provider,
        ...(provider === 'compatible' ? { baseUrl } : {}),
        ...(provider !== 'anthropic' && model.trim() ? { model } : {}),
      });
      setKey('');
      setShow(false);
      setResult(
        r.ok
          ? {
              ok: true,
              text: `Works. Orbit will use your ${info.name === 'Other' ? '' : `${info.name} `}key from now on.`,
            }
          : { ok: false, text: failureText(provider, r) },
      );
    } finally {
      setBusy(undefined);
    }
  };

  const test = async () => {
    if (!saved) return;
    setBusy('test');
    setResult(undefined);
    try {
      const r = await testApiKey();
      setResult(
        r.ok
          ? { ok: true, text: 'Works.' }
          : { ok: false, text: failureText(saved.provider, { ...r, kept: true }) },
      );
    } finally {
      setBusy(undefined);
    }
  };

  const remove = () => {
    writePrefs(NO_KEY);
    setResult({ ok: true, text: 'Key removed. Orbit is back to its included AI.' });
  };

  const saveModel = () => {
    if (!saved || !savedHere) return;
    const next = model.trim();
    writePrefs({ aiKey: { ...saved, ...(next ? { model: next } : { model: undefined }) } });
    setResult({
      ok: true,
      text: next
        ? `Orbit will use ${next}.`
        : `Orbit will use ${providerModel({ ...saved, model: undefined })}.`,
    });
  };

  return (
    <SettingsCard
      title="Your own key"
      description="Use your own AI account instead. The key stays on this device, and your provider bills you for what you use."
      data-testid="ai-key"
    >
      <div className="py-4 space-y-4">
        <ProviderTiles value={provider} onChange={pick} />

        {saved && (
          <div
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl bg-canvas-2 px-3.5 py-2.5"
            data-testid="ai-key-saved"
          >
            <span className="flex min-w-0 items-center gap-2 text-[13.5px] text-ink">
              {rejected ? (
                <AlertCircle size={15} className="shrink-0 text-bad" aria-hidden />
              ) : (
                <Check size={15} className="shrink-0 text-good" aria-hidden />
              )}
              <span className="min-w-0">
                {PROVIDERS[saved.provider].name === 'Other'
                  ? 'Your'
                  : `Your ${PROVIDERS[saved.provider].name}`}{' '}
                key ending in {saved.key.slice(-4)}
                {rejected ? ' was not accepted.' : ' is saved.'}
              </span>
            </span>
            <span className="flex gap-1.5">
              <Button
                size="sm"
                onClick={() => void test()}
                loading={busy === 'test'}
                disabled={!!busy}
                data-testid="ai-key-test"
              >
                Test key
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={remove}
                disabled={!!busy}
                data-testid="ai-key-remove"
              >
                Remove key
              </Button>
            </span>
          </div>
        )}

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div>
            <div className="mb-1.5 flex items-baseline justify-between gap-3">
              <label htmlFor={keyId} className="text-[13px] font-medium text-ink">
                {savedHere
                  ? `New ${info.name === 'Other' ? '' : `${info.name} `}key`
                  : `${info.name === 'Other' ? 'API' : info.name} key`}
              </label>
              {info.keysUrl && (
                <a
                  href={info.keysUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink"
                >
                  Get a key <ExternalLink size={12} aria-hidden />
                </a>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <div className="relative min-w-[200px] flex-1">
                <Input
                  id={keyId}
                  type={show ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={info.keyPlaceholder}
                  className="w-full pr-10"
                  data-testid="ai-key-input"
                />
                <button
                  type="button"
                  onClick={() => setShow((s) => !s)}
                  className="absolute right-1 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25"
                  aria-label={show ? 'Hide key' : 'Show key'}
                  aria-pressed={show}
                  data-testid="ai-key-show"
                >
                  {show ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              <Button
                type="submit"
                variant="primary"
                disabled={!!busy || !key.trim()}
                loading={busy === 'save'}
                data-testid="ai-key-save"
              >
                {busy === 'save' ? 'Testing…' : 'Save and test'}
              </Button>
            </div>
          </div>

          {provider === 'compatible' && (
            <div className="grid gap-3 @[34rem]:grid-cols-2">
              <div>
                <label htmlFor={urlId} className="mb-1.5 block text-[13px] font-medium text-ink">
                  Address
                </label>
                <Input
                  id={urlId}
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://example.com/v1"
                  spellCheck={false}
                  autoComplete="off"
                  className="w-full"
                  data-testid="ai-key-base-url"
                />
              </div>
              <div>
                <label htmlFor={modelId} className="mb-1.5 block text-[13px] font-medium text-ink">
                  Model
                </label>
                <Input
                  id={modelId}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="The model's name"
                  spellCheck={false}
                  autoComplete="off"
                  className="w-full"
                  data-testid="ai-key-model"
                />
              </div>
            </div>
          )}

          {(provider === 'openai' || provider === 'gemini') && (
            <details className="group/adv" data-testid="ai-key-advanced">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[13px] text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden">
                Advanced
                <ChevronDown
                  size={14}
                  className="transition-transform group-open/adv:rotate-180"
                  aria-hidden
                />
              </summary>
              <div className="mt-2">
                <label htmlFor={modelId} className="mb-1.5 block text-[13px] font-medium text-ink">
                  Model
                </label>
                <div className="flex flex-wrap gap-2">
                  <Input
                    id={modelId}
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder={info.defaultModel}
                    spellCheck={false}
                    autoComplete="off"
                    className="min-w-[200px] flex-1"
                    data-testid="ai-key-model"
                  />
                  {savedHere && (
                    <Button
                      type="button"
                      onClick={saveModel}
                      disabled={!!busy}
                      data-testid="ai-key-model-save"
                    >
                      Save model
                    </Button>
                  )}
                </div>
                <p className="mt-1.5 text-[12.5px] text-ink-3">Leave it empty to use {info.defaultModel}.</p>
              </div>
            </details>
          )}
        </form>

        {busy === 'save' && (
          <p className="flex items-center gap-2 text-[13px] text-ink-3" role="status">
            <Spinner /> Sending one tiny request to check the key.
          </p>
        )}
        {result && (
          <p
            className={cx('flex items-start gap-2 text-[13.5px]', result.ok ? 'text-good' : 'text-bad')}
            role="status"
            data-testid="ai-key-result"
          >
            {result.ok ? (
              <Check size={15} className="mt-0.5 shrink-0" aria-hidden />
            ) : (
              <AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden />
            )}
            <span>{result.text}</span>
          </p>
        )}
      </div>
    </SettingsCard>
  );
}

function MonthlyLimitSection({ prefs }: { prefs: LocalPrefs }) {
  const id = useId();
  const cap = prefs.ownKeyMonthlyTokens;
  const index = monthlyStepIndex(cap);
  const last = MONTHLY_STEPS.length - 1;
  const pct = (index / last) * 100;
  const label = cap ? `${fmtTokens(cap)} tokens a month` : 'No limit';
  const used = monthsLlmUsage(prefs).own.tokens;
  const hasKey = !!savedAiKey(prefs);
  return (
    <SettingsCard
      title="Monthly limit for your key"
      description="Orbit stops using your key for the rest of the month once it reaches this, so a busy month never surprises you."
      data-testid="ai-monthly-limit"
    >
      <SettingsRow
        stack
        label={
          <span className="flex items-baseline justify-between gap-3">
            <label htmlFor={id}>Limit</label>
            <span className="text-[15px] font-medium tabular-nums" data-testid="ai-monthly-limit-value">
              {label}
            </span>
          </span>
        }
        description={
          hasKey
            ? `Used so far this month: ${fmtTokens(used)} tokens.`
            : 'Applies once you add your own key. It never limits the AI Orbit includes.'
        }
      >
        <input
          id={id}
          type="range"
          min={0}
          max={last}
          step={1}
          value={index}
          onChange={(e) => {
            const v = MONTHLY_STEPS[Number(e.target.value)];
            writePrefs({ ownKeyMonthlyTokens: v });
          }}
          aria-valuetext={label}
          className={cx(
            'w-full h-1.5 rounded-full appearance-none cursor-pointer bg-line accent-ink',
            'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ink/15',
            '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-ink [&::-webkit-slider-thumb]:border-[3px] [&::-webkit-slider-thumb]:border-canvas [&::-webkit-slider-thumb]:shadow-[0_0_0_1px_var(--color-ink)]',
            '[&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-ink [&::-moz-range-thumb]:border-[3px] [&::-moz-range-thumb]:border-canvas',
          )}
          style={{
            background: `linear-gradient(to right, var(--color-ink) ${pct}%, var(--color-line) ${pct}%)`,
          }}
          data-testid="ai-monthly-limit-slider"
        />
        <div className="mt-1.5 flex justify-between text-[11px] text-ink-3 tabular-nums" aria-hidden>
          <span>{fmtTokens(MONTHLY_STEPS[0]!)}</span>
          <span>No limit</span>
        </div>
      </SettingsRow>
    </SettingsCard>
  );
}
