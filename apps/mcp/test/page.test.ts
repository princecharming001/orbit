import { describe, expect, it } from 'vitest';
import { CODE_SAMPLE, TOOL_GROUPS } from '../../web/src/pages/apiCopy.ts';
import { TOOLS } from '../src/tools/index.ts';

describe('the API/MCP page (apps/web/src/pages/Api.tsx)', () => {
  it('lists every tool an assistant can use, and no other', () => {
    const shown = TOOL_GROUPS.flatMap((g) => g.tools.map(([name]) => name));
    const real = TOOLS.filter((t) => !t.cardOnly && !t.retired).map((t) => t.name);
    expect([...shown].sort()).toEqual([...real].sort());
  });

  it('shows code that calls a tool with words that tool takes', () => {
    const name = /name: '([a-z_]+)',\n/.exec(CODE_SAMPLE)?.[1];
    const word = /arguments: \{ (\w+):/.exec(CODE_SAMPLE)?.[1];
    const tool = TOOLS.find((t) => t.name === name);
    expect(tool?.input.properties).toHaveProperty(word!);
  });
});
