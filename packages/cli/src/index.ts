export type CliCommandName = 'init' | 'connect' | 'lock';

export interface CliCommandDefinition {
  readonly name: CliCommandName;
  readonly summary: string;
  readonly flags: readonly string[];
}

export const CLI_COMMANDS: readonly CliCommandDefinition[] = [
  {
    name: 'init',
    summary: 'Initialize local TLDR workspace config and SQLite Decision Ledger.',
    flags: ['--region', '--channel']
  },
  {
    name: 'connect',
    summary: 'Connect workspace channels (MCP, CLI, Slack, Discord, Telegram, GitHub PR, GitLab MR).',
    flags: ['--workspace', '--region', '--channels']
  },
  {
    name: 'lock',
    summary: 'Trim proposal text and lock terminal execution on a single tri-modal decision.',
    flags: ['--stdin', '--clipboard-image', '--ptt']
  }
];
