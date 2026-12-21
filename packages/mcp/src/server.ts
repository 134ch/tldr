#!/usr/bin/env node
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';

import {
  SqliteDecisionLedger,
  defaultLedgerPath,
  TldrDecisionRuntime,
  type DecisionBrief,
  type DecisionOption,
  type EphemeralQueryMode,
  type SpeculativeChip,
  type AskAnswerFn,
  type PersonQuestion,
  createAnthropicAnswerer
} from '../../core/src/index.ts';
import { renderApprovalPage } from './approval-page.ts';
import {
  EphemeralSttEngine,
  EphemeralVisionEngine,
  sha256Hex,
  type ScreenshotInspectionRequest
} from '../../stt-vision/src/index.ts';
import {
  normalizeHostTheme,
  renderDecisionCardHtml,
  TLDR_UI_MIME_TYPE,
  type DecisionCardRenderOptions
} from './ui-card.ts';

export const TLDR_MCP_PROTOCOL_VERSION = '2025-03-26' as const;
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2025-06-18', '2025-11-25'] as const;
const UI_RESOURCE_URI = 'ui://tldr/decision-card' as const;
const SERVER_NAME = '@134ch/tldr-mcp' as const;
const SERVER_VERSION = '0.1.0' as const;

export interface McpServerOptions {
  readonly dbPath?: string;
  readonly workspace?: string;
  /** Optional LLM answerer for in-lock questions (see createAnthropicAnswerer). */
  readonly answerFn?: AskAnswerFn;
  /** Base URL used to build approval links (set automatically in --http mode). */
  readonly approvalBaseUrl?: string;
  /** Called when a lock is created, with the approval link for the human. */
  readonly onLock?: (info: { lockId: string; title: string; approvalUrl?: string }) => void;
}

export interface JsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: JsonRpcErrorObject;
}

function isLoopbackHostname(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return name === 'localhost' || name === '127.0.0.1' || name === '::1';
}

function isLoopbackUrl(url: string): boolean {
  try {
    return isLoopbackHostname(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Headers that tunnels and reverse proxies (cloudflared, ngrok and similar) add. */
const PROXY_HEADERS = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'cf-connecting-ip', 'cf-ray'];

/**
 * True only for a direct request from this computer. The Host check also stops DNS rebinding,
 * and the Origin check stops websites the person visits from calling the local server.
 */
function isLocalRequest(req: IncomingMessage): boolean {
  if (PROXY_HEADERS.some((name) => req.headers[name] !== undefined)) return false;
  if (!isLoopbackUrl(`http://${req.headers.host ?? ''}`)) return false;
  const origin = req.headers.origin;
  if (origin === undefined || isLoopbackUrl(origin)) return true;
  // The approval page sends "Origin: null" (no-referrer form post). Its one-time token protects it.
  return origin === 'null' && (req.url ?? '').startsWith('/approve/');
}

export interface HttpServerHandle {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

export const TLDR_MCP_TOOLS = [
  {
    name: 'tldr_trim',
    title: 'Trim Proposal into 3-Line Decision Brief',
    description:
      'Distill verbose agent prose, option lists, or code diffs into a 3-line DecisionBrief with 2-4 structured options and 3 speculative chips.',
    inputSchema: {
      type: 'object',
      required: ['rawText'],
      properties: {
        rawText: { type: 'string', description: 'Verbose proposal prose, option list, or diff to distill.' },
        title: { type: 'string', description: 'Optional explicit title override.' },
        decisionId: { type: 'string', description: 'Optional decision identifier.' }
      }
    }
  },
  {
    name: 'tldr_lock_decision',
    title: 'Lock Decision Card (SEP-1865)',
    description:
      'Trim raw proposal text or accept structured options and lock the agent on a single atomic human decision rendered via ui://tldr/decision-card.',
    inputSchema: {
      type: 'object',
      properties: {
        rawText: { type: 'string', description: 'Optional raw proposal prose to auto-trim and lock.' },
        decisionId: { type: 'string', description: 'Optional decision identifier.' },
        title: { type: 'string', description: 'Short headline for the locked decision.' },
        lines: {
          type: 'array',
          minItems: 3,
          maxItems: 3,
          items: { type: 'string' },
          description: 'Exactly 3 concise summary lines.'
        },
        options: {
          type: 'array',
          minItems: 2,
          maxItems: 4,
          items: {
            type: 'object',
            required: ['label'],
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              summary: { type: 'string' },
              recommended: { type: 'boolean' },
              reversible: { type: 'boolean' }
            }
          }
        },
        agentRunId: { type: 'string', description: 'Paused agent run identifier.' },
        notify: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional extra places to ask the person, if the TLDR channel gateway is running: "slack:<channelId>", "telegram:<chatId>", "discord:<channelId>", "github:<owner/repo>#<pr>", "gitlab:<group/project>!<mr>".'
        }
      }
    },
    _meta: {
      ui: {
        resourceUri: UI_RESOURCE_URI
      }
    }
  },
  {
    name: 'tldr_ask_in_lock',
    title: 'Ephemeral In-Lock Clarification (0 Leaks)',
    description:
      'Answer a clarifying question inside an active LOCK via speculative chip, Push-to-Talk STT audio, or pasted screenshot vision with zero main-thread leak and immediate buffer zeroing.',
    inputSchema: {
      type: 'object',
      required: ['lockId', 'mode'],
      properties: {
        lockId: { type: 'string', description: 'Active lock ID.' },
        mode: { type: 'string', enum: ['chip', 'stt', 'vision'] },
        query: { type: 'string', description: 'Clarifying question or chip id (why, impact, reversibility).' },
        base64Audio: { type: 'string', description: 'Optional base64 audio payload for ephemeral STT.' },
        audioMimeType: { type: 'string', enum: ['audio/webm', 'audio/wav', 'audio/ogg'] },
        durationMs: { type: 'number' },
        base64Image: { type: 'string', description: 'Optional base64 screenshot payload for ephemeral vision.' },
        imageMimeType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp'] }
      }
    }
  },
  {
    name: 'tldr_await_decision',
    title: 'Wait for the Human Decision',
    description:
      'After tldr_lock_decision, call this to wait for the person to choose. Returns status "committed" with the chosen option (and any note they added), "pending" if they have not decided yet (call again), "question" if they asked you something first (answer it, possibly from an attached screenshot, then call again), or "paused" if they closed the form to talk to you in the chat (end your turn, answer their next message, then call again). You cannot choose for them. If your client supports elicitation, the person is asked directly.',
    inputSchema: {
      type: 'object',
      required: ['lockId'],
      properties: {
        lockId: { type: 'string', description: 'Lock ID returned by tldr_lock_decision.' },
        timeoutSeconds: { type: 'number', description: 'How long to wait before returning "pending" (default 50, max 300).' }
      }
    }
  },
  {
    name: 'tldr_decide_commit',
    title: 'Commit Human Decision (card only)',
    description:
      'Used by the decision card when the person clicks an option. Requires the one-time approval token that only the card receives. Agents cannot use this tool: call tldr_await_decision instead.',
    inputSchema: {
      type: 'object',
      required: ['lockId', 'selectedOptionId', 'approvalToken'],
      properties: {
        lockId: { type: 'string', description: 'Active lock ID.' },
        selectedOptionId: { type: 'string', description: 'Chosen option: id, number, or letter.' },
        approvalToken: { type: 'string', description: 'One-time approval token delivered to the card only.' },
        signer: { type: 'string', description: 'Who decided (default: human).' },
        channel: { type: 'string', description: 'Origin channel (default: mcp-app).' },
        visualAttachmentSha256: { type: 'string', description: 'Optional SHA-256 of inspected visual attachment.' }
      }
    },
    _meta: {
      ui: {
        visibility: ['app']
      }
    }
  },
  {
    name: 'tldr_ledger_manage',
    title: 'Manage SQLite Semantic Decision Ledger',
    description:
      'Lookup similar precedents, list committed decisions, export workspace JSON, or run GDPR Art. 17 workspace erasure.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['lookup', 'list', 'export', 'erase'] },
        query: { type: 'string', description: 'Similarity search query for action=lookup.' },
        workspace: { type: 'string', description: 'Target workspace slug.' },
        threshold: { type: 'number', description: 'Similarity threshold (0..1) for action=lookup.' }
      }
    }
  }
] as const;

