/** The one address every assistant and program connects to (apps/mcp). */
export const MCP_URL = 'https://mcp.tryorbit.today/mcp';

/** Claude's own "add a connector" window with Orbit filled in; nothing is added until the student confirms there. */
export const ADD_TO_CLAUDE = `https://claude.ai/customize/connectors?${new URLSearchParams({
  modal: 'add-custom-connector',
  connectorName: 'Orbit',
  connectorUrl: MCP_URL,
})}`;

/** Where ChatGPT adds a server of one's own. It has no link that fills Orbit in. */
export const CHATGPT_PLUGINS = 'https://chatgpt.com/plugins';
