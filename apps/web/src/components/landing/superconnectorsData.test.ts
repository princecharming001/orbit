import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demoFace } from '../../engine/demoFaces';
import { SAMPLE_BY_ID, SAMPLE_CONNECTIONS, SAMPLE_PEOPLE, sampleId } from './sampleNetwork';
import { SUPERCONNECTORS } from './superconnectorsData';

describe('the landing page superconnectors', () => {
  it('has each where the sample network has them, with pictures that exist', () => {
    for (const s of SUPERCONNECTORS) {
      const person = SAMPLE_BY_ID.get(sampleId(s.name));
      expect(person?.currentOrganizationRaw, s.name).toBe(s.at);
      const at = s.at.toLowerCase();
      for (const file of [`logos/${at}.png`, `covers/${at}-1.webp`, `covers/${at}-2.webp`])
        expect(existsSync(`public/${file}`), file).toBe(true);
    }
  });

  it('lists the people who know the most others, most first', () => {
    const most = [...SAMPLE_PEOPLE]
      .map((p) => SAMPLE_CONNECTIONS.get(p.id)?.length ?? 0)
      .sort((a, b) => b - a)
      .slice(0, SUPERCONNECTORS.length);
    const known = SUPERCONNECTORS.map((s) => SAMPLE_CONNECTIONS.get(sampleId(s.name))?.length);
    expect(known).toEqual(most);
    // the numbers on the cards run the same way
    const shown = SUPERCONNECTORS.map((s) => s.connections);
    expect([...shown].sort((a, b) => b - a)).toEqual(shown);
  });
});