function decodeBase64ToIsolatedBytes(rawInput: string): {
  readonly bytes: Uint8Array;
  readonly detectedMime?: string;
} {
  let clean = rawInput.trim();
  let detectedMime: string | undefined;
  const dataUrlMatch = /^data:([^;,]+);base64,(.+)$/is.exec(clean);
  if (dataUrlMatch) {
    detectedMime = dataUrlMatch[1]?.toLowerCase();
    clean = dataUrlMatch[2] ?? '';
  }
  const tmpBuf = Buffer.from(clean, 'base64');
  const bytes = new Uint8Array(tmpBuf.byteLength);
  tmpBuf.copy(bytes);
  tmpBuf.fill(0);
  if (detectedMime !== undefined) {
    return { bytes, detectedMime };
  }
  return { bytes };
}

/** Decodes a `data:image/...;base64,` URL from the approval page. Empty input means no image. */
function decodeImageDataUrl(value: string): { bytes: Uint8Array; mimeType: string } | undefined {
  if (!value) return undefined;
  const match = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(value.trim());
  if (!match) throw new Error('The screenshot must be a PNG, JPEG or WebP image.');
  const bytes = new Uint8Array(Buffer.from(match[1] as string, 'base64'));
  if (bytes.byteLength === 0 || bytes.byteLength > 5 * 1024 * 1024) throw new Error('The screenshot must be under 5 MB.');
  // Trust the bytes, not the label.
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isWebp = Buffer.from(bytes.subarray(0, 4)).toString('latin1') === 'RIFF' && Buffer.from(bytes.subarray(8, 12)).toString('latin1') === 'WEBP';
  if (!isPng && !isJpeg && !isWebp) throw new Error('The screenshot must be a PNG, JPEG or WebP image.');
  return { bytes, mimeType: sniffImageMime(bytes) };
}

function sniffImageMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' {
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return 'image/png';
}

function normalizeAudioMime(mime?: string): 'audio/webm' | 'audio/wav' | 'audio/ogg' {
  if (mime === 'audio/webm' || mime === 'audio/wav' || mime === 'audio/ogg') {
    return mime;
  }
  return 'audio/wav';
}

function normalizeImageMime(
  mime: string | undefined,
  bytes: Uint8Array
): 'image/png' | 'image/jpeg' | 'image/webp' {
  if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp') {
    return mime;
  }
  return sniffImageMime(bytes);
}

/**
 * Tool result for questions the person asked before deciding. Screenshots go to the agent as
 * MCP image content (the agent's own model reads them), then the local copy is zeroed.
 */
function questionResult(lockId: string, questions: readonly PersonQuestion[]): Record<string, unknown> {
  const data = {
    lockId,
    status: 'question',
    questions: questions.map((q) => ({
      text: q.text,
      channel: q.channel,
      askedAtIso: q.askedAtIso,
      ...(q.image ? { screenshot: `attached below (${q.image.mimeType})` } : {})
    })),
    next: `The person asked this before deciding. Answer it in your reply to them, short and grounded in this task (read any attached screenshot). Then call tldr_await_decision again with lockId "${lockId}" so they can choose. Do not choose for them.`
  };
  const content: Array<Record<string, unknown>> = [{ type: 'text', text: JSON.stringify(data, null, 2) }];
  for (const q of questions) {
    if (!q.image) continue;
    content.push({ type: 'image', data: Buffer.from(q.image.bytes).toString('base64'), mimeType: q.image.mimeType });
    q.image.bytes.fill(0);
  }
  return { content, structuredContent: data, isError: false };
}

function toolSuccess(data: unknown, meta?: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data, null, 2)
      }
    ],
    structuredContent: data,
    isError: false
  };
  if (meta !== undefined) {
    out._meta = meta;
  }
  return out;
}

function toolError(message: string): Record<string, unknown> {
  return {
    content: [
      {
        type: 'text',
        text: message
      }
    ],
    isError: true
  };
}

function makeRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown
): JsonRpcResponse {
  const error: JsonRpcErrorObject = data !== undefined ? { code, message, data } : { code, message };
  return {
    jsonrpc: '2.0',
    id,
    error
  };
}

