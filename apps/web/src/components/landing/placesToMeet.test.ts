import { describe, expect, it } from 'vitest';
import { demoFace } from '../../engine/demoFaces';
import { PLACES_TO_MEET } from './placesToMeet';
import { SAMPLE_BY_ID, sampleId } from './sampleNetwork';

describe('the landing page list of places', () => {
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
