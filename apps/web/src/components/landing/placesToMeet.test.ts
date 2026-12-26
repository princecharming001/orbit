import { describe, expect, it } from 'vitest';
import { demoFace } from '../../engine/demoFaces';
import { middleOf, PLACES_TO_MEET, placeAt } from './placesToMeet';
import { SAMPLE_BY_ID, sampleId } from './sampleNetwork';

describe('the landing page list of places', () => {
  it('goes through every name in turn as the page scrolls, and stays on the ends beyond them', () => {
    const seen = Array.from({ length: 701 }, (_, y) => placeAt(y, 700));
    expect([...new Set(seen)]).toEqual(PLACES_TO_MEET.map((_, i) => i));
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(placeAt(-400, 700)).toBe(0);
    expect(placeAt(5000, 700)).toBe(PLACES_TO_MEET.length - 1);
    expect(placeAt(10, 0)).toBe(0);
  });

  it('has a spot in the scroll for every name, where that name is the lit one', () => {
    expect(PLACES_TO_MEET.map((_, i) => placeAt(middleOf(i, 700), 700))).toEqual(
      PLACES_TO_MEET.map((_, i) => i),
    );
    expect(middleOf(3, -50)).toBe(0);
  });

  it('shows three people at each, as the sample network has them: where, what they do, and whose face', () => {
    for (const place of PLACES_TO_MEET) {
      expect(place.people, place.name).toHaveLength(3);
      for (const [name, title, nth] of place.people) {
        const person = SAMPLE_BY_ID.get(sampleId(name));
        expect(person?.currentOrganizationRaw, name).toBe(place.name);
        expect(person?.currentTitle, name).toContain(title);
        expect(person?.photoUrl, name).toBe(demoFace(name.split(' ')[0], nth));
      }
    }
  });
});