function normalizeStructuredBrief(args: Record<string, unknown>): DecisionBrief {
  const title = String(args.title).trim();
  const rawLines = Array.isArray(args.lines) ? args.lines.map((l) => String(l).trim()).filter(Boolean) : [];
  const line1 = rawLines[0] ?? title;
  const line2 = rawLines[1] ?? 'Select one option below to unblock execution.';
  const line3 = rawLines[2] ?? 'Your choice is saved to the decision ledger.';
  const lines: readonly [string, string, string] = [line1, line2, line3];

  const rawOptions = Array.isArray(args.options) ? args.options : [];
  const parsedOptions: DecisionOption[] = rawOptions.map((item, idx) => {
    const fallbackId = `opt-${String.fromCharCode(97 + idx)}`;
    if (typeof item === 'string') {
      return {
        id: fallbackId,
        label: item,
        summary: item,
        recommended: idx === 0,
        reversible: true
      };
    }
    const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id.trim().length > 0 ? obj.id.trim() : fallbackId;
    const label = typeof obj.label === 'string' && obj.label.trim().length > 0 ? obj.label.trim() : id;
    const summary =
      typeof obj.summary === 'string' && obj.summary.trim().length > 0 ? obj.summary.trim() : label;
    const opt: DecisionOption = {
      id,
      label,
      summary,
      ...(typeof obj.recommended === 'boolean' ? { recommended: obj.recommended } : {}),
      ...(typeof obj.reversible === 'boolean' ? { reversible: obj.reversible } : {})
    };
    return opt;
  });

  const hasRecommended = parsedOptions.some((o) => o.recommended === true);
  const options: DecisionOption[] = hasRecommended
    ? parsedOptions
    : parsedOptions.map((o, idx) => (idx === 0 ? { ...o, recommended: true } : o));

  const recOpt = options.find((o) => o.recommended) ?? options[0];
  let chips: SpeculativeChip[];
  if (Array.isArray(args.chips) && args.chips.length > 0) {
    chips = args.chips.map((c, idx) => {
      const obj = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
      const id = typeof obj.id === 'string' && obj.id ? obj.id : `chip-${idx + 1}`;
      const label = typeof obj.label === 'string' && obj.label ? obj.label : id;
      const cachedAnswer =
        typeof obj.cachedAnswer === 'string' && obj.cachedAnswer ? obj.cachedAnswer : line2;
      return { id, label, cachedAnswer };
    });
  } else {
    chips = [
      {
        id: 'why',
        label: 'Why recommended?',
        cachedAnswer: recOpt
          ? `${recOpt.label} is recommended: ${recOpt.summary}`
          : line1
      },
      {
        id: 'impact',
        label: 'Impact',
        cachedAnswer: line2
      },
      {
        id: 'reversibility',
        label: 'Reversible?',
        cachedAnswer: recOpt?.reversible === false
          ? `${recOpt.label} may require manual rollback.`
          : `${recOpt?.label ?? 'Selected option'} is designed to stay reversible.`
      }
    ];
  }

  const decisionId =
    typeof args.decisionId === 'string' && args.decisionId.trim().length > 0
      ? args.decisionId.trim()
      : `dec-${randomUUID().slice(0, 8)}`;

  return {
    decisionId,
    title,
    lines,
    options,
    chips
  };
}

export class McpServerHandler {
  readonly workspace: string;
  readonly ledger: SqliteDecisionLedger;
  readonly runtime: TldrDecisionRuntime;
  readonly sttEngine: EphemeralSttEngine;
  readonly visionEngine: EphemeralVisionEngine;
  private closed: boolean;
  private approvalBaseUrl: string | undefined;
  private readonly onLock: McpServerOptions['onLock'];
  private clientCapabilities: Record<string, unknown> = {};
  private outbound: ((msg: unknown) => void) | undefined;
  private readonly pendingOutbound = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private outboundSeq = 0;

