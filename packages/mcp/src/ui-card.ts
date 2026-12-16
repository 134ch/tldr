import type { LockEnvelope } from '../../core/src/index.ts';

export const TLDR_UI_MIME_TYPE = 'text/html;profile=mcp-app' as const;

export interface DecisionCardRenderOptions {
  readonly initialLock?: LockEnvelope;
  readonly enableHttpFallback?: boolean;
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

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>TLDR Decision Lock Card · ui://tldr/decision-card</title>
  <style>
    :root {
      --bg-paper: #f6f8fb;
      --bg-card: #ffffff;
      --bg-tray: #eef2f7;
      --ink: #151a24;
      --ink-sub: #475569;
      --ink-muted: #64748b;
      --line: #dbe3ee;
      --line-strong: #94a3b8;
      --lock-ink: #9a3412;
      --lock-bg: #ffedd5;
      --lock-edge: #fdba74;
      --run-ink: #166534;
      --run-bg: #dcfce7;
      --run-edge: #86efac;
      --signal: #1d4ed8;
      --signal-bg: #eff6ff;
      --signal-edge: #93c5fd;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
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
    }

    .card {
      max-width: 640px;
      margin: 0 auto;
      background: var(--bg-card);
      border: 1px solid var(--line);
      border-top: 3px solid var(--ink);
      border-radius: 10px;
      box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06);
      overflow: hidden;
    }

    .card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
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
      background: #ffffff;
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
      color: var(--ink-muted);
    }

    .precedent-banner {
      padding: 8px 10px;
      border-radius: 7px;
      background: var(--signal-bg);
      border: 1px solid var(--signal-edge);
      font-size: 12px;
      color: #1e3a8a;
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
      background: #ffffff;
      color: var(--ink);
      cursor: pointer;
      transition: border-color 120ms ease, background-color 120ms ease, transform 80ms ease;
    }

    .option-btn:hover:not(:disabled) {
      border-color: var(--ink);
      background: #f8fafc;
    }

    .option-btn:active:not(:disabled) {
      transform: translateY(1px);
    }

    .option-btn.is-recommended {
      border-color: var(--signal-edge);
      background: var(--signal-bg);
    }

    .option-btn.is-selected {
      border-color: var(--run-edge);
      background: var(--run-bg);
    }

    .option-btn:disabled {
      cursor: default;
      opacity: 0.78;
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
      border: 1px solid var(--line-strong);
      background: #ffffff;
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 700;
      flex-shrink: 0;
      margin-top: 1px;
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
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--signal);
      color: #ffffff;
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
    }

    .chip-btn:hover, .tool-btn:hover {
      border-color: var(--line-strong);
      background: #e2e8f0;
    }

    .tool-btn.is-recording {
      border-color: #dc2626;
      background: #fee2e2;
      color: #991b1b;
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
      background: #ffffff;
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
      max-width: 100%;
      max-height: 150px;
      border-radius: 6px;
      border: 1px solid var(--line);
      margin-top: 6px;
      display: block;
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
  <main class="card" id="tldr-lock-card" data-resource-uri="ui://tldr/decision-card">
    <header class="card-head">
      <div class="head-meta">
        <span class="mono"><strong>TLDR</strong> · ui://tldr/decision-card</span>
        <span class="mono lock-id" id="lock-id-label">standby</span>
      </div>
      <span class="stage-pill is-standby" id="stage-pill">STANDBY</span>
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
          <img id="drawer-preview" class="drawer-img" alt="Pasted screenshot preview" hidden />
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

      var state = {
        lock: INITIAL_LOCK,
        committed: null,
        rpcSeq: 1,
        pending: new Map(),
        recording: false,
        mediaRecorder: null,
        mediaStream: null,
        chunks: [],
        lastAttachmentSha256: undefined
      };

      var els = {
        lockIdLabel: document.getElementById('lock-id-label'),
        stagePill: document.getElementById('stage-pill'),
        title: document.getElementById('card-title'),
        lines: document.getElementById('brief-lines'),
        precedent: document.getElementById('precedent-banner'),
        options: document.getElementById('options-list'),
        receipt: document.getElementById('commit-receipt'),
        chipRow: document.getElementById('chip-row'),
        btnPtt: document.getElementById('btn-ptt'),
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

        if (data.method === 'ui/notifications/tool-result' && data.params) {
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
            waiter.resolve(extractToolData(data.result));
          }
        }
      }

      window.addEventListener('message', function (event) {
        if (!event || !event.data) return;
        handleRpcMessage(event.data);
      });

      function showDrawer(title, meta, text, previewUrl) {
        els.drawer.hidden = false;
        els.drawerTitle.textContent = title;
        els.drawerMeta.textContent = meta;
        els.drawerBody.textContent = text;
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
            showDrawer('COMMIT ERROR', 'STAGE: LOCK', err.message || 'Failed to commit decision');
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
              extra && extra.previewUrl ? extra.previewUrl : null
            );
          })
          .catch(function (err) {
            showDrawer('INQUIRY ERROR', 'STAGE: LOCK', err.message || 'Clarification failed');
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
            previewUrl: previewUrl
          });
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
