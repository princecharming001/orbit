import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demoFace } from '../../engine/demoFaces';
import { SAMPLE_BY_ID, SAMPLE_CONNECTIONS, SAMPLE_PEOPLE, sampleId } from './sampleNetwork';
import { SUPERCONNECTORS } from './superconnectors';

describe('the landing page superconnectors', () => {
  it('says of each only what the sample network holds: where they work and how many they know, with pictures that exist', () => {
    for (const s of SUPERCONNECTORS) {
      const person = SAMPLE_BY_ID.get(sampleId(s.name));
      expect(person?.currentOrganizationRaw, s.name).toBe(s.at);
      const known = (SAMPLE_CONNECTIONS.get(person!.id) ?? []).map((id) => SAMPLE_BY_ID.get(id)!);
      expect(known.length, s.name).toBe(s.knows);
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
    expect(SUPERCONNECTORS.map((s) => s.knows)).toEqual(most);
  });
});