  constructor(options: McpServerOptions = {}) {
    this.workspace = options.workspace && options.workspace.trim().length > 0
      ? options.workspace.trim()
      : 'default';
    this.ledger = new SqliteDecisionLedger(options.dbPath);
    this.runtime = new TldrDecisionRuntime({
      ledger: this.ledger,
      workspace: this.workspace,
      ...(options.answerFn ? { answerFn: options.answerFn } : {})
    });
    this.approvalBaseUrl = options.approvalBaseUrl;
    this.onLock = options.onLock;
    this.sttEngine = new EphemeralSttEngine();
    this.visionEngine = new EphemeralVisionEngine();
    this.closed = false;
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.ledger.close();
    }
  }

  async handleJsonRpc(rawReq: unknown): Promise<JsonRpcResponse | null> {
    if (!rawReq || typeof rawReq !== 'object' || Array.isArray(rawReq)) {
      return makeRpcError(null, -32600, 'Invalid Request: expected JSON-RPC object.');
    }

    const req = rawReq as Record<string, unknown>;
    if (req.method === undefined && req.id !== undefined && ('result' in req || 'error' in req)) {
      const waiter = this.pendingOutbound.get(String(req.id));
      if (waiter) {
        this.pendingOutbound.delete(String(req.id));
        if (req.error) {
          const e = req.error as { message?: string };
          waiter.reject(new Error(e.message ?? 'Client returned an error'));
        } else {
          waiter.resolve(req.result);
        }
      }
      return null;
    }
    const hasId = Object.prototype.hasOwnProperty.call(req, 'id') && req.id !== undefined;
    const rpcId: string | number | null =
      hasId && (typeof req.id === 'string' || typeof req.id === 'number' || req.id === null)
        ? req.id
        : null;

    if (typeof req.method !== 'string' || req.method.length === 0) {
      return makeRpcError(rpcId, -32600, 'Invalid Request: missing string method.');
    }

    const method = req.method;
    const params =
      req.params && typeof req.params === 'object' && !Array.isArray(req.params)
        ? (req.params as Record<string, unknown>)
        : {};

    if (!hasId || method.startsWith('notifications/')) {
      if (hasId && method === 'notifications/initialized') {
        return { jsonrpc: '2.0', id: rpcId, result: {} };
      }
      return null;
    }

    try {
      switch (method) {
        case 'initialize': {
          this.clientCapabilities =
            params.capabilities && typeof params.capabilities === 'object'
              ? (params.capabilities as Record<string, unknown>)
              : {};
          const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
          const negotiated = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
            ? requested
            : TLDR_MCP_PROTOCOL_VERSION;
          return {
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              protocolVersion: negotiated,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
                extensions: {
                  'io.modelcontextprotocol/ui': {
                    mimeTypes: [TLDR_UI_MIME_TYPE]
                  }
                }
              },
              serverInfo: {
                name: SERVER_NAME,
                version: SERVER_VERSION
              },
              instructions:
                'When you reach a decision the person should make, call tldr_lock_decision, then call tldr_await_decision and wait. The person decides on the card (or in the elicitation prompt, a terminal, or a connected channel). If they ask a question first (status "question") or close the form to talk (status "paused"), answer them, then call tldr_await_decision again. Never pick an option for them; you have no tool that can.'
            }
          };
        }

        case 'ping':
          return { jsonrpc: '2.0', id: rpcId, result: {} };

        case 'resources/list':
          return {
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              resources: [
                {
                  uri: UI_RESOURCE_URI,
                  name: 'TLDR Decision Lock Card',
                  title: 'TLDR Decision Lock Card (SEP-1865)',
                  description:
                    'Interactive SEP-1865 Decision Card with 1-click option commit, speculative chips, Push-to-Talk STT, and Ctrl+V screenshot inspection.',
                  mimeType: TLDR_UI_MIME_TYPE,
                  _meta: {
                    ui: {
                      csp: {
                        connectDomains: [],
                        resourceDomains: []
                      },
                      prefersBorder: true
                    }
                  }
                }
              ]
            }
          };

        case 'resources/read': {
          const uri = typeof params.uri === 'string' ? params.uri : '';
          if (uri !== UI_RESOURCE_URI && !uri.startsWith(`${UI_RESOURCE_URI}?`)) {
            return makeRpcError(rpcId, -32602, `Unknown resource URI: ${uri}`);
          }
          let initialLock = undefined;
          let rawHostParam: string | null =
            typeof params.hostTheme === 'string' ? params.hostTheme : null;
          const queryIdx = uri.indexOf('?');
          if (queryIdx !== -1) {
            const search = new URLSearchParams(uri.slice(queryIdx + 1));
            const lockId = search.get('lockId');
            if (lockId) {
              initialLock = this.runtime.getLock(lockId);
            }
            const uriHost = search.get('hostTheme') ?? search.get('host');
            if (uriHost !== null) {
              rawHostParam = uriHost;
            }
          }
          const renderOpts: DecisionCardRenderOptions = {
            ...(initialLock !== undefined ? { initialLock } : {}),
            ...(rawHostParam !== null ? { hostTheme: normalizeHostTheme(rawHostParam) } : {})
          };
          const html = renderDecisionCardHtml(renderOpts);
          return {
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              contents: [
                {
                  uri: UI_RESOURCE_URI,
                  mimeType: TLDR_UI_MIME_TYPE,
                  text: html
                }
              ]
            }
          };
        }

        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              tools: TLDR_MCP_TOOLS
            }
          };

        case 'tools/call': {
          const name = typeof params.name === 'string' ? params.name : '';
          const args =
            params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
              ? (params.arguments as Record<string, unknown>)
              : {};
          const result = await this.dispatchToolCall(name, args);
          return {
            jsonrpc: '2.0',
            id: rpcId,
            result
          };
        }

        default:
          return makeRpcError(rpcId, -32601, `Method not found: ${method}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return makeRpcError(rpcId, -32603, message);
    }
  }

  private async dispatchToolCall(
    name: string,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    switch (name) {
      case 'tldr_trim':
        return this.toolTrim(args);
      case 'tldr_lock_decision':
        return this.toolLockDecision(args);
      case 'tldr_ask_in_lock':
        return this.toolAskInLock(args);
      case 'tldr_decide_commit':
        return this.toolDecideCommit(args);
      case 'tldr_await_decision':
        return this.toolAwaitDecision(args);
      case 'tldr_ledger_manage':
        return this.toolLedgerManage(args);
      default:
        return toolError(`Unknown tool: ${name}`);
    }
  }

  private async toolTrim(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const rawText = typeof args.rawText === 'string' ? args.rawText : '';
    if (rawText.trim().length === 0) {
      return toolError('tldr_trim requires a non-empty rawText string.');
    }
    const opts: { decisionId?: string; title?: string } = {};
    if (typeof args.decisionId === 'string' && args.decisionId.trim().length > 0) {
      opts.decisionId = args.decisionId.trim();
    }
    if (typeof args.title === 'string' && args.title.trim().length > 0) {
      opts.title = args.title.trim();
    }
    const brief = await this.runtime.trim(rawText, opts);
    return toolSuccess({ brief });
  }

  private async toolLockDecision(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const rawText = typeof args.rawText === 'string' ? args.rawText.trim() : '';
    const hasStructuredTitle = typeof args.title === 'string' && args.title.trim().length > 0;
    const hasStructuredLines = Array.isArray(args.lines) && args.lines.length > 0;
    const hasStructuredOptions = Array.isArray(args.options) && args.options.length >= 2;

    let brief: DecisionBrief;
    if (rawText.length > 0) {
      const opts: { decisionId?: string; title?: string } = {};
      if (typeof args.decisionId === 'string' && args.decisionId.trim().length > 0) {
        opts.decisionId = args.decisionId.trim();
      }
      if (hasStructuredTitle) {
        opts.title = String(args.title).trim();
      }
      brief = await this.runtime.trim(rawText, opts);
      if (hasStructuredLines || hasStructuredOptions) {
        const merged = normalizeStructuredBrief({
          decisionId: brief.decisionId,
          title: hasStructuredTitle ? args.title : brief.title,
          lines: hasStructuredLines ? args.lines : [...brief.lines],
          options: hasStructuredOptions ? args.options : [...brief.options],
          chips: [...brief.chips]
        });
        brief = merged;
      }
    } else if (hasStructuredTitle && hasStructuredLines && hasStructuredOptions) {
      brief = normalizeStructuredBrief(args);
    } else {
      return toolError(
        'tldr_lock_decision requires either rawText or structured { title, lines, options (min 2) }.'
      );
    }

    const agentRunId =
      typeof args.agentRunId === 'string' && args.agentRunId.trim().length > 0
        ? args.agentRunId.trim()
        : 'mcp-agent';

    const notify = Array.isArray(args.notify)
      ? args.notify.filter((n): n is string => typeof n === 'string' && n.trim().length > 0).slice(0, 8)
      : [];
    const lock = await this.runtime.lock(brief, agentRunId, {
      ...(rawText.length > 0 ? { sourceText: rawText } : {}),
      ...(notify.length > 0 ? { notify } : {})
    });
    const approvalToken = this.runtime.getApprovalToken(lock.lockId) ?? '';
    const approvalUrl = this.approvalBaseUrl
      ? `${this.approvalBaseUrl}/approve/${encodeURIComponent(lock.lockId)}?t=${encodeURIComponent(approvalToken)}`
      : undefined;
    this.onLock?.({
      lockId: lock.lockId,
      title: lock.brief.title,
      ...(approvalUrl ? { approvalUrl } : {})
    });

    const payload = {
      lockId: lock.lockId,
      stage: lock.stage,
      status: 'waiting_for_human',
      agentRunId: lock.agentRunId,
      decisionId: lock.brief.decisionId,
      brief: lock.brief,
      precedentMatch: lock.precedentMatch ?? null,
      lock,
      uiResourceUri: UI_RESOURCE_URI,
      next:
        `Stop and wait for the person. Call tldr_await_decision with lockId "${lock.lockId}". ` +
        'Do not choose an option yourself. If the person cannot see a card, tell them to pick on the approval page shown by the TLDR server, ' +
        `or run: tldr decide ${lock.lockId}`
    };

    // The approval token goes only in _meta, which hosts hand to the card UI, not to the model.
    return toolSuccess(payload, {
      ui: {
        resourceUri: UI_RESOURCE_URI
      },
      'tldr/approval': {
        token: approvalToken,
        ...(approvalUrl ? { url: approvalUrl } : {})
      }
    });
  }

  private async toolAskInLock(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const lockId = typeof args.lockId === 'string' ? args.lockId.trim() : '';
    const mode = args.mode;
    if (!lockId) {
      return toolError('tldr_ask_in_lock requires lockId.');
    }
    if (mode !== 'chip' && mode !== 'stt' && mode !== 'vision') {
      return toolError("tldr_ask_in_lock requires mode to be 'chip', 'stt', or 'vision'.");
    }

    const existingLock = this.runtime.getLock(lockId);
    if (!existingLock) {
      return toolError(`Unknown or closed lockId: ${lockId}`);
    }
    if (existingLock.stage !== 'LOCK') {
      return toolError(`Lock '${lockId}' is already closed (stage: ${existingLock.stage}).`);
    }

    const rawQuery = typeof args.query === 'string' ? args.query.trim() : '';

    try {
      if (mode === 'stt') {
        const base64Audio = typeof args.base64Audio === 'string' ? args.base64Audio.trim() : '';
        if (base64Audio.length > 0) {
          const { bytes, detectedMime } = decodeBase64ToIsolatedBytes(base64Audio);
          const originalAudioBytes = bytes.byteLength;
          const mimeType = normalizeAudioMime(
            typeof args.audioMimeType === 'string' ? args.audioMimeType : detectedMime
          );
          const durationMs = typeof args.durationMs === 'number' && Number.isFinite(args.durationMs)
            ? Math.max(0, args.durationMs)
            : 0;
          const sttResult = await this.sttEngine.transcribeEphemeral({
            mimeType,
            buffer: bytes,
            durationMs
          });
          const bufferZeroed = bytes.every((b) => b === 0);
          const effectiveQuery = rawQuery.length > 0 ? rawQuery : sttResult.transcript;
          const answer = await this.runtime.askInLock(lockId, 'stt', effectiveQuery);
          return toolSuccess({
            ...answer,
            transcript: sttResult.transcript,
            purgedAudioBytes: sttResult.purgedAudioBytes,
            originalAudioBytes,
            bufferZeroed
          });
        }

        if (rawQuery.length === 0) {
          return toolError("tldr_ask_in_lock with mode='stt' requires base64Audio or query.");
        }
        const answer = await this.runtime.askInLock(lockId, 'stt', rawQuery);
        return toolSuccess({
          ...answer,
          purgedAudioBytes: 0,
          originalAudioBytes: 0,
          bufferZeroed: true
        });
      }

      if (mode === 'vision') {
        const base64Image = typeof args.base64Image === 'string' ? args.base64Image.trim() : '';
        if (base64Image.length > 0) {
          const { bytes, detectedMime } = decodeBase64ToIsolatedBytes(base64Image);
          const originalImageBytes = bytes.byteLength;
          const computedSha = sha256Hex(bytes);
          const mimeType = normalizeImageMime(
            typeof args.imageMimeType === 'string' ? args.imageMimeType : detectedMime,
            bytes
          );
          const request: ScreenshotInspectionRequest =
            rawQuery.length > 0
              ? {
                  lockId,
                  mimeType,
                  imageBytes: bytes,
                  sha256: computedSha,
                  prompt: rawQuery
                }
              : {
                  lockId,
                  mimeType,
                  imageBytes: bytes,
                  sha256: computedSha
                };

          const visionResult = await this.visionEngine.inspectScreenshot(request);
          const bufferZeroed = bytes.every((b) => b === 0);
          const answer = await this.runtime.askInLock(
            lockId,
            'vision',
            rawQuery.length > 0 ? rawQuery : 'Inspect pasted screenshot',
            visionResult.sha256
          );
          return toolSuccess({
            ...answer,
            attachmentSha256: visionResult.sha256,
            visionAnswer: visionResult.answer,
            purgedImageBytes: originalImageBytes,
            bufferZeroed
          });
        }

        if (rawQuery.length === 0) {
          return toolError("tldr_ask_in_lock with mode='vision' requires base64Image or query.");
        }
        const answer = await this.runtime.askInLock(lockId, 'vision', rawQuery);
        return toolSuccess({
          ...answer,
          purgedImageBytes: 0,
          bufferZeroed: true
        });
      }

      const chipQuery = rawQuery.length > 0 ? rawQuery : 'why';
      const answer = await this.runtime.askInLock(lockId, 'chip' as EphemeralQueryMode, chipQuery);
      return toolSuccess({
        ...answer,
        bufferZeroed: true
      });
    } catch (error) {
      return toolError(error instanceof Error ? error.message : String(error));
    }
  }

  private async toolDecideCommit(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const lockId = typeof args.lockId === 'string' ? args.lockId.trim() : '';
    const selectedOptionId =
      typeof args.selectedOptionId === 'string' ? args.selectedOptionId.trim() : '';
    if (!lockId || !selectedOptionId) {
      return toolError('tldr_decide_commit requires lockId and selectedOptionId.');
    }
    const approvalToken = typeof args.approvalToken === 'string' ? args.approvalToken.trim() : '';
    if (!this.runtime.verifyApprovalToken(lockId, approvalToken)) {
      return toolError(
        'Only the person can commit this decision. Ask them to choose on the decision card ' +
          `(or run \`tldr decide ${lockId}\`), then call tldr_await_decision to get their choice.`
      );
    }

    const signer =
      typeof args.signer === 'string' && args.signer.trim().length > 0
        ? args.signer.trim()
        : 'human';
    const channel =
      typeof args.channel === 'string' && args.channel.trim().length > 0
        ? args.channel.trim()
        : 'mcp-app';
    const visualAttachmentSha256 =
      typeof args.visualAttachmentSha256 === 'string' && args.visualAttachmentSha256.trim().length > 0
        ? args.visualAttachmentSha256.trim()
        : undefined;

    try {
      const commit = await this.runtime.decide(
        lockId,
        selectedOptionId,
        signer,
        channel,
        visualAttachmentSha256
      );
      return toolSuccess({
        ...commit,
        stage: 'RUN'
      });
    } catch (error) {
      return toolError(error instanceof Error ? error.message : String(error));
    }
  }

  private async toolAwaitDecision(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const lockId = typeof args.lockId === 'string' ? args.lockId.trim() : '';
    if (!lockId) return toolError('tldr_await_decision requires lockId.');
    const stored = this.runtime.getStoredLock(lockId);
    if (!stored) return toolError(`Unknown lockId: ${lockId}`);

    const rawTimeout = typeof args.timeoutSeconds === 'number' ? args.timeoutSeconds : 50;
    const timeoutMs = Math.min(300, Math.max(0, rawTimeout)) * 1000;

    if (stored.status === 'pending' && this.canElicit()) {
      const elicited = await this.elicitDecision(lockId).catch(() => undefined);
      if (elicited?.kind === 'committed') {
        return toolSuccess({ ...elicited.commit, stage: 'RUN', status: 'committed' });
      }
      if (elicited?.kind === 'paused') {
        return toolSuccess({
          lockId,
          status: 'paused',
          next: `The person closed the decision form without choosing, usually to ask you something or paste a screenshot in the chat. End your turn now and wait for their message. Answer it (look at any screenshot they paste), then call tldr_await_decision again with lockId "${lockId}" so they can choose. Do not choose for them.`
        });
      }
      // kind 'question' was queued on the runtime; awaitDecision below returns it at once.
    }

    try {
      const result = await this.runtime.awaitDecision(lockId, { timeoutMs });
      if (result.status === 'question' && result.questions) {
        return questionResult(lockId, result.questions);
      }
      if (result.status === 'committed' && result.commit) {
        return toolSuccess({
          lockId,
          status: 'committed',
          stage: 'RUN',
          selectedOptionId: result.commit.selectedOptionId,
          chosenOption: result.commit.chosenOption,
          signer: result.commit.signer,
          channel: result.commit.channel,
          ledgerSha256: result.commit.ledgerSha256,
          commit: result.commit
        });
      }
      if (result.status === 'cancelled') {
        return toolSuccess({ lockId, status: 'cancelled', next: 'The person dismissed this decision. Ask them how to proceed.' });
      }
      return toolSuccess({
        lockId,
        status: 'pending',
        next: `The person has not decided yet. Call tldr_await_decision again with lockId "${lockId}". Do not proceed or choose for them.`
      });
    } catch (error) {
      return toolError(error instanceof Error ? error.message : String(error));
    }
  }

  private canElicit(): boolean {
    return Boolean(this.outbound && this.clientCapabilities.elicitation);
  }

  /** Sends a JSON-RPC request to the client (stdio only) and waits for its response. */
  requestClient(method: string, params: unknown, timeoutMs = 600_000): Promise<unknown> {
    const send = this.outbound;
    if (!send) return Promise.reject(new Error('No client channel for server-initiated requests.'));
    const id = `tldr-srv-${(this.outboundSeq += 1)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingOutbound.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pendingOutbound.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        }
      });
      send({ jsonrpc: '2.0', id, method, params });
    });
  }

  /**
   * Asks the person directly through the MCP client (elicitation). The choice never passes
   * through the model. The form pre-selects the recommended option and has two optional text
   * fields: a question (sent to the agent instead of deciding) and a note (kept with the decision).
   */
  private async elicitDecision(
    lockId: string
  ): Promise<{ kind: 'committed'; commit: Record<string, unknown> } | { kind: 'question' } | { kind: 'paused' } | undefined> {
    const lock = this.runtime.getLock(lockId);
    if (!lock) return undefined;
    const opts = lock.brief.options;
    const recommended = opts.find((o) => o.recommended);
    const result = (await this.requestClient('elicitation/create', {
      message: [
        `Decision needed: ${lock.brief.title}`,
        ...lock.brief.lines,
        '',
        ...opts.map(
          (o, i) => `${String.fromCharCode(65 + i)}. ${o.label}${o.recommended ? ' (recommended)' : ''}: ${o.summary}`
        ),
        '',
        'Not sure yet? Type a question below and Accept: the agent answers, then this form comes back.',
        'To show a screenshot, press Esc and paste it in the chat.'
      ].join('\n'),
      requestedSchema: {
        type: 'object',
        properties: {
          choice: {
            type: 'string',
            title: 'Your choice',
            enum: opts.map((o) => o.id),
            enumNames: opts.map((o, i) => `${String.fromCharCode(65 + i)}. ${o.label}`),
            // Pre-select the recommended option so the person can accept it in one step.
            ...(recommended ? { default: recommended.id } : {})
          },
          question: {
            type: 'string',
            title: 'Ask first (optional)',
            description: 'A question for the agent. If filled, nothing is decided yet.',
            maxLength: 2000
          },
          note: {
            type: 'string',
            title: 'Note with your choice (optional)',
            description: 'Saved with the decision and passed to the agent.',
            maxLength: 2000
          }
        }
      }
    })) as { action?: string; content?: { choice?: unknown; question?: unknown; note?: unknown } } | undefined;

    if (!result) return undefined;
    if (result.action === 'decline' || result.action === 'cancel') return { kind: 'paused' };
    if (result.action !== 'accept') return undefined;

    const current = this.runtime.getStoredLock(lockId);
    if (!current || current.status !== 'pending') return undefined;

    const question = typeof result.content?.question === 'string' ? result.content.question.trim() : '';
    if (question) {
      this.runtime.askAgent(lockId, question, 'mcp-elicitation');
      return { kind: 'question' };
    }
    const choice = typeof result.content?.choice === 'string' ? result.content.choice : '';
    if (!choice) return { kind: 'paused' };
    const note = typeof result.content?.note === 'string' ? result.content.note : undefined;
    const commit = await this.runtime.decide(lockId, choice, 'human', 'mcp-elicitation', undefined, note);
    return { kind: 'committed', commit: { ...commit } };
  }

  private async toolLedgerManage(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const action = args.action;
    if (action !== 'lookup' && action !== 'list' && action !== 'export' && action !== 'erase') {
      return toolError("tldr_ledger_manage requires action in ['lookup', 'list', 'export', 'erase'].");
    }

    const explicitWorkspace =
      typeof args.workspace === 'string' && args.workspace.trim().length > 0
        ? args.workspace.trim()
        : undefined;
    const targetWorkspace = explicitWorkspace ?? this.workspace;

    switch (action) {
      case 'lookup': {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) {
          return toolError("tldr_ledger_manage action='lookup' requires a non-empty query.");
        }
        const threshold =
          typeof args.threshold === 'number' && Number.isFinite(args.threshold)
            ? args.threshold
            : 0.55;
        const precedent = this.ledger.findPrecedent(query, threshold, targetWorkspace);
        return toolSuccess({
          action: 'lookup',
          workspace: targetWorkspace,
          query,
          found: precedent !== undefined,
          precedent: precedent ?? null
        });
      }

      case 'list': {
        const decisions = this.ledger.listDecisions(explicitWorkspace);
        return toolSuccess({
          action: 'list',
          workspace: explicitWorkspace ?? null,
          count: decisions.length,
          decisions
        });
      }

      case 'export': {
        const json = this.ledger.exportWorkspaceJson(targetWorkspace);
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(json);
        } catch {
          parsed = json;
        }
        return toolSuccess({
          action: 'export',
          workspace: targetWorkspace,
          json,
          data: parsed
        });
      }

      case 'erase': {
        const deletedCount = this.ledger.eraseWorkspace(targetWorkspace);
        return toolSuccess({
          action: 'erase',
          workspace: targetWorkspace,
          deletedCount,
          erasedCount: deletedCount
        });
      }
    }
  }

  async handleBatchOrSingle(payload: unknown): Promise<unknown | null> {
    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return makeRpcError(null, -32600, 'Invalid Request: empty JSON-RPC batch.');
      }
      const responses: JsonRpcResponse[] = [];
      for (const item of payload) {
        const res = await this.handleJsonRpc(item);
        if (res !== null) {
          responses.push(res);
        }
      }
      return responses.length > 0 ? responses : null;
    }
    return this.handleJsonRpc(payload);
  }

  async handleRawMessage(rawJson: string): Promise<string | null> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Invalid JSON';
      return JSON.stringify(makeRpcError(null, -32700, `Parse error: ${msg}`));
    }
    const response = await this.handleBatchOrSingle(parsed);
    return response === null ? null : JSON.stringify(response);
  }

  startStdio(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout
  ): Promise<void> {
    return new Promise((resolve) => {
      const rl = createInterface({
        input,
        crlfDelay: Infinity
      });

      const inFlight = new Set<Promise<void>>();
      this.outbound = (msg) => {
        output.write(`${JSON.stringify(msg)}\n`);
      };

      rl.on('line', (line: string) => {
        const trimmed = line.trim();
        if (trimmed.length === 0) return;

        // Requests run concurrently so a long tldr_await_decision does not block
        // other calls (or the client's answer to an elicitation request).
        const job: Promise<void> = this.handleRawMessage(trimmed)
          .then((reply) => {
            if (reply !== null) {
              output.write(`${reply}\n`);
            }
          })
          .catch((err) => {
            process.stderr.write(
              `[tldr-mcp] stdio error: ${err instanceof Error ? err.message : String(err)}\n`
            );
          })
          .finally(() => {
            inFlight.delete(job);
          });
        inFlight.add(job);
      });

      rl.on('close', () => {
        this.outbound = undefined;
        for (const waiter of this.pendingOutbound.values()) {
          waiter.reject(new Error('Client disconnected'));
        }
        this.pendingOutbound.clear();
        Promise.allSettled([...inFlight]).finally(() => {
          this.close();
          resolve();
        });
      });
    });
  }

  /**
   * Serves this computer only. The endpoint has no login, so it refuses to bind to a public
   * address and refuses any request that arrived through a tunnel or proxy.
   */
  async startHttp(opts: { port?: number; host?: string } = {}): Promise<HttpServerHandle> {
    const port = opts.port ?? 3333;
    const host = opts.host ?? '127.0.0.1';
    if (!isLoopbackHostname(host)) {
      throw new Error(
        `Refusing to listen on ${host}: local TLDR has no login, so --http only serves this computer (127.0.0.1, ::1 or localhost).`
      );
    }
    const sessions = new Set<string>();

    const setCorsHeaders = (res: ServerResponse): void => {
      // Only pages served from this computer may read responses.
      const origin = res.req.headers.origin;
      if (origin && isLoopbackUrl(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
      }
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Authorization'
      );
      res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
    };

    const sendJson = (res: ServerResponse, status: number, body: unknown): void => {
      setCorsHeaders(res);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      if (!isLocalRequest(req)) {
        sendJson(res, 403, {
          error:
            'Local TLDR only answers requests from this computer. Tunnels and proxies are not supported because it has no login.'
        });
        return;
      }

      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`);
      const pathname = reqUrl.pathname;

      if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method === 'GET' && pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          service: SERVER_NAME,
          version: SERVER_VERSION,
          protocolVersion: TLDR_MCP_PROTOCOL_VERSION,
          transport: 'streamable-http',
          workspace: this.workspace,
          uiResourceUri: UI_RESOURCE_URI,
          tools: TLDR_MCP_TOOLS.map((t) => t.name)
        });
        return;
      }

      const approveMatch = /^\/approve\/([A-Za-z0-9_-]+)(\/dismiss|\/ask)?$/.exec(pathname);
      if (approveMatch) {
        const lockId = approveMatch[1] as string;
        const sendHtml = (status: number, html: string): void => {
          res.writeHead(status, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
            'X-Frame-Options': 'DENY'
          });
          res.end(html);
        };
        const renderState = (token: string | undefined, asked = false): string => {
          const stored = this.runtime.getStoredLock(lockId);
          if (!stored || !this.runtime.verifyApprovalToken(lockId, token)) {
            return renderApprovalPage({ status: 'invalid' });
          }
          return renderApprovalPage({
            lock: stored.envelope,
            status: stored.status,
            ...(token ? { token } : {}),
            ...(asked ? { asked } : {}),
            ...(stored.commit
              ? { chosenLabel: stored.commit.chosenOption.label, signer: stored.commit.signer }
              : {})
          });
        };

        if (req.method === 'GET' && !approveMatch[2]) {
          sendHtml(200, renderState(reqUrl.searchParams.get('t') ?? undefined));
          return;
        }
        if (req.method === 'POST') {
          const chunks: Buffer[] = [];
          // The ask form can carry one screenshot (5 MB, base64 in a data URL).
          const limit = approveMatch[2] === '/ask' ? 8 * 1024 * 1024 : 64 * 1024;
          let size = 0;
          req.on('data', (c: Buffer) => {
            size += c.byteLength;
            if (size <= limit) chunks.push(c);
          });
          req.on('end', () => {
            const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
            const token = form.get('t') ?? undefined;
            if (!this.runtime.verifyApprovalToken(lockId, token)) {
              sendHtml(403, renderApprovalPage({ status: 'invalid' }));
              return;
            }
            const stored = this.runtime.getStoredLock(lockId);
            if (stored?.status !== 'pending') {
              sendHtml(200, renderState(token));
              return;
            }
            if (approveMatch[2] === '/dismiss') {
              this.runtime.cancel(lockId);
              sendHtml(200, renderState(token));
              return;
            }
            if (approveMatch[2] === '/ask') {
              if (size > limit) {
                sendHtml(413, renderApprovalPage({ status: 'invalid', message: 'That screenshot is too big (max 5 MB).' }));
                return;
              }
              try {
                const image = decodeImageDataUrl(form.get('image') ?? '');
                this.runtime.askAgent(lockId, form.get('question') ?? '', 'approval-page', image);
                sendHtml(200, renderState(token, true));
              } catch (err) {
                sendHtml(400, renderApprovalPage({ status: 'invalid', message: err instanceof Error ? err.message : String(err) }));
              }
              return;
            }
            const signer = (form.get('signer') ?? '').trim().slice(0, 80) || 'human';
            const option = form.get('option') ?? '';
            const note = form.get('note') ?? undefined;
            this.runtime
              .decide(lockId, option, signer, 'approval-page', undefined, note)
              .then(() => sendHtml(200, renderState(token)))
              .catch((err: unknown) =>
                sendHtml(400, renderApprovalPage({ status: 'invalid', message: err instanceof Error ? err.message : String(err) }))
              );
          });
          return;
        }
      }

      if (req.method === 'GET' && pathname === '/ui/decision-card') {
        const lockId = reqUrl.searchParams.get('lockId');
        const initialLock = lockId ? this.runtime.getLock(lockId) : undefined;
        const rawHost = reqUrl.searchParams.get('host') ?? reqUrl.searchParams.get('hostTheme');
        const hostTheme = normalizeHostTheme(rawHost);
        const cardToken = reqUrl.searchParams.get('t') ?? undefined;
        const renderOpts: DecisionCardRenderOptions = {
          enableHttpFallback: true,
          hostTheme,
          ...(initialLock !== undefined ? { initialLock } : {}),
          ...(lockId && cardToken && this.runtime.verifyApprovalToken(lockId, cardToken)
            ? { approvalToken: cardToken }
            : {})
        };
        const html = renderDecisionCardHtml(renderOpts);
        setCorsHeaders(res);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (pathname === '/mcp' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        const maxBytes = 10 * 1024 * 1024;
        let aborted = false;

        req.on('data', (chunk: Buffer) => {
          totalBytes += chunk.byteLength;
          if (totalBytes > maxBytes) {
            aborted = true;
            sendJson(res, 413, makeRpcError(null, -32600, 'Payload too large'));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });

        req.on('end', () => {
          if (aborted) return;
          const rawBody = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawBody);
          } catch (error) {
            const msg = error instanceof Error ? error.message : 'Invalid JSON';
            sendJson(res, 400, makeRpcError(null, -32700, `Parse error: ${msg}`));
            return;
          }

          const incomingSession = req.headers['mcp-session-id'];
          let sessionId =
            typeof incomingSession === 'string' && incomingSession.trim().length > 0
              ? incomingSession.trim()
              : undefined;

          const isInitialize =
            !Array.isArray(parsed) &&
            typeof parsed === 'object' &&
            parsed !== null &&
            (parsed as Record<string, unknown>).method === 'initialize';

          if (!sessionId && isInitialize) {
            sessionId = randomUUID();
            sessions.add(sessionId);
          }
          if (sessionId) {
            res.setHeader('Mcp-Session-Id', sessionId);
          }

          this.handleBatchOrSingle(parsed)
            .then((rpcOut) => {
              if (rpcOut === null) {
                setCorsHeaders(res);
                res.writeHead(202);
                res.end();
                return;
              }
              sendJson(res, 200, rpcOut);
            })
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              sendJson(res, 500, makeRpcError(null, -32603, msg));
            });
        });
        return;
      }

      if (pathname === '/mcp' && req.method === 'DELETE') {
        const sid = req.headers['mcp-session-id'];
        if (typeof sid === 'string') {
          sessions.delete(sid);
        }
        setCorsHeaders(res);
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname === '/mcp' && req.method === 'GET') {
        setCorsHeaders(res);
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            error: 'Method Not Allowed: POST JSON-RPC 2.0 requests to /mcp.'
          })
        );
        return;
      }

      sendJson(res, 404, { error: `Not found: ${pathname}` });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo;
    const boundPort = address.port;
    const url = `http://${host.includes(':') ? `[${host}]` : host}:${boundPort}`;
    this.approvalBaseUrl ??= url;

    return {
      server,
      host,
      port: boundPort,
      url,
      close: async () => {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => {
            this.close();
            if (err) reject(err);
            else resolve();
          });
        });
      }
    };
  }
}

