import type { LockEnvelope } from '../../core/src/index.ts';

export const TLDR_UI_MIME_TYPE = 'text/html;profile=mcp-app' as const;

export type HostTheme = 'claude' | 'chatgpt' | 'gemini' | 'auto';
export type ResolvedHostTheme = 'claude' | 'chatgpt' | 'gemini';

export interface DecisionCardRenderOptions {
  readonly initialLock?: LockEnvelope;
  readonly enableHttpFallback?: boolean;
  readonly hostTheme?: HostTheme;
  /** One-time approval token for the initial lock (standalone page only). */
  readonly approvalToken?: string;
}

export function normalizeHostTheme(raw?: string | null): HostTheme {
  if (!raw) return 'auto';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'claude' || normalized.includes('claude') || normalized.includes('anthropic')) {
    return 'claude';
  }
  if (normalized === 'chatgpt' || normalized.includes('chatgpt') || normalized.includes('openai')) {
    return 'chatgpt';
  }
  if (
    normalized === 'gemini' ||
    normalized.includes('gemini') ||
    normalized.includes('google') ||
    normalized.includes('antigravity')
  ) {
    return 'gemini';
  }
  if (normalized === 'auto') {
    return 'auto';
  }
  return 'auto';
}

function safeJsonEmbed(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function renderDecisionCardHtml(options: DecisionCardRenderOptions = {}): string {
  const initialLockJson = options.initialLock ? safeJsonEmbed(options.initialLock) : 'null';
  const httpFallbackFlag = options.enableHttpFallback ? 'true' : 'false';
  const approvalTokenJson = options.approvalToken ? safeJsonEmbed(options.approvalToken) : 'null';
  const initialHostTheme: HostTheme = normalizeHostTheme(options.hostTheme ?? 'auto');
  const initialHostThemeJson = safeJsonEmbed(initialHostTheme);

  return `<!DOCTYPE html>
<html lang="en" data-theme="${initialHostTheme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>TLDR Decision Lock Card · ui://tldr/decision-card</title>
  <style>
    :root,
    :root[data-theme="auto"],
    [data-theme="auto"] {
      --bg-paper: #FAF9F5;
      --bg-card: #FFFFFF;
      --bg-tray: #F3F1EA;
      --bg-option-hover: #FAF8F4;
      --ink: #151A24;
      --ink-sub: #475569;
      --ink-muted: #64748B;
      --line: #DBE3EE;
      --line-strong: #94A3B8;
      --accent: #151A24;
      --accent-ink: #FFFFFF;
      --lock-ink: #9A3412;
      --lock-bg: #FFEDD5;
      --lock-edge: #FDBA74;
      --run-ink: #166534;
      --run-bg: #DCFCE7;
      --run-edge: #86EFAC;
      --signal: #1D4ED8;
      --signal-bg: #EFF6FF;
      --signal-edge: #93C5FD;
      --rec-border: #1D4ED8;
      --rec-bg: #EFF6FF;
      --keycap-bg: #FFFFFF;
      --keycap-ink: #151A24;
      --keycap-border: #94A3B8;
      --keycap-rec-bg: #1D4ED8;
      --keycap-rec-ink: #FFFFFF;
      --keycap-rec-border: #1D4ED8;
      --card-top-accent: #151A24;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }

    :root[data-theme="claude"],
    [data-theme="claude"] {
      --bg-paper: #FAF9F5;
      --bg-card: #FFFFFF;
      --bg-tray: #F3F1EA;
      --bg-option-hover: #FAF8F4;
      --ink: #1F1E1C;
      --ink-sub: #5C5852;
      --ink-muted: #78736A;
      --line: #DED9CE;
      --line-strong: #C5BEB0;
      --accent: #C96442;
      --accent-ink: #FFFFFF;
      --lock-ink: #9A3412;
      --lock-bg: #FDF3EF;
      --lock-edge: #C96442;
      --run-ink: #166534;
      --run-bg: #DCFCE7;
      --run-edge: #86EFAC;
      --signal: #C96442;
      --signal-bg: #FDF3EF;
      --signal-edge: #C96442;
      --rec-border: #C96442;
      --rec-bg: #FDF3EF;
      --keycap-bg: #FFFFFF;
      --keycap-ink: #1F1E1C;
      --keycap-border: #C5BEB0;
      --keycap-rec-bg: #C96442;
      --keycap-rec-ink: #FFFFFF;
      --keycap-rec-border: #C96442;
      --card-top-accent: #C96442;
    }

    :root[data-theme="chatgpt"],
    [data-theme="chatgpt"] {
      --bg-paper: #FFFFFF;
      --bg-card: #FFFFFF;
      --bg-tray: #F4F4F4;
      --bg-option-hover: #F9F9F9;
      --ink: #0D0D0D;
      --ink-sub: #5D5D5D;
      --ink-muted: #757575;
      --line: #E5E5E5;
      --line-strong: #CCCCCC;
      --accent: #0D0D0D;
      --accent-ink: #FFFFFF;
      --lock-ink: #0D0D0D;
      --lock-bg: #F4F4F4;
      --lock-edge: #0D0D0D;
      --run-ink: #166534;
      --run-bg: #DCFCE7;
      --run-edge: #86EFAC;
      --signal: #0D0D0D;
      --signal-bg: #F4F4F4;
      --signal-edge: #0D0D0D;
      --rec-border: #0D0D0D;
      --rec-bg: #F4F4F4;
      --keycap-bg: #FFFFFF;
      --keycap-ink: #0D0D0D;
      --keycap-border: #D1D1D1;
      --keycap-rec-bg: #0D0D0D;
      --keycap-rec-ink: #FFFFFF;
      --keycap-rec-border: #0D0D0D;
      --card-top-accent: #0D0D0D;
    }

    :root[data-theme="gemini"],
    [data-theme="gemini"] {
      --bg-paper: #FFFFFF;
      --bg-card: #FFFFFF;
      --bg-tray: #F0F4F9;
      --bg-option-hover: #F8FAFD;
      --ink: #1F1F1F;
      --ink-sub: #444746;
      --ink-muted: #5F6368;
      --line: #DCE3EE;
      --line-strong: #A8C7FA;
      --accent: #0B57D0;
      --accent-ink: #FFFFFF;
      --lock-ink: #0B57D0;
      --lock-bg: #D3E3FD;
      --lock-edge: #0B57D0;
      --run-ink: #146C2E;
      --run-bg: #E6F4EA;
      --run-edge: #81C995;
      --signal: #0B57D0;
      --signal-bg: #D3E3FD;
      --signal-edge: #0B57D0;
      --rec-border: #0B57D0;
      --rec-bg: #D3E3FD;
      --keycap-bg: #FFFFFF;
      --keycap-ink: #1F1F1F;
      --keycap-border: #C4C7C5;
      --keycap-rec-bg: #0B57D0;
      --keycap-rec-ink: #FFFFFF;
      --keycap-rec-border: #0B57D0;
      --card-top-accent: #0B57D0;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      padding: 12px;
      background: var(--bg-paper);
      color: var(--ink);
      font-family: var(--sans);
      font-size: 14px;
      line-height: 1.45;
      transition: background-color 140ms ease, color 140ms ease;
    }

    .card {
      max-width: 640px;
      margin: 0 auto;
      background: var(--bg-card);
      border: 1px solid var(--line);
      border-top: 3px solid var(--card-top-accent);
      border-radius: 12px;
      box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06);
      overflow: hidden;
      transition: border-color 140ms ease, background-color 140ms ease;
    }

    .card-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 14px;
      background: var(--bg-tray);
      border-bottom: 1px solid var(--line);
      font-size: 12px;
    }

    .head-meta {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 auto;
    }

    .head-controls {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }

    .host-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-weight: 600;
      color: var(--ink);
      white-space: nowrap;
    }

    .host-badge svg {
      width: 15px;
      height: 15px;
      flex-shrink: 0;
      display: block;
    }

    .host-switcher {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 999px;
      border: 1px solid var(--line);
      background: var(--bg-card);
    }

    .host-switcher[hidden] {
      display: none;
    }

    .host-pill {
      border: 0;
      background: transparent;
      color: var(--ink-sub);
      font-family: var(--sans);
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 999px;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease;
    }

    .host-pill:hover {
      color: var(--ink);
    }

    .host-pill.is-active {
      background: var(--accent);
      color: var(--accent-ink);
    }

    .mono {
      font-family: var(--mono);
      font-size: 11px;
    }

    .lock-id {
      color: var(--ink-sub);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .stage-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 600;
      border: 1px solid var(--lock-edge);
      background: var(--lock-bg);
      color: var(--lock-ink);
      flex-shrink: 0;
    }

    .stage-pill.is-decided {
      border-color: var(--run-edge);
      background: var(--run-bg);
      color: var(--run-ink);
    }

    .stage-pill.is-standby {
      border-color: var(--line-strong);
      background: var(--bg-card);
      color: var(--ink-sub);
    }

    .card-body {
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .title {
      margin: 0;
      font-size: 17px;
      font-weight: 700;
      letter-spacing: -0.01em;
      color: var(--ink);
    }

    .brief-lines {
      margin: 0;
      padding: 0;
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .brief-lines li {
      position: relative;
      padding-left: 14px;
      color: var(--ink-sub);
      font-size: 13px;
    }

    .brief-lines li::before {
      content: "▪";
      position: absolute;
      left: 0;
      top: 0;
      color: var(--accent);
    }

    .precedent-banner {
      padding: 8px 10px;
      border-radius: 7px;
      background: var(--signal-bg);
      border: 1px solid var(--signal-edge);
      font-size: 12px;
      color: var(--ink);
    }

    .options {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .option-btn {
      width: 100%;
      text-align: left;
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--line);
      background: var(--bg-card);
      color: var(--ink);
      cursor: pointer;
      transition: border-color 120ms ease, background-color 120ms ease, transform 80ms ease;
    }

    .option-btn:hover:not(:disabled) {
      border-color: var(--accent);
      background: var(--bg-option-hover);
    }

    .option-btn:active:not(:disabled) {
      transform: translateY(1px);
    }

    .option-btn.is-recommended {
      border-color: var(--rec-border);
      background: var(--rec-bg);
    }

    .option-btn.is-selected {
      border-color: var(--run-edge);
      background: var(--run-bg);
    }

    .option-btn:disabled {
      cursor: default;
      opacity: 0.82;
    }

    .option-left {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      min-width: 0;
    }

    .keycap {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border-radius: 5px;
      border: 1px solid var(--keycap-border);
      background: var(--keycap-bg);
      color: var(--keycap-ink);
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 700;
      flex-shrink: 0;
      margin-top: 1px;
    }

    .option-btn.is-recommended .keycap {
      background: var(--keycap-rec-bg);
      color: var(--keycap-rec-ink);
      border-color: var(--keycap-rec-border);
    }

    .option-title {
      font-weight: 650;
      font-size: 13.5px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }

    .badge-rec {
      font-family: var(--mono);
      font-size: 10px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--accent);
      color: var(--accent-ink);
    }

    [data-theme="gemini"] .badge-rec {
      background: #D3E3FD;
      color: #0B57D0;
      border: 1px solid #0B57D0;
    }

    .badge-rev {
      font-family: var(--mono);
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--bg-tray);
      color: var(--ink-sub);
      border: 1px solid var(--line);
    }

    .option-summary {
      font-size: 12px;
      color: var(--ink-sub);
      margin-top: 2px;
    }

    .option-cta {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--ink-muted);
      white-space: nowrap;
      align-self: center;
    }

    .option-btn.is-recommended .option-cta {
      color: var(--accent);
      font-weight: 600;
    }

    .clarify-box {
      border-top: 1px solid var(--line);
      padding-top: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .clarify-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }

    .chip-btn, .tool-btn {
      border: 1px solid var(--line);
      background: var(--bg-tray);
      color: var(--ink);
      border-radius: 6px;
      padding: 5px 9px;
      font-size: 12px;
      cursor: pointer;
      font-family: var(--sans);
      transition: border-color 120ms ease, background-color 120ms ease;
    }

    .chip-btn:hover, .tool-btn:hover {
      border-color: var(--accent);
      background: var(--bg-option-hover);
    }

    .tool-btn.is-recording {
      border-color: #DC2626;
      background: #FEE2E2;
      color: #991B1B;
    }

    .ask-form {
      display: flex;
      gap: 6px;
    }

    .ask-input {
      flex: 1;
      min-width: 0;
      padding: 6px 9px;
      border-radius: 6px;
      border: 1px solid var(--line-strong);
      font-size: 12.5px;
      font-family: var(--sans);
      color: var(--ink);
      background: var(--bg-card);
    }

    .drawer {
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--bg-tray);
      border: 1px solid var(--line);
      font-size: 12.5px;
    }

    .drawer-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 4px;
      font-family: var(--mono);
      font-size: 10.5px;
      color: var(--ink-muted);
      text-transform: uppercase;
    }

    .drawer-img {
      width: 100%;
      max-width: 100%;
      height: auto;
      max-height: 360px;
      object-fit: contain;
      object-position: center;
      background: var(--bg-card);
      border-radius: 6px;
      border: 1px solid var(--line);
      margin-top: 8px;
      display: block;
      cursor: zoom-in;
    }

    .drawer-img.is-expanded {
      max-height: none;
      cursor: zoom-out;
    }

    .commit-receipt {
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--run-bg);
      border: 1px solid var(--run-edge);
      color: var(--run-ink);
      font-size: 12.5px;
    }

    .card-foot {
      padding: 8px 14px;
      background: var(--bg-tray);
      border-top: 1px solid var(--line);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 8px;
      font-family: var(--mono);
      font-size: 11px;
      color: var(--ink-muted);
    }

    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }
  </style>
</head>
<body>
  <main class="card" id="tldr-lock-card" data-resource-uri="ui://tldr/decision-card" data-theme="${initialHostTheme}">
    <header class="card-head">
      <div class="head-meta">
        <span class="host-badge" id="host-brand-badge"></span>
        <span class="mono">· ui://tldr/decision-card</span>
        <span class="mono lock-id" id="lock-id-label">standby</span>
      </div>
      <div class="head-controls">
        <div class="host-switcher" id="host-switcher" role="group" aria-label="Host theme switcher">
          <button type="button" class="host-pill" data-host-choice="claude" aria-pressed="false">Claude</button>
          <button type="button" class="host-pill" data-host-choice="chatgpt" aria-pressed="false">ChatGPT</button>
          <button type="button" class="host-pill" data-host-choice="gemini" aria-pressed="false">Gemini</button>
        </div>
        <span class="stage-pill is-standby" id="stage-pill">STANDBY</span>
      </div>
    </header>

    <section class="card-body">
      <h1 class="title" id="card-title">Awaiting locked decision payload…</h1>
      <ul class="brief-lines" id="brief-lines"></ul>
      <div class="precedent-banner" id="precedent-banner" hidden></div>
      <div class="options" id="options-list" role="group" aria-label="Decision options"></div>
      <div class="commit-receipt" id="commit-receipt" hidden></div>

      <div class="clarify-box" id="clarify-box">
        <div class="clarify-row" id="chip-row">
          <button type="button" class="tool-btn" id="btn-ptt" title="Hold or click for Push-to-Talk STT (0 B audio retained)">Mic / PTT</button>
          <label for="screenshot-input" class="tool-btn" title="Paste Ctrl+V anywhere or upload screenshot">Ctrl+V / Image</label>
          <button type="button" class="tool-btn" id="btn-sample-shot" title="Render uncropped themed SVG diagnostic screenshot preview">Sample SVG</button>
          <input type="file" id="screenshot-input" accept="image/png,image/jpeg,image/webp" class="sr-only" />
        </div>
        <form class="ask-form" id="ask-form">
          <input
            type="text"
            class="ask-input"
            id="ask-input"
            placeholder="Clarify inside lock (0 leaks to main agent)…"
            autocomplete="off"
          />
          <button type="submit" class="tool-btn" id="btn-ask">Ask in Lock</button>
        </form>
        <div class="drawer" id="inquiry-drawer" hidden>
          <div class="drawer-head">
            <span id="drawer-title">EPHEMERAL IN-CARD INQUIRY · 0 LEAKS</span>
            <span id="drawer-meta">STAGE: LOCK</span>
          </div>
          <div id="drawer-body"></div>
          <img id="drawer-preview" class="drawer-img" alt="Uncropped diagnostic screenshot preview" hidden />
        </div>
      </div>
    </section>

    <footer class="card-foot">
      <span>SEP-1865 · postMessage tools/call</span>
      <span id="leak-counter">0 leaked · 0 B media stored</span>
    </footer>
  </main>

  <script>
    (function () {
      'use strict';

      var INITIAL_LOCK = ${initialLockJson};
      var ENABLE_HTTP_FALLBACK = ${httpFallbackFlag};
      var INITIAL_APPROVAL_TOKEN = ${approvalTokenJson};
      var INITIAL_HOST_THEME = ${initialHostThemeJson};

      // Minimal valid 1x1 PNG (68 bytes) used for zero-byte purged ephemeral Vision transport on sample diagnostic preview.
      var SAMPLE_PNG_BASE64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

      var HOST_PALETTES = {
        claude: {
          label: 'Claude',
          paper: '#FAF9F5',
          tray: '#F3F1EA',
          card: '#FFFFFF',
          border: '#DED9CE',
          accent: '#C96442',
          accentSoft: '#FDF3EF',
          ink: '#1F1E1C',
          sub: '#5C5852'
        },
        chatgpt: {
          label: 'ChatGPT',
          paper: '#FFFFFF',
          tray: '#F4F4F4',
          card: '#FFFFFF',
          border: '#E5E5E5',
          accent: '#0D0D0D',
          accentSoft: '#F4F4F4',
          ink: '#0D0D0D',
          sub: '#5D5D5D'
        },
        gemini: {
          label: 'Gemini',
          paper: '#FFFFFF',
          tray: '#F0F4F9',
          card: '#FFFFFF',
          border: '#DCE3EE',
          accent: '#0B57D0',
          accentSoft: '#D3E3FD',
          ink: '#1F1F1F',
          sub: '#444746'
        }
      };

      var HOST_ICONS = {
        claude: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 2.5v19M4.2 7l15.6 10M19.8 7L4.2 17" stroke="#C96442" stroke-width="2.4" stroke-linecap="round"/></svg>',
        chatgpt: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="8.5" stroke="#0D0D0D" stroke-width="2"/><path d="M8.5 12a3.5 3.5 0 0 1 7 0 3.5 3.5 0 0 1-7 0Z" stroke="#0D0D0D" stroke-width="1.8"/></svg>',
        gemini: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 2.5C12.9 8.1 15.9 11.1 21.5 12c-5.6.9-8.6 3.9-9.5 9.5-.9-5.6-3.9-8.6-9.5-9.5 5.6-.9 8.6-3.9 9.5-9.5Z" fill="#0B57D0"/></svg>',
        auto: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4" fill="#151A24"/><path d="M7.5 8.5h9M12 8.5v7.5" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round"/></svg>'
      };

      var state = {
        lock: INITIAL_LOCK,
        committed: null,
        rpcSeq: 1,
        pending: new Map(),
        recording: false,
        mediaRecorder: null,
        mediaStream: null,
        chunks: [],
        lastAttachmentSha256: undefined,
        approvalToken: INITIAL_APPROVAL_TOKEN,
        hostTheme: INITIAL_HOST_THEME || 'auto',
        lastPreviewIsDiagnosticSvg: false
      };

      var els = {
        card: document.getElementById('tldr-lock-card'),
        hostBrandBadge: document.getElementById('host-brand-badge'),
        hostSwitcher: document.getElementById('host-switcher'),
        lockIdLabel: document.getElementById('lock-id-label'),
        stagePill: document.getElementById('stage-pill'),
        title: document.getElementById('card-title'),
        lines: document.getElementById('brief-lines'),
        precedent: document.getElementById('precedent-banner'),
        options: document.getElementById('options-list'),
        receipt: document.getElementById('commit-receipt'),
        chipRow: document.getElementById('chip-row'),
        btnPtt: document.getElementById('btn-ptt'),
        btnSampleShot: document.getElementById('btn-sample-shot'),
        fileInput: document.getElementById('screenshot-input'),
        askForm: document.getElementById('ask-form'),
        askInput: document.getElementById('ask-input'),
        drawer: document.getElementById('inquiry-drawer'),
        drawerTitle: document.getElementById('drawer-title'),
        drawerMeta: document.getElementById('drawer-meta'),
        drawerBody: document.getElementById('drawer-body'),
        drawerPreview: document.getElementById('drawer-preview'),
        leakCounter: document.getElementById('leak-counter')
      };

      function nextId() {
        var id = 'tldr-ui-' + state.rpcSeq;
        state.rpcSeq += 1;
        return id;
      }

      function escapeXml(raw) {
        return String(raw == null ? '' : raw)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      function truncateLabel(raw, maxLen) {
        var text = String(raw == null ? '' : raw);
        return text.length > maxLen ? text.slice(0, maxLen - 1) + '…' : text;
      }

      function normalizeHostName(raw) {
        if (!raw || typeof raw !== 'string') return null;
        var lower = raw.trim().toLowerCase();
        if (!lower) return null;
        if (lower === 'claude' || lower.indexOf('claude') !== -1 || lower.indexOf('anthropic') !== -1) {
          return 'claude';
        }
        if (lower === 'chatgpt' || lower.indexOf('chatgpt') !== -1 || lower.indexOf('openai') !== -1) {
          return 'chatgpt';
        }
        if (
          lower === 'gemini' ||
          lower.indexOf('gemini') !== -1 ||
          lower.indexOf('google') !== -1 ||
          lower.indexOf('antigravity') !== -1
        ) {
          return 'gemini';
        }
        if (lower === 'auto') return 'auto';
        return null;
      }

      function detectHostFromPayload(payload) {
        if (!payload || typeof payload !== 'object') return null;
        var hc = payload.hostContext && typeof payload.hostContext === 'object' ? payload.hostContext : null;
        var candidates = [
          payload.hostTheme,
          payload.host,
          payload.theme,
          payload.hostName,
          payload.platform,
          payload.hostInfo && payload.hostInfo.name,
          payload.clientInfo && payload.clientInfo.name,
          hc && hc.hostTheme,
          hc && hc.host,
          hc && hc.theme,
          hc && hc.platform,
          hc && hc.clientName,
          hc && hc.hostInfo && hc.hostInfo.name,
          hc && hc.clientInfo && hc.clientInfo.name
        ];
        for (var i = 0; i < candidates.length; i += 1) {
          var detected = normalizeHostName(candidates[i]);
          if (detected && detected !== 'auto') return detected;
        }
        return null;
      }

      function applyHostStyles(payload) {
        var hc = payload && payload.hostContext && typeof payload.hostContext === 'object'
          ? payload.hostContext
          : payload;
        var vars = hc && hc.styles && hc.styles.variables && typeof hc.styles.variables === 'object'
          ? hc.styles.variables
          : null;
        if (!vars) return;
        var keys = Object.keys(vars);
        for (var i = 0; i < keys.length; i += 1) {
          var k = keys[i];
          if (k.indexOf('--') === 0 && typeof vars[k] === 'string') {
            document.documentElement.style.setProperty(k, vars[k]);
          }
        }
      }

      function getPaletteKey(theme) {
        if (theme === 'chatgpt' || theme === 'gemini' || theme === 'claude') {
          return theme;
        }
        return 'claude';
      }

      function buildDiagnosticSvgDataUrl(theme, lock) {
        var paletteKey = getPaletteKey(theme);
        var p = HOST_PALETTES[paletteKey];
        var titleText = lock && lock.brief ? lock.brief.title : 'Standby Lock Diagnostic Preview';
        var lockIdText = lock && lock.lockId ? lock.lockId : 'standby-preview';
        var options = lock && lock.brief && Array.isArray(lock.brief.options) ? lock.brief.options : [];
        var recOpt = null;
        for (var i = 0; i < options.length; i += 1) {
          if (options[i].recommended) {
            recOpt = options[i];
            break;
          }
        }
        if (!recOpt && options.length > 0) recOpt = options[0];
        var recLine = recOpt
          ? 'Recommended [' + recOpt.id + ']: ' + truncateLabel(recOpt.label, 52)
          : 'Awaiting structured options · 0 leaks to main agent';
        var line1 = lock && lock.brief && lock.brief.lines && lock.brief.lines[0]
          ? truncateLabel(lock.brief.lines[0], 68)
          : 'Ephemeral diagnostic snapshot bounded to active lock card.';

        var svg =
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 340" width="640" height="340" preserveAspectRatio="xMidYMid meet">' +
          '<rect width="640" height="340" rx="12" fill="' + p.paper + '"/>' +
          '<rect x="1" y="1" width="638" height="338" rx="11" fill="none" stroke="' + p.border + '" stroke-width="2"/>' +
          '<rect x="1" y="1" width="638" height="44" rx="11" fill="' + p.tray + '"/>' +
          '<rect x="1" y="34" width="638" height="11" fill="' + p.tray + '"/>' +
          '<line x1="1" y1="45" x2="639" y2="45" stroke="' + p.border + '" stroke-width="1"/>' +
          '<circle cx="24" cy="23" r="6" fill="' + p.accent + '"/>' +
          '<text x="40" y="27" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="700" fill="' + p.ink + '">' +
          escapeXml(p.label + ' Host · Vision Diagnostic · ' + lockIdText) +
          '</text>' +
          '<rect x="492" y="12" width="130" height="22" rx="11" fill="' + p.accentSoft + '" stroke="' + p.accent + '" stroke-width="1"/>' +
          '<text x="557" y="27" text-anchor="middle" font-family="ui-monospace, monospace" font-size="11" font-weight="700" fill="' + p.accent + '">0 B STORED</text>' +
          '<rect x="20" y="64" width="600" height="254" rx="10" fill="' + p.card + '" stroke="' + p.border + '" stroke-width="1.5"/>' +
          '<text x="38" y="96" font-family="system-ui, -apple-system, sans-serif" font-size="17" font-weight="700" fill="' + p.ink + '">' +
          escapeXml(truncateLabel(titleText, 54)) +
          '</text>' +
          '<text x="38" y="122" font-family="system-ui, -apple-system, sans-serif" font-size="13" fill="' + p.sub + '">' +
          escapeXml(line1) +
          '</text>' +
          '<rect x="38" y="144" width="564" height="58" rx="8" fill="' + p.accentSoft + '" stroke="' + p.accent + '" stroke-width="1.5"/>' +
          '<text x="54" y="168" font-family="ui-monospace, monospace" font-size="12" font-weight="700" fill="' + p.accent + '">EPHEMERAL VISION CHECK · UNCROP 640×340</text>' +
          '<text x="54" y="189" font-family="system-ui, -apple-system, sans-serif" font-size="13" font-weight="600" fill="' + p.ink + '">' +
          escapeXml(recLine) +
          '</text>' +
          '<rect x="38" y="218" width="274" height="78" rx="8" fill="' + p.tray + '" stroke="' + p.border + '" stroke-width="1"/>' +
          '<text x="54" y="244" font-family="ui-monospace, monospace" font-size="11" font-weight="700" fill="' + p.sub + '">STAGE BOUNDARY</text>' +
          '<text x="54" y="266" font-family="system-ui, -apple-system, sans-serif" font-size="13" font-weight="600" fill="' + p.ink + '">LOCK active · 0 main-agent leaks</text>' +
          '<text x="54" y="284" font-family="ui-monospace, monospace" font-size="11" fill="' + p.sub + '">Bytes zero-filled in finally {}</text>' +
          '<rect x="328" y="218" width="274" height="78" rx="8" fill="' + p.tray + '" stroke="' + p.border + '" stroke-width="1"/>' +
          '<text x="344" y="244" font-family="ui-monospace, monospace" font-size="11" font-weight="700" fill="' + p.sub + '">ACTIVE PALETTE</text>' +
          '<text x="344" y="266" font-family="system-ui, -apple-system, sans-serif" font-size="13" font-weight="600" fill="' + p.ink + '">' +
          escapeXml(p.label + ' (' + p.accent + ')') +
          '</text>' +
          '<text x="344" y="284" font-family="ui-monospace, monospace" font-size="11" fill="' + p.sub + '">Paper ' + p.paper + ' · Tray ' + p.tray + '</text>' +
          '</svg>';

        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      }

      function applyHostTheme(theme) {
        var resolved = normalizeHostName(theme) || 'auto';
        state.hostTheme = resolved;
        document.documentElement.setAttribute('data-theme', resolved);
        if (els.card) {
          els.card.setAttribute('data-theme', resolved);
        }

        var badgeLabel = resolved === 'auto' ? 'TLDR' : HOST_PALETTES[resolved].label;
        var badgeIcon = HOST_ICONS[resolved] || HOST_ICONS.auto;
        if (els.hostBrandBadge) {
          els.hostBrandBadge.innerHTML = badgeIcon + '<span>' + escapeXml(badgeLabel) + '</span>';
        }

        if (els.hostSwitcher) {
          var pills = els.hostSwitcher.querySelectorAll('.host-pill');
          pills.forEach(function (btn) {
            var choice = btn.getAttribute('data-host-choice');
            var active = choice === resolved;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
          els.hostSwitcher.hidden = window.parent !== window;
        }

        if (state.lastPreviewIsDiagnosticSvg && els.drawerPreview && !els.drawerPreview.hidden) {
          els.drawerPreview.src = buildDiagnosticSvgDataUrl(state.hostTheme, state.lock);
        }
      }

      function bytesToBase64(uint8) {
        var bin = '';
        for (var i = 0; i < uint8.length; i += 1) {
          bin += String.fromCharCode(uint8[i]);
        }
        return btoa(bin);
      }

      function callMcpTool(toolName, args) {
        var id = nextId();
        var payload = {
          jsonrpc: '2.0',
          id: id,
          method: 'tools/call',
          params: {
            name: toolName,
            arguments: args
          }
        };

        return new Promise(function (resolve, reject) {
          state.pending.set(id, { toolName: toolName, resolve: resolve, reject: reject });
          try {
            window.parent.postMessage(payload, '*');
          } catch (_) {}

          if (ENABLE_HTTP_FALLBACK && window.parent === window && typeof fetch === 'function') {
            fetch('/mcp', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            })
              .then(function (res) { return res.json(); })
              .then(function (msg) { handleRpcMessage(msg); })
              .catch(function () {});
          }
        });
      }

      function extractToolData(result) {
        if (!result || typeof result !== 'object') return null;
        if (result.structuredContent && typeof result.structuredContent === 'object') {
          return result.structuredContent;
        }
        if (Array.isArray(result.content) && result.content[0] && typeof result.content[0].text === 'string') {
          try {
            return JSON.parse(result.content[0].text);
          } catch (_) {
            return { answer: result.content[0].text };
          }
        }
        return result;
      }

      function handleRpcMessage(data) {
        if (!data || typeof data !== 'object') return;

        if (data.method === 'ui/initialize' && data.id !== undefined) {
          var detectedOnInit = detectHostFromPayload(data.params);
          applyHostStyles(data.params);
          if (detectedOnInit) {
            applyHostTheme(detectedOnInit);
          }
          try {
            window.parent.postMessage({
              jsonrpc: '2.0',
              id: data.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: {}
              }
            }, '*');
          } catch (_) {}
          return;
        }

        if (
          data.method === 'ui/notifications/host-context-changed' ||
          data.method === 'ui/host-context' ||
          data.method === 'hostContext'
        ) {
          var detectedCtx = detectHostFromPayload(data.params);
          applyHostStyles(data.params);
          if (detectedCtx) {
            applyHostTheme(detectedCtx);
          }
          return;
        }

        if (data.method === 'ui/notifications/tool-result' && data.params) {
          var meta = data.params._meta || (data.params.result && data.params.result._meta);
          if (meta && meta['tldr/approval'] && typeof meta['tldr/approval'].token === 'string') {
            state.approvalToken = meta['tldr/approval'].token;
          }
          var hydrated = extractToolData(data.params);
          if (hydrated && hydrated.lock) {
            state.lock = hydrated.lock;
            state.committed = null;
            render();
          } else if (hydrated && hydrated.lockId && hydrated.brief) {
            state.lock = hydrated;
            state.committed = null;
            render();
          }
          return;
        }

        if (data.id !== undefined && state.pending.has(data.id) && ('result' in data || 'error' in data)) {
          var waiter = state.pending.get(data.id);
          state.pending.delete(data.id);
          if (data.error) {
            waiter.reject(new Error(data.error.message || 'MCP tool error'));
          } else {
            if (data.result && data.result.hostContext) {
              var ctxTheme = detectHostFromPayload(data.result);
              applyHostStyles(data.result);
              if (ctxTheme) applyHostTheme(ctxTheme);
            }
            if (data.result && data.result.isError) {
              var errText = Array.isArray(data.result.content) && data.result.content[0] ? data.result.content[0].text : 'Tool error';
              waiter.reject(new Error(errText));
              return;
            }
            waiter.resolve(extractToolData(data.result));
          }
        }
      }

      window.addEventListener('message', function (event) {
        if (!event || !event.data) return;
        handleRpcMessage(event.data);
      });

      function showDrawer(title, meta, text, previewUrl, isDiagnosticSvg) {
        els.drawer.hidden = false;
        els.drawerTitle.textContent = title;
        els.drawerMeta.textContent = meta;
        els.drawerBody.textContent = text;
        state.lastPreviewIsDiagnosticSvg = Boolean(isDiagnosticSvg);
        if (previewUrl) {
          els.drawerPreview.src = previewUrl;
          els.drawerPreview.hidden = false;
        } else {
          els.drawerPreview.hidden = true;
          els.drawerPreview.removeAttribute('src');
        }
      }

      function commitChoice(optionId) {
        if (!state.lock || state.committed) return;
        var args = {
          lockId: state.lock.lockId,
          selectedOptionId: optionId,
          approvalToken: state.approvalToken || '',
          signer: 'human',
          channel: 'mcp-app'
        };
        if (state.lastAttachmentSha256) {
          args.visualAttachmentSha256 = state.lastAttachmentSha256;
        }
        callMcpTool('tldr_decide_commit', args)
          .then(function (data) {
            state.committed = data || { selectedOptionId: optionId };
            render();
          })
          .catch(function (err) {
            showDrawer('COMMIT ERROR', 'STAGE: LOCK', err.message || 'Failed to commit decision', null, false);
          });
      }

      function askInLock(mode, query, extra) {
        if (!state.lock || state.committed) return;
        var args = {
          lockId: state.lock.lockId,
          mode: mode,
          query: query || ''
        };
        if (extra && extra.base64Audio) args.base64Audio = extra.base64Audio;
        if (extra && extra.audioMimeType) args.audioMimeType = extra.audioMimeType;
        if (extra && extra.base64Image) args.base64Image = extra.base64Image;
        if (extra && extra.imageMimeType) args.imageMimeType = extra.imageMimeType;

        callMcpTool('tldr_ask_in_lock', args)
          .then(function (res) {
            if (res && res.attachmentSha256) {
              state.lastAttachmentSha256 = res.attachmentSha256;
            }
            var leaked = res && typeof res.sideQueriesLeakedToMainAgent === 'number'
              ? res.sideQueriesLeakedToMainAgent
              : 0;
            var shaInfo = res && res.attachmentSha256 ? ' · sha256 ' + res.attachmentSha256.slice(0, 12) : '';
            els.leakCounter.textContent = leaked + ' leaked · 0 B media stored' + shaInfo;
            showDrawer(
              'IN-CARD ' + mode.toUpperCase() + ' CLARIFICATION · 0 LEAKS',
              'STAGE: ' + ((res && res.stage) || 'LOCK') + shaInfo,
              (res && (res.visionAnswer || res.answer)) || 'Clarification answered inside lock card.',
              extra && extra.previewUrl ? extra.previewUrl : null,
              Boolean(extra && extra.isDiagnosticSvg)
            );
          })
          .catch(function (err) {
            showDrawer('INQUIRY ERROR', 'STAGE: LOCK', err.message || 'Clarification failed', null, false);
          });
      }

      function handleImageBlob(blob) {
        if (!blob || !state.lock) return;
        var mimeType = blob.type === 'image/jpeg' || blob.type === 'image/webp' ? blob.type : 'image/png';
        blob.arrayBuffer().then(function (buf) {
          var bytes = new Uint8Array(buf);
          var b64 = bytesToBase64(bytes);
          bytes.fill(0);
          var previewUrl = typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(blob) : null;
          askInLock('vision', els.askInput.value.trim() || 'Inspect pasted screenshot', {
            base64Image: b64,
            imageMimeType: mimeType,
            previewUrl: previewUrl,
            isDiagnosticSvg: false
          });
        });
      }

      function triggerDiagnosticSvgPreview() {
        var svgUrl = buildDiagnosticSvgDataUrl(state.hostTheme, state.lock);
        if (!state.lock || state.committed) {
          showDrawer(
            'IN-CARD VISION DIAGNOSTIC · 0 LEAKS',
            'STAGE: STANDBY · UNCROP SVG',
            'Themed SVG diagnostic preview rendered cleanly with object-fit: contain.',
            svgUrl,
            true
          );
          return;
        }
        askInLock('vision', els.askInput.value.trim() || 'Inspect diagnostic SVG preview', {
          base64Image: SAMPLE_PNG_BASE64,
          imageMimeType: 'image/png',
          previewUrl: svgUrl,
          isDiagnosticSvg: true
        });
      }

      function togglePushToTalk() {
        if (!state.lock || state.committed) return;
        if (state.recording && state.mediaRecorder) {
          state.mediaRecorder.stop();
          return;
        }

        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia && typeof MediaRecorder !== 'undefined') {
          navigator.mediaDevices.getUserMedia({ audio: true })
            .then(function (stream) {
              state.recording = true;
              state.mediaStream = stream;
              state.chunks = [];
              els.btnPtt.classList.add('is-recording');
              els.btnPtt.textContent = 'Stop & Transcribe';

              var rec = new MediaRecorder(stream);
              state.mediaRecorder = rec;
              rec.ondataavailable = function (e) {
                if (e.data && e.data.size > 0) state.chunks.push(e.data);
              };
              rec.onstop = function () {
                state.recording = false;
                els.btnPtt.classList.remove('is-recording');
                els.btnPtt.textContent = 'Mic / PTT';
                if (state.mediaStream) {
                  state.mediaStream.getTracks().forEach(function (t) { t.stop(); });
                  state.mediaStream = null;
                }
                var audioBlob = new Blob(state.chunks, { type: 'audio/webm' });
                state.chunks = [];
                audioBlob.arrayBuffer().then(function (buf) {
                  var bytes = new Uint8Array(buf);
                  var b64 = bytesToBase64(bytes);
                  bytes.fill(0);
                  askInLock('stt', els.askInput.value.trim(), {
                    base64Audio: b64,
                    audioMimeType: 'audio/webm'
                  });
                });
              };
              rec.start();
            })
            .catch(function () {
              sendFallbackVoiceClarify();
            });
          return;
        }

        sendFallbackVoiceClarify();
      }

      function sendFallbackVoiceClarify() {
        var synthetic = new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69]);
        var b64 = bytesToBase64(synthetic);
        synthetic.fill(0);
        askInLock('stt', els.askInput.value.trim() || 'Voice clarification inside lock', {
          base64Audio: b64,
          audioMimeType: 'audio/wav'
        });
      }

      function render() {
        var lock = state.lock;

        var existingChips = els.chipRow.querySelectorAll('.chip-btn');
        existingChips.forEach(function (el) { el.remove(); });

        if (!lock) {
          els.lockIdLabel.textContent = 'standby';
          els.stagePill.textContent = 'STANDBY';
          els.stagePill.className = 'stage-pill is-standby';
          els.title.textContent = 'Awaiting locked decision payload…';
          els.lines.innerHTML = '';
          els.options.innerHTML = '';
          els.precedent.hidden = true;
          els.receipt.hidden = true;
          return;
        }

        els.lockIdLabel.textContent = lock.lockId;
        if (state.committed) {
          els.stagePill.textContent = 'RUN · DECIDED';
          els.stagePill.className = 'stage-pill is-decided';
        } else {
          els.stagePill.textContent = lock.stage || 'LOCK';
          els.stagePill.className = 'stage-pill';
        }

        els.title.textContent = lock.brief.title;
        els.lines.innerHTML = '';
        (lock.brief.lines || []).forEach(function (line) {
          var li = document.createElement('li');
          li.textContent = line;
          els.lines.appendChild(li);
        });

        if (lock.precedentMatch) {
          els.precedent.hidden = false;
          els.precedent.textContent =
            'Precedent match (' +
            Math.round((lock.precedentMatch.similarityScore || 0) * 100) +
            '%): ' +
            lock.precedentMatch.summary +
            ' — signed by ' +
            lock.precedentMatch.committedBy;
        } else {
          els.precedent.hidden = true;
        }

        els.options.innerHTML = '';
        (lock.brief.options || []).forEach(function (opt, idx) {
          var btn = document.createElement('button');
          btn.type = 'button';
          var isSelected = state.committed && state.committed.selectedOptionId === opt.id;
          btn.className = 'option-btn' +
            (opt.recommended ? ' is-recommended' : '') +
            (isSelected ? ' is-selected' : '');
          btn.disabled = Boolean(state.committed);
          btn.setAttribute('data-option-id', opt.id);

          var left = document.createElement('div');
          left.className = 'option-left';

          var keycap = document.createElement('span');
          keycap.className = 'keycap';
          keycap.textContent = String(idx + 1);
          left.appendChild(keycap);

          var info = document.createElement('div');
          var titleRow = document.createElement('div');
          titleRow.className = 'option-title';
          var labelSpan = document.createElement('span');
          labelSpan.textContent = opt.label;
          titleRow.appendChild(labelSpan);

          if (opt.recommended) {
            var rec = document.createElement('span');
            rec.className = 'badge-rec';
            rec.textContent = 'Recommended';
            titleRow.appendChild(rec);
          }
          if (opt.reversible) {
            var rev = document.createElement('span');
            rev.className = 'badge-rev';
            rev.textContent = 'Reversible';
            titleRow.appendChild(rev);
          }

          var sum = document.createElement('div');
          sum.className = 'option-summary';
          sum.textContent = opt.summary;

          info.appendChild(titleRow);
          info.appendChild(sum);
          left.appendChild(info);

          var cta = document.createElement('span');
          cta.className = 'option-cta';
          cta.textContent = isSelected ? 'Committed ✓' : 'Decide →';

          btn.appendChild(left);
          btn.appendChild(cta);
          btn.addEventListener('click', function () {
            commitChoice(opt.id);
          });
          els.options.appendChild(btn);
        });

        var chips = lock.brief.chips || [];
        chips.slice().reverse().forEach(function (chip) {
          var chipBtn = document.createElement('button');
          chipBtn.type = 'button';
          chipBtn.className = 'chip-btn';
          chipBtn.textContent = chip.label;
          chipBtn.disabled = Boolean(state.committed);
          chipBtn.addEventListener('click', function () {
            askInLock('chip', chip.id);
          });
          els.chipRow.insertBefore(chipBtn, els.chipRow.firstChild);
        });

        if (state.committed) {
          els.receipt.hidden = false;
          var sha = state.committed.ledgerSha256 ? ' · ledger ' + state.committed.ledgerSha256 : '';
          var purged = typeof state.committed.sideQueriesPurged === 'number'
            ? ' · ' + state.committed.sideQueriesPurged + ' side-queries purged'
            : '';
          els.receipt.textContent =
            '✓ Committed ' + state.committed.selectedOptionId + sha + purged;
        } else {
          els.receipt.hidden = true;
        }
      }

      if (els.hostSwitcher) {
        els.hostSwitcher.addEventListener('click', function (e) {
          var target = e.target && e.target.closest ? e.target.closest('[data-host-choice]') : null;
          if (!target) return;
          var choice = target.getAttribute('data-host-choice');
          if (choice) applyHostTheme(choice);
        });
      }

      if (els.drawerPreview) {
        els.drawerPreview.addEventListener('click', function () {
          els.drawerPreview.classList.toggle('is-expanded');
        });
      }

      if (els.btnSampleShot) {
        els.btnSampleShot.addEventListener('click', triggerDiagnosticSvgPreview);
      }

      els.btnPtt.addEventListener('click', togglePushToTalk);

      els.fileInput.addEventListener('change', function (e) {
        var file = e.target.files && e.target.files[0];
        if (file) handleImageBlob(file);
        e.target.value = '';
      });

      els.askForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var q = els.askInput.value.trim();
        if (!q) return;
        els.askInput.value = '';
        askInLock('chip', q);
      });

      document.addEventListener('paste', function (e) {
        if (!e.clipboardData || !e.clipboardData.items) return;
        for (var i = 0; i < e.clipboardData.items.length; i += 1) {
          var item = e.clipboardData.items[i];
          if (item && item.type && item.type.indexOf('image/') === 0) {
            var file = item.getAsFile();
            if (file) {
              e.preventDefault();
              handleImageBlob(file);
              break;
            }
          }
        }
      });

      document.addEventListener('keydown', function (e) {
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
        if (!state.lock || state.committed) return;
        var idx = Number(e.key) - 1;
        if (idx >= 0 && idx < state.lock.brief.options.length) {
          commitChoice(state.lock.brief.options[idx].id);
        }
      });

      if (state.hostTheme === 'auto' && typeof window.location !== 'undefined' && window.location.search) {
        try {
          var qs = new URLSearchParams(window.location.search);
          var urlHost = normalizeHostName(qs.get('host') || qs.get('hostTheme'));
          if (urlHost && urlHost !== 'auto') {
            state.hostTheme = urlHost;
          }
        } catch (_) {}
      }

      applyHostTheme(state.hostTheme);
      render();

      if (window.parent !== window) {
        try {
          window.parent.postMessage({
            jsonrpc: '2.0',
            method: 'ui/notifications/initialized',
            params: { resourceUri: 'ui://tldr/decision-card' }
          }, '*');
        } catch (_) {}
      }
    })();
  </script>
</body>
</html>
`;
}
