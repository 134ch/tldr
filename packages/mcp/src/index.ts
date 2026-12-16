export const TLDR_UI_RESOURCE_URI = 'ui://tldr/decision-card' as const;

export const tldrLockDecisionToolSchema = {
  name: 'tldr_lock_decision',
  description:
    'Trim verbose proposal context into a single-decision Lock Card rendered inside MCP Apps (SEP-1865).',
  uiResourceUri: TLDR_UI_RESOURCE_URI,
  inputSchema: {
    type: 'object',
    required: ['decisionId', 'title', 'lines', 'options'],
    properties: {
      decisionId: { type: 'string' },
      title: { type: 'string' },
      lines: {
        type: 'array',
        minItems: 3,
        maxItems: 3,
        items: { type: 'string' }
      },
      options: {
        type: 'array',
        minItems: 2,
        maxItems: 4
      }
    }
  }
} as const;

export {
  TLDR_UI_MIME_TYPE,
  normalizeHostTheme,
  renderDecisionCardHtml,
  type DecisionCardRenderOptions,
  type HostTheme,
  type ResolvedHostTheme
} from './ui-card.ts';

export {
  McpServerHandler,
  TLDR_MCP_PROTOCOL_VERSION,
  TLDR_MCP_TOOLS,
  createTldrMcpServer,
  parseMcpCliFlags,
  runMcpServerCli,
  type HttpServerHandle,
  type JsonRpcErrorObject,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpServerOptions,
  type ParsedMcpCliFlags
} from './server.ts';