export function createTldrMcpServer(options: McpServerOptions = {}): McpServerHandler {
  return new McpServerHandler(options);
}

export interface ParsedMcpCliFlags {
  readonly http: boolean;
  readonly port: number;
  readonly host: string;
  readonly dbPath?: string;
  readonly workspace?: string;
  readonly help: boolean;
}

export function parseMcpCliFlags(argv: readonly string[]): ParsedMcpCliFlags {
  let http = false;
  let port = 3333;
  let host = '127.0.0.1';
  let dbPath: string | undefined;
  let workspace: string | undefined;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--http') {
      http = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--port' && i + 1 < argv.length) {
      const parsed = Number(argv[i + 1]);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error(`Invalid --port value: ${argv[i + 1]}`);
      }
      port = parsed;
      i += 1;
    } else if (arg === '--host' && i + 1 < argv.length) {
      host = String(argv[i + 1]);
      i += 1;
    } else if (arg === '--db' && i + 1 < argv.length) {
      dbPath = String(argv[i + 1]);
      i += 1;
    } else if (arg === '--workspace' && i + 1 < argv.length) {
      workspace = String(argv[i + 1]);
      i += 1;
    }
  }

  return {
    http,
    port,
    host,
    help,
    ...(dbPath !== undefined ? { dbPath } : {}),
    ...(workspace !== undefined ? { workspace } : {})
  };
}

