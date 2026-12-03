import { useState } from 'react';
import { saveWayToReach } from '../engine/reach';
import { Button, Input, Modal } from '../ui';

/**
 * Write to someone with no email and no LinkedIn link: one field for either, and nothing is written (no draft is
 * saved, so the Drafts count does not move) until it is filled in. `onSaved` carries on with the message.
 */
export function NeedWayToReach({
  open,
  person,
  onClose,
  onSaved,
}: {
  open: boolean;
  person: { id: string; firstName: string };
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const close = () => {
    setText('');
    setError(undefined);
    onClose();
  };
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await saveWayToReach(person.id, text);
      if (!r.ok) return setError(r.error);
      setText('');
      await onSaved();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={close} title={`Write to ${person.firstName}`}>
      <form
        className="space-y-3 text-[13.5px] text-ink-2"
        data-testid="need-way-to-reach"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim() && !busy) void save();
        }}
      >
        <p>Add an email or a LinkedIn link so Orbit can reach {person.firstName}.</p>
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Email or LinkedIn link"
          aria-label="Email or LinkedIn link"
          aria-invalid={!!error}
          autoFocus
          data-testid="need-way-input"
        />
        {error && (
          <p className="text-[13px] text-bad" role="alert" data-testid="need-way-error">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!text.trim() || busy} data-testid="need-way-save">
            {busy ? 'Saving…' : `Save and write to ${person.firstName}`}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
