/**
 * What Orbit remembers about someone (from the photo card's "…"): the facts drafts use, from notes, emails and the
 * student's own words. Not on the page itself, where the student's notes already say it: this is where a wrong one is
 * deleted or a new one typed.
 */
import { conflictingFacts, dateText, FACT_TYPE_LABELS, type Person, type PersonFact } from '@orbit/core';
import { NotebookPen, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { addFact, deleteFact, MANUAL_FACT_TYPES, type ManualFactType, restoreFact } from '../../engine/facts';
import { isOwnFact } from '../../engine/ownFacts';
import { toYou } from '../../engine/prep';
import { Button, Modal, Select, StateCard, useToast } from '../../ui';

/** A date to show only when it is one ("2026" or "earlier in 2026" from a source reads as Invalid Date). */
const realDate = (iso: string | undefined) =>
  iso && !Number.isNaN(Date.parse(iso))
    ? dateText(new Date(iso), 'en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : undefined;

/** Where a fact came from, for its tooltip. */
function factSource(table: string | undefined): string {
  return table === 'notes'
    ? 'From notes'
    : table === 'manual'
      ? 'Added by you'
      : table === 'outbound'
        ? 'From a message you wrote'
        : table === 'messages'
          ? 'From email'
          : table === 'dossiers'
            ? 'From research'
            : 'From Orbit';
}

export function PersonFacts({
  person,
  userId,
  facts,
  onClose,
}: {
  person: Person;
  userId: string;
  facts: PersonFact[];
  onClose: () => void;
}) {
  const toast = useToast();
  // what the student learned themselves: research and their LinkedIn history have their own places in About
  const ownFacts = facts.filter(isOwnFact);
  const grouped = new Map<string, PersonFact[]>();
  for (const f of ownFacts) grouped.set(f.type, [...(grouped.get(f.type) ?? []), f]);
  // two answers to the same question (two hometowns, two teams): point at both so the wrong one gets deleted
  const conflicts = conflictingFacts(facts);
  return (
    <Modal open onClose={onClose} title={`What Orbit remembers about ${person.firstName || 'them'}`}>
      <div className="space-y-4 [overflow-wrap:anywhere]" data-testid="person-facts-list">
        {ownFacts.length === 0 && (
          <StateCard tone="empty" size="inline" icon={NotebookPen} title="Nothing yet" testId="facts-empty" />
        )}
        {[...grouped.entries()].map(([type, fs]) => (
          <div key={type}>
            <div className="text-[12px] uppercase tracking-wide text-ink-3 mb-1.5">
              {FACT_TYPE_LABELS[type as keyof typeof FACT_TYPE_LABELS] ?? 'Other'}
            </div>
            <ul className="space-y-1.5">
              {fs.map((f) => (
                <li key={f.id} className="group flex items-start gap-2 text-[13.5px]">
                  <span className="flex-1">
                    {/* stored as written ("She offered to intro me", "I'm going for PM roles"); shown to the
                              student as "you", the line from a message they wrote too */}
                    {/* where a fact came from and when is on hover: the fact is the line */}
                    <span
                      title={`${factSource(f.sourceTable)}${realDate(f.occurredAt) ? ` · ${realDate(f.occurredAt)}` : ''}`}
                      data-testid="fact-text"
                    >
                      {toYou(f.text)}
                    </span>
                    {conflicts.has(f.id) && (
                      <span className="block text-[12px] text-warn mt-0.5" data-testid="fact-conflict">
                        Disagrees with “{conflicts.get(f.id)}”. Delete the one that is wrong.
                      </span>
                    )}
                  </span>
                  <button
                    className="shrink-0 -my-1 p-1.5 opacity-100 @3xl:opacity-0 @3xl:group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 text-ink-3 hover:text-bad rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    title="Delete this fact (it won't come back)"
                    aria-label={`Delete fact: ${toYou(f.text)}`}
                    onClick={async () => {
                      await deleteFact(userId, f.id);
                      toast.push({
                        text: 'Fact deleted. Drafts will not use it.',
                        action: { label: 'Undo', onClick: () => restoreFact(f.id) },
                        ttl: 6000,
                      });
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <AddFact personId={person.id} userId={userId} />
      </div>
    </Modal>
  );
}

function AddFact({ personId, userId }: { personId: string; userId: string }) {
  const [text, setText] = useState('');
  const [type, setType] = useState<ManualFactType>('hook');
  const add = async () => {
    // Take the text now and clear the box at once: clearing after the save would wipe a fact typed while it ran.
    const value = text.trim();
    if (!value) return;
    setText('');
    try {
      await addFact(userId, personId, type, value);
    } catch {
      setText((current) => current || value); // the save failed: give the words back unless new ones were typed
    }
  };
  // one quiet field: the kind as a small chip inside it, the words, and Add, which only lights up once there are words
  return (
    <div
      className="flex items-center gap-1.5 h-11 pl-1.5 pr-1.5 rounded-full border border-line bg-canvas focus-within:border-ink-3 focus-within:ring-2 focus-within:ring-accent/20 transition-[box-shadow,border-color]"
      data-testid="add-fact"
    >
      <Select
        value={type}
        onChange={(e) => setType(e.target.value as never)}
        aria-label="Kind of fact"
        className="h-8 shrink-0 rounded-full border-0 bg-canvas-2 text-[12.5px] font-medium text-ink-2 [&_button]:rounded-full [&_button]:pl-3"
      >
        {MANUAL_FACT_TYPES.map((t) => (
          <option key={t} value={t}>
            {FACT_TYPE_LABELS[t]}
          </option>
        ))}
      </Select>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Something you know about them"
        aria-label="New fact"
        className="flex-1 min-w-0 h-8 bg-transparent px-2 text-[13.5px] placeholder:text-ink-3 focus:outline-none"
        onKeyDown={(e) => {
          if (e.key === 'Enter') add();
        }}
      />
      <Button
        size="sm"
        variant={text.trim() ? 'primary' : 'ghost'}
        onClick={add}
        disabled={!text.trim()}
        className="rounded-full"
      >
        Add
      </Button>
    </div>
  );
}
