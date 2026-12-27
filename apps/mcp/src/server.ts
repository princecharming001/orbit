import { createMcpHandler, fromJsonSchema, McpServer } from '@modelcontextprotocol/server';
import { CARDS } from './cards/index.ts';
import type { Caller, Deps } from './deps.ts';
import { instructionsFor } from './instructions.ts';
import { cardUri, runTool } from './tool.ts';
import { TOOLS } from './tools/index.ts';

const CARD_MIME = 'text/html;profile=mcp-app';

/** The MCP endpoint: every request is on its own, so any copy of this server can answer it. */
export function makeMcp(deps: Deps) {
  return createMcpHandler(
    (c) => {
      const caller = c.authInfo?.extra?.caller as Caller | undefined;
      const server = new McpServer(
        { name: 'orbit', title: 'Orbit', version: '1.0.0', websiteUrl: deps.appUrl },
        { instructions: instructionsFor(caller?.email) },
      );
      for (const t of TOOLS) {
        const ui = t.cardOnly
          ? { visibility: ['app'] }
          : t.card
            ? { resourceUri: cardUri(t.card) }
            : undefined;
        const registered = server.registerTool(
          t.name,
          {
            title: t.title,
            description: t.description,
            inputSchema: fromJsonSchema(t.input),
            annotations: {
              title: t.title,
              readOnlyHint: t.hints.readOnly,
              destructiveHint: t.hints.destructive ?? false,
              idempotentHint: t.hints.idempotent ?? t.hints.readOnly,
              openWorldHint: t.hints.openWorld ?? false,
            },
            ...(ui ? { _meta: { ui, ...(t.card ? { 'openai/outputTemplate': cardUri(t.card) } : {}) } } : {}),
          },
          async (args: unknown) => {
            if (!caller) throw new Error('no caller');
            const r = await runTool(deps, caller, t, args);
            return {
              content: [{ type: 'text' as const, text: r.text }],
              ...(r.card ? { _meta: { 'orbit/card': r.card } } : {}),
              ...(r.ok ? {} : { isError: true }),
            };
          },
        );
        if (t.retired) registered.update({ _meta: { ui: { visibility: ['app'] } } });
      }
      for (const card of CARDS) {
        const uri = cardUri(card.name);
        // nothing is loaded from anywhere: the card is one page with its code inside
        const meta = {
          ui: {
            csp: { connectDomains: [], resourceDomains: card.images },
            prefersBorder: false,
            domain: undefined,
          },
        };
        server.registerResource(
          card.name,
          uri,
          { title: card.title, mimeType: CARD_MIME, _meta: meta },
          async (u: URL) => ({
            contents: [{ uri: u.href, mimeType: CARD_MIME, text: card.html, _meta: meta }],
          }),
        );
      }
      return server;
    },
    { legacy: 'stateless', onerror: (e: Error) => deps.log({ step: 'mcp_error', error: e.name }) },
  );
}
