import { describe, expect, it } from 'vitest';
import { noteToReader, withNoteInline } from '../drafts/introNoteText';

describe('the note an introducer forwards', () => {
  it('an older note about its reader is said to them instead', () => {
    expect(
      noteToReader(
        "Anish Polakala is a junior at Berkeley, recruiting for product management internships. Anish would love 15 minutes with Sree to hear about Sree's work.",
      ),
    ).toBe(
      'Hi Sree, Anish Polakala is a junior at Berkeley, recruiting for product management internships. Anish would love 15 minutes to hear about your work.',
    );
  });

  it('a note already said to its reader, or one that names nobody, is left as it is', () => {
    expect(noteToReader('Hi Sree, Anish would love 15 minutes to hear about your work.')).toBe(
      'Hi Sree, Anish would love 15 minutes to hear about your work.',
    );
    expect(noteToReader('Anish is a junior at Berkeley.')).toBe('Anish is a junior at Berkeley.');
  });

  it('goes inside the ask as one text, where the ask pointed to a note below', () => {
    const body =
      "hi fardeen,\n\nsmall ask. would you be comfortable introducing me to sree nair? if you think sree would be open to it, there's a short note below you could forward.\n\nno worries at all if not.";
    const one = withNoteInline(body, 'Hi Sree, Anish would love 15 minutes to hear about your work.');
    expect(one).toBe(
      'hi fardeen,\n\nsmall ask. would you be comfortable introducing me to sree nair? if you think sree would be open to it, here\'s a short note you could forward:\n\n"Hi Sree, Anish would love 15 minutes to hear about your work."\n\nno worries at all if not.',
    );
  });
});
