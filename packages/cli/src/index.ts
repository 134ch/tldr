export type CliCommandName = 'init' | 'connect' | 'trim' | 'lock' | 'ledger' | 'mcp';

export interface CliCommandDefinition {
  readonly name: CliCommandName;
  readonly summary: string;
  readonly flags: readonly string[];
}

export const CLI_COMMANDS: readonly CliCommandDefinition[] = [
  {
    name: 'init',
    summary: 'Initialize local TLDR workspace config and SQLite Decision Ledger.',
    flags: ['--workspace', '--region', '--dir', '--db', '--json']
  },
  {
    name: 'connect',
    summary: 'Connect workspace channels (MCP, CLI, Slack, Discord, Telegram, GitHub PR, GitLab MR).',
    flags: ['--workspace', '--region', '--channels', '--dir', '--json']
  },
  {
    name: 'trim',
    summary: 'Distill verbose proposal prose into a 3-line DecisionBrief with options and chips.',
    flags: ['--stdin', '--title', '--decision-id', '--json']
  },
  {
    name: 'lock',
    summary: 'Trim proposal text and lock terminal execution on a single tri-modal decision.',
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
      '--json'
    ]
  },
  {
    name: 'ledger',
    summary: 'Query, list, export, or GDPR-erase committed decisions in SQLite Decision Ledger.',
    flags: ['--query', '--workspace', '--threshold', '--db', '--json']
  },
  {
    name: 'mcp',
    summary: 'Launch the TLDR MCP 2025-03-26 + SEP-1865 server over stdio or Streamable HTTP.',
    flags: ['--http', '--port', '--host', '--db', '--workspace']
  }
];

export {
  buildMcpConfigSnippets,
  parseCliArgs,
  runCli,
  type CliIo,
  type ParsedCliArgs,
  type TldrConfig
} from './cli.ts';
