#!/usr/bin/env node
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';

import {
  SqliteDecisionLedger,
  TldrDecisionRuntime,
  type DecisionBrief,
  type DecisionOption,
  type EphemeralQueryMode,
  type SpeculativeChip
} from '../../core/src/index.ts';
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
const UI_RESOURCE_URI = 'ui://tldr/decision-card' as const;
const SERVER_NAME = '@134ch/tldr-mcp' as const;
const SERVER_VERSION = '0.1.0' as const;

export interface McpServerOptions {
  readonly dbPath?: string;
  readonly workspace?: string;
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
        agentRunId: { type: 'string', description: 'Paused agent run identifier.' }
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
    name: 'tldr_decide_commit',
    title: 'Commit Atomic Decision & Resume Run',
    description:
      'Sign and commit a human choice for an active lock, purge ephemeral side-queries, write SHA-256 precedent to SQLite Decision Ledger, and transition to RUN.',
    inputSchema: {
      type: 'object',
      required: ['lockId', 'selectedOptionId'],
      properties: {
        lockId: { type: 'string', description: 'Active lock ID.' },
        selectedOptionId: { type: 'string', description: 'Chosen DecisionOption id.' },
        signer: { type: 'string', description: 'Human reviewer identifier (default: human).' },
        channel: { type: 'string', description: 'Origin channel (default: mcp).' },
        visualAttachmentSha256: { type: 'string', description: 'Optional SHA-256 of inspected visual attachment.' }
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
  const line3 = rawLines[2] ?? 'Use chips, voice, or Ctrl+V screenshot inside the card for zero-leak context.';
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

  constructor(options: McpServerOptions = {}) {
    this.workspace = options.workspace && options.workspace.trim().length > 0
      ? options.workspace.trim()
      : 'default';
    this.ledger = new SqliteDecisionLedger(options.dbPath);
    this.runtime = new TldrDecisionRuntime({
      ledger: this.ledger,
      workspace: this.workspace
    });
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
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              protocolVersion: TLDR_MCP_PROTOCOL_VERSION,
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
                'Use tldr_lock_decision to pause on a single clickable Decision Card (ui://tldr/decision-card), tldr_ask_in_lock for zero-leak clarifications, and tldr_decide_commit to sign and resume execution.'
            }
          };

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

    const lock = await this.runtime.lock(brief, agentRunId);
    const payload = {
      lockId: lock.lockId,
      stage: lock.stage,
      agentRunId: lock.agentRunId,
      decisionId: lock.brief.decisionId,
      brief: lock.brief,
      precedentMatch: lock.precedentMatch ?? null,
      lock,
      uiResourceUri: UI_RESOURCE_URI
    };

    return toolSuccess(payload, {
      ui: {
        resourceUri: UI_RESOURCE_URI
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

    const signer =
      typeof args.signer === 'string' && args.signer.trim().length > 0
        ? args.signer.trim()
        : 'human';
    const channel =
      typeof args.channel === 'string' && args.channel.trim().length > 0
        ? args.channel.trim()
        : 'mcp';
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

      let inFlight = Promise.resolve();

      rl.on('line', (line: string) => {
        const trimmed = line.trim();
        if (trimmed.length === 0) return;

        inFlight = inFlight
          .then(async () => {
            const reply = await this.handleRawMessage(trimmed);
            if (reply !== null) {
              output.write(`${reply}\n`);
            }
          })
          .catch((err) => {
            process.stderr.write(
              `[tldr-mcp] stdio error: ${err instanceof Error ? err.message : String(err)}\n`
            );
          });
      });

      rl.on('close', () => {
        inFlight.finally(() => {
          this.close();
          resolve();
        });
      });
    });
  }

  async startHttp(opts: { port?: number; host?: string } = {}): Promise<HttpServerHandle> {
    const port = opts.port ?? 3333;
    const host = opts.host ?? '127.0.0.1';
    const sessions = new Set<string>();

    const setCorsHeaders = (res: ServerResponse): void => {
      res.setHeader('Access-Control-Allow-Origin', '*');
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

      if (req.method === 'GET' && pathname === '/ui/decision-card') {
        const lockId = reqUrl.searchParams.get('lockId');
        const initialLock = lockId ? this.runtime.getLock(lockId) : undefined;
        const rawHost = reqUrl.searchParams.get('host') ?? reqUrl.searchParams.get('hostTheme');
        const hostTheme = normalizeHostTheme(rawHost);
        const renderOpts: DecisionCardRenderOptions = {
          enableHttpFallback: true,
          hostTheme,
          ...(initialLock !== undefined ? { initialLock } : {})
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
    const url = `http://${host}:${boundPort}`;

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
        'With --http, serves Streamable HTTP on POST /mcp, GET /health, and GET /ui/decision-card.'
      ].join('\n') + '\n'
    );
    return;
  }

  const serverOpts: McpServerOptions = {
    ...(flags.dbPath !== undefined ? { dbPath: flags.dbPath } : {}),
    ...(flags.workspace !== undefined ? { workspace: flags.workspace } : {})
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