export async function runMcpServerCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const flags = parseMcpCliFlags(argv);
  if (flags.help) {
    process.stderr.write(
      [
        'Usage: tldr-mcp [--http] [--port <port>] [--host <host>] [--db <sqlitePath>] [--workspace <slug>]',
        '',
        'Default mode runs MCP JSON-RPC 2.0 (2025-03-26) + SEP-1865 over stdio.',
        'With --http, serves Streamable HTTP on POST /mcp, GET /health, and GET /ui/decision-card.',
        '--http only answers this computer. It has no login, so tunnels and public addresses are refused.'
      ].join('\n') + '\n'
    );
    return;
  }

  const answerFn =
    process.env.TLDR_ASK_MODEL === 'anthropic' && process.env.ANTHROPIC_API_KEY
      ? createAnthropicAnswerer({
          apiKey: process.env.ANTHROPIC_API_KEY,
          ...(process.env.TLDR_ASK_MODEL_ID ? { model: process.env.TLDR_ASK_MODEL_ID } : {})
        })
      : undefined;
  const serverOpts: McpServerOptions = {
    dbPath: flags.dbPath ?? defaultLedgerPath(),
    ...(flags.workspace !== undefined ? { workspace: flags.workspace } : {}),
    ...(answerFn ? { answerFn } : {}),
    // stderr is the person's terminal, not the model's context.
    onLock: ({ lockId, title, approvalUrl }) => {
      process.stderr.write(
        `[tldr-mcp] Decision needed: ${title}\n` +
          (approvalUrl ? `[tldr-mcp]   Approve in browser: ${approvalUrl}\n` : '') +
          `[tldr-mcp]   Or in a terminal: tldr decide ${lockId}${flags.dbPath ? ` --db ${flags.dbPath}` : ''}\n`
      );
    }
  };
  const mcp = createTldrMcpServer(serverOpts);

  if (flags.http) {
    const handle = await mcp.startHttp({ port: flags.port, host: flags.host });
    process.stderr.write(
      `[tldr-mcp] Streamable HTTP listening at ${handle.url}/mcp (health: ${handle.url}/health, ui: ${handle.url}/ui/decision-card)\n`
    );

    await new Promise<void>((resolve) => {
      const shutdown = (): void => {
        handle.close().finally(resolve);
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    });
    return;
  }

  process.stderr.write('[tldr-mcp] Stdio JSON-RPC 2.0 server ready (2025-03-26 + SEP-1865)\n');
  await mcp.startStdio();
}

function isMainEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMainEntrypoint()) {
  runMcpServerCli().catch((err) => {
    process.stderr.write(`[tldr-mcp] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
