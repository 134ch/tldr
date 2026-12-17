export type CliCommandName = 'init' | 'connect' | 'trim' | 'lock' | 'ledger' | 'decide' | 'pending' | 'wait' | 'channels' | 'mcp';

export interface CliCommandDefinition {
  readonly name: CliCommandName;
  readonly summary: string;
  readonly flags: readonly string[];
}

export const CLI_COMMANDS: readonly CliCommandDefinition[] = [
  {
    name: 'init',
    summary: 'Initialize local TLDR workspace config and SQLite Decision Ledger.',
    flags: ['--workspace', '--region', '--dir', '--db', '--relay', '--api-key', '--json']
  },
  {
    name: 'connect',
    summary:
      'Connect workspace channels or Open-Core Cloud Relay (MCP, CLI, Slack, Discord, Telegram, GitHub PR, GitLab MR).',
    flags: ['--workspace', '--relay', '--api-key', '--region', '--channels', '--dir', '--json']
  },
  {
    name: 'trim',
    summary:
      'Distill verbose proposal prose into a 3-line DecisionBrief with options and chips (local or via Cloud Relay).',
    flags: ['--stdin', '--title', '--decision-id', '--workspace', '--relay', '--api-key', '--json']
  },
  {
    name: 'lock',
    summary:
      'Trim proposal text and lock terminal execution on a single tri-modal decision (local SQLite or via Cloud Relay).',
    flags: [
      '--stdin',
      '--choose',
      '--ask',
      '--ask-mode',
      '--image',
      '--clipboard-image',
      '--audio',
      '--ptt',
      '--signer',
      '--channel',
      '--db',
      '--workspace',
      '--relay',
      '--api-key',
      '--json'
    ]
  },
  {
    name: 'ledger',
    summary:
      'Query, list, export, or GDPR-erase committed decisions in SQLite Decision Ledger or Cloud Relay.',
    flags: ['--query', '--workspace', '--threshold', '--db', '--relay', '--api-key', '--json']
  },
  {
    name: 'decide',
    summary: 'Approve a decision an agent is waiting on, as a person (interactive, or with --choose).',
    flags: ['--choose', '--signer', '--db', '--workspace', '--json']
  },
  {
    name: 'pending',
    summary: 'List decisions waiting for a person.',
    flags: ['--db', '--workspace', '--json']
  },
  {
    name: 'wait',
    summary: 'Block until a person decides a lock (for scripts and agents). Exit 0 when decided, 2 when still pending.',
    flags: ['--timeout', '--db', '--workspace', '--json']
  },
  {
    name: 'channels',
    summary: 'Run the bot gateway that posts decisions to Slack, Telegram, Discord, GitHub PRs and GitLab MRs and takes the answers back.',
    flags: ['--port', '--host', '--db', '--workspace']
  },
  {
    name: 'mcp',
    summary: 'Launch the TLDR MCP 2025-03-26 + SEP-1865 server over stdio or Streamable HTTP.',
    flags: ['--http', '--port', '--host', '--db', '--workspace']
  }
];

export {
  buildMcpConfigSnippets,
  normalizeRelayBaseUrl,
  parseCliArgs,
  runCli,
  type CliIo,
  type McpConfigSnippets,
  type ParsedCliArgs,
  type TldrConfig
} from './cli.ts';
