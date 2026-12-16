// TLDR Interactive Tri-Modal Playground Engine (Pure Vanilla JS)
(function () {
  "use strict";

  const LEDGER_STORAGE_KEY = "tldr_playground_ledger_v1";

  const SURFACES = {
    mcp: {
      transport: "MCP Apps (SEP-1865) · ui://decision-card",
      header: "Claude / ChatGPT · SEP-1865 Sandboxed Frame"
    },
    slack: {
      transport: "Slack Block Kit · signed webhook -> chat.update",
      header: "#eng-architecture · TLDR Bot [APP]"
    },
    telegram: {
      transport: "Telegram Bot API · InlineKeyboard + editMessageText",
      header: "Core Ops Group · @TLDRDecisionBot"
    },
    github: {
      transport: "GitHub App · Signed SVG Badges + Merge Check API",
      header: "134ch/api-core · pull/412 · tldr[bot]"
    },
    cli: {
      transport: "Local Terminal TUI · stdio MCP + clipboard/mic",
      header: "tty1 · npx @134ch/tldr watch --repo ."
    }
  };

  const SCENARIOS = {
    "pr-auth": {
      label: "PR #412 Auth Session",
      sourceWords: 418,
      trimmedWords: 34,
      decisions: [
        {
          id: "auth-session-store",
          title: "1. Session Revocation Strategy (PR #412)",
          brief: "Agent paused before writing src/middleware/auth.ts. Choose session storage across edge Workers.",
          ledgerHint: "Ledger match: 0 prior entries",
          options: [
            {
              key: "A",
              label: "Redis / Upstash Session Index",
              recommended: true,
              desc: "Adds 1.8ms edge lookup, enables instant global logout and compromised-token kill switch.",
              payloadValue: "redis_session_index"
            },
            {
              key: "B",
              label: "Stateless Short-Lived JWT",
              recommended: false,
              desc: "Zero DB lookup cost, but leaked access tokens remain valid until 15m expiry.",
              payloadValue: "stateless_jwt_15m"
            }
          ],
          chips: {
            why: "Recommended A because /api/logout-all and admin session revocation are active routes in your repo. Stateless JWT would silently break immediate revocation.",
            blast: "Touches 2 files (src/middleware/auth.ts, wrangler.jsonc) and reuses existing REDIS_URL binding. Zero schema migration required.",
            precedent: "No conflicting ADR in Semantic Decision Ledger. Committing writes ADR-AUTH-01 for all future auth PRs."
          },
          voiceSimQuery: "Wait—does Option A force us to rotate existing user cookies right after deploy?",
          voiceSimAnswer: "No. Middleware falls back to verifying legacy cookies for 24h while issuing Redis-backed sessions on refresh."
        },
        {
          id: "rate-limit-policy",
          title: "2. Edge Brute-Force Rate Limiter",
          brief: "Login endpoint lacks per-IP throttling. Select where rate counters live during LOCK commit.",
          ledgerHint: "Depends on Decision #1",
          options: [
            {
              key: "A",
              label: "Durable Object Token Bucket",
              recommended: true,
              desc: "Strictly consistent per-IP limits with zero stale reads across PoPs.",
              payloadValue: "durable_object_bucket"
            },
            {
              key: "B",
              label: "Cloudflare KV Sliding Window",
              recommended: false,
              desc: "Cheaper at high scale, but eventual consistency (~60s) allows distributed bursts.",
              payloadValue: "kv_sliding_window"
            }
          ],
          chips: {
            why: "Recommended A because login brute-force protection requires atomic increments; KV eventual consistency leaves a 60s window open.",
            blast: "Adds 1 Durable Object class (AuthRateLimiter) exported from src/index.ts. Est. latency +2ms.",
            precedent: "Matches security baseline: auth gates prefer strong consistency over eventual KV."
          },
          voiceSimQuery: "What happens if the Durable Object exceeds free tier quota?",
          voiceSimAnswer: "TLDR Cloud fails open with a rate-warn header on auth health rather than locking out paying users."
        },
        {
          id: "audit-log-sink",
          title: "3. Failed Login Audit Retention",
          brief: "Final step before agent writes tests: pick GDPR-safe retention window for failed sign-in metadata.",
          ledgerHint: "GDPR Check Active",
          options: [
            {
              key: "A",
              label: "30-Day Hashed IP in EU D1 (weur)",
              recommended: true,
              desc: "Salted SHA-256 IP hash stored in Frankfurt D1; auto-purged after 30 days.",
              payloadValue: "d1_weur_30d_hashed"
            },
            {
              key: "B",
              label: "Stdout Logs Only (0-Day DB)",
              recommended: false,
              desc: "Zero persistent audit trail; harder to investigate credential-stuffing spikes.",
              payloadValue: "stdout_only"
            }
          ],
          chips: {
            why: "Recommended A preserves incident forensics while stripping raw PII IPs via daily rotating salt under GDPR Art. 5.",
            blast: "Creates 1 scheduled cron cleanup trigger in wrangler.jsonc.",
            precedent: "Consistent with GDPR-by-Design spec (0 raw PII persisted)."
          },
          voiceSimQuery: "Does D1 weur slow down APAC logins?",
          voiceSimAnswer: "Audit inserts run inside ctx.waitUntil() asynchronously, adding 0ms to user login response time."
        }
      ]
    },
    "db-mig": {
      label: "Prod DB Lock",
      sourceWords: 365,
      trimmedWords: 29,
      decisions: [
        {
          id: "mig-lock-strategy",
          title: "1. Alter 18M-Row Orders Table Safely",
          brief: "Agent detected NOT NULL column addition on orders. Raw ALTER TABLE would block production writes.",
          ledgerHint: "Safety Gate Triggered",
          options: [
            {
              key: "A",
              label: "Expand-Contract (Nullable -> Backfill)",
              recommended: true,
              desc: "Adds nullable column first, backfills in 5k batches, then enforces constraint.",
              payloadValue: "expand_contract_safe"
            },
            {
              key: "B",
              label: "Direct Maintenance Window Lock",
              recommended: false,
              desc: "Single migration file, locks checkout writes for ~45–90 seconds.",
              payloadValue: "direct_lock_maintenance"
            }
          ],
          chips: {
            why: "Recommended A guarantees zero checkout downtime during peak hours.",
            blast: "Splits 1 migration into 2 PR steps (0042a_add_col.sql, 0042b_constraint.sql).",
            precedent: "Ledger ADR-DB-02: Zero-downtime migrations mandatory on tables >1M rows."
          },
          voiceSimQuery: "How long will the 5k-row backfill script run in background?",
          voiceSimAnswer: "At 5,000 rows/sec throttled batching, 18M rows complete in ~60 minutes with <5% CPU overhead."
        },
        {
          id: "rollback-snapshot",
          title: "2. Pre-Flight Point-in-Time Snapshot",
          brief: "Confirm snapshot policy before CI executes migration job.",
          ledgerHint: "Final Verification",
          options: [
            {
              key: "A",
              label: "Auto-Snapshot + Dry-Run Checksum",
              recommended: true,
              desc: "Snapshots schema + verifies row counts on staging clone first.",
              payloadValue: "auto_snapshot_dryrun"
            },
            {
              key: "B",
              label: "Use Hourly Backup Only",
              recommended: false,
              desc: "Skips pre-flight clone; up to 55m RPO gap if backfill fails.",
              payloadValue: "hourly_backup_only"
            }
          ],
          chips: {
            why: "Recommended A prevents unverified batch scripts from touching live production rows.",
            blast: "Adds ~90s to CI pipeline before running migration worker.",
            precedent: "Matches standard prod safety gate."
          },
          voiceSimQuery: "Does the dry-run clone copy customer emails?",
          voiceSimAnswer: "No, schema-only + synthetic rows unless full masked snapshot is requested."
        }
      ]
    },
    "scope-guard": {
      label: "Scope Change",
      sourceWords: 512,
      trimmedWords: 38,
      decisions: [
        {
          id: "client-scope-fork",
          title: "1. Client Slack Request vs. Agreed SOW",
          brief: "Client requested a live multi-currency ROI calculator via voice note; SOW explicitly excludes calculators.",
          ledgerHint: "SOW Exclusion Matched",
          options: [
            {
              key: "A",
              label: "Lock as Phase 2 Change Order (+$450)",
              recommended: true,
              desc: "Posts neutral SOW-backed brief with 1-click client approval before agent builds.",
              payloadValue: "change_order_450"
            },
            {
              key: "B",
              label: "Absorb Inside Current Sprint",
              recommended: false,
              desc: "Agent begins implementation now; adds est. 6h unbilled engineering time.",
              payloadValue: "absorb_in_sprint"
            }
          ],
          chips: {
            why: "Recommended A protects sprint margin and removes awkward manual price pushback by citing SOW Section 3.2.",
            blast: "Holds feature branch generation until client taps Approve Change Order.",
            precedent: "Studio policy: out-of-scope interactive widgets route to Phase 2 card."
          },
          voiceSimQuery: "Can we show them a static preview screenshot first?",
          voiceSimAnswer: "Yes—drop or paste a wireframe screenshot inside this Lock card to attach visual bounds to the $450 quote."
        },
        {
          id: "handoff-channel",
          title: "2. Where to Deliver Client Approval Card",
          brief: "Select zero-login channel where client signs off.",
          ledgerHint: "Zero-Login Delivery",
          options: [
            {
              key: "A",
              label: "Telegram / Slack Bot + Signed Link",
              recommended: true,
              desc: "Client taps Approve directly inside existing chat or mobile link.",
              payloadValue: "chat_signed_link"
            },
            {
              key: "B",
              label: "Email PDF Addendum",
              recommended: false,
              desc: "Slower turnaround; requires manual follow-up before agent resumes.",
              payloadValue: "email_pdf_manual"
            }
          ],
          chips: {
            why: "Recommended A cuts client approval turnaround from days to minutes.",
            blast: "Generates signed HMAC URL expiring in 72h.",
            precedent: "No prior conflicts."
          },
          voiceSimQuery: "Is the client approval logged with timestamp for disputes?",
          voiceSimAnswer: "Yes—signed actor handle, timestamp, and exact SOW diff hash are written to the Decision Ledger."
        }
      ]
    }
  };

  let state = {
    scenarioKey: "pr-auth",
    customScenario: null,
    surface: "mcp",
    decisionIndex: 0,
    completed: false,
    visualConstraint: null,
    voiceTranscript: null,
    ledger: loadLedger()
  };

  // DOM References
  const el = {
    cliCmd: document.getElementById("cli-install-cmd"),
    btnCopyCli: document.getElementById("btn-copy-cli"),
    scenarioBtns: document.querySelectorAll("[data-scenario]"),
    surfaceBtns: document.querySelectorAll("[data-surface]"),
    btnToggleCustom: document.getElementById("btn-toggle-custom-trim"),
    customBox: document.getElementById("custom-trim-box"),
    customInput: document.getElementById("custom-trim-input"),
    btnRunCustom: document.getElementById("btn-run-custom-trim"),
    btnCloseCustom: document.getElementById("btn-close-custom-trim"),
    surfaceTransport: document.getElementById("surface-transport-label"),
    telTrimRatio: document.getElementById("tel-trim-ratio"),
    telQueuePos: document.getElementById("tel-queue-pos"),
    telLockState: document.getElementById("tel-lock-state"),
    activeLockCard: document.getElementById("active-lock-card"),
    completeCard: document.getElementById("queue-complete-card"),
    cardChannelHeader: document.getElementById("card-channel-header"),
    cardLedgerHint: document.getElementById("card-ledger-hint"),
    cardTitle: document.getElementById("card-title"),
    cardBrief: document.getElementById("card-brief"),
    prBadgeStrip: document.getElementById("pr-badge-strip"),
    prGateText: document.getElementById("pr-gate-text"),
    optionsContainer: document.getElementById("options-container"),
    chipsContainer: document.getElementById("speculative-chips"),
    btnMicHold: document.getElementById("btn-mic-hold"),
    btnMicSim: document.getElementById("btn-mic-sim"),
    micSupportTag: document.getElementById("mic-support-tag"),
    gdprBufferBadge: document.getElementById("gdpr-buffer-badge"),
    dropZone: document.getElementById("drop-zone"),
    imgInput: document.getElementById("img-upload-input"),
    btnSampleImg: document.getElementById("btn-sample-img"),
    visionStatusTag: document.getElementById("vision-status-tag"),
    ephemeralDrawer: document.getElementById("ephemeral-drawer"),
    ephemeralTag: document.getElementById("ephemeral-drawer-tag"),
    ephemeralImgWrap: document.getElementById("ephemeral-img-wrap"),
    ephemeralImgThumb: document.getElementById("ephemeral-img-thumb"),
    ephemeralImgMeta: document.getElementById("ephemeral-img-meta"),
    ephemeralImgFinding: document.getElementById("ephemeral-img-finding"),
    ephemeralAnswerText: document.getElementById("ephemeral-answer-text"),
    btnCloseEphemeral: document.getElementById("btn-close-ephemeral"),
    btnReplay: document.getElementById("btn-replay-scenario"),
    runStatus: document.getElementById("run-payload-status"),
    runJsonOutput: document.getElementById("run-json-output"),
    ledgerList: document.getElementById("ledger-list"),
    btnExportLedger: document.getElementById("btn-export-ledger"),
    btnResetDemo: document.getElementById("btn-reset-demo")
  };

  function loadLedger() {
    try {
      const raw = localStorage.getItem(LEDGER_STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  }

  function saveLedger() {
    try {
      localStorage.setItem(LEDGER_STORAGE_KEY, JSON.stringify(state.ledger));
    } catch (_) {
      // Ignore storage quota issues in private browsing
    }
  }

  function getActiveScenario() {
    return state.customScenario || SCENARIOS[state.scenarioKey];
  }

  function getActiveDecision() {
    const scen = getActiveScenario();
    return scen.decisions[state.decisionIndex] || null;
  }

  async function shortHash(input) {
    try {
      const data = new TextEncoder().encode(input);
      const buf = await crypto.subtle.digest("SHA-256", data);
      return Array.from(new Uint8Array(buf))
        .slice(0, 6)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    } catch (_) {
      let h = 2166136261;
      for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return (h >>> 0).toString(16).padStart(8, "0");
    }
  }

  function render() {
    const scen = getActiveScenario();
    const surf = SURFACES[state.surface];
    const dec = getActiveDecision();

    // Update active segmented buttons
    el.scenarioBtns.forEach((btn) => {
      const active = !state.customScenario && btn.dataset.scenario === state.scenarioKey;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    el.surfaceBtns.forEach((btn) => {
      const active = btn.dataset.surface === state.surface;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });

    el.surfaceTransport.textContent = surf.transport;
    el.cardChannelHeader.textContent = surf.header;

    const pct = Math.max(10, Math.round((1 - scen.trimmedWords / Math.max(1, scen.sourceWords)) * 100));
    el.telTrimRatio.textContent = `${scen.sourceWords} \u2192 ${scen.trimmedWords} words (-${pct}%)`;

    if (state.completed || !dec) {
      el.telQueuePos.textContent = `Done (${scen.decisions.length} / ${scen.decisions.length})`;
      el.telLockState.textContent = "RUN \u00b7 ALL COMMITTED";
      el.telLockState.className = "status-badge tag-run";
      el.activeLockCard.classList.add("hidden");
      el.completeCard.classList.remove("hidden");
    } else {
      el.telQueuePos.textContent = `Decision ${state.decisionIndex + 1} / ${scen.decisions.length}`;
      el.telLockState.textContent = "LOCKED \u00b7 AWAITING HUMAN";
      el.telLockState.className = "status-badge tag-lock";
      el.activeLockCard.classList.remove("hidden");
      el.completeCard.classList.add("hidden");

      el.cardLedgerHint.textContent = dec.ledgerHint;
      el.cardTitle.textContent = dec.title;
      el.cardBrief.textContent = dec.brief;

      // Show GitHub PR SVG badge preview when github tab selected
      if (state.surface === "github") {
        el.prBadgeStrip.classList.remove("hidden");
        el.prGateText.textContent = "tldr/decision: pending";
      } else {
        el.prBadgeStrip.classList.add("hidden");
      }

      // Render option keycaps
      el.optionsContainer.innerHTML = "";
      dec.options.forEach((opt) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `option-keycap ${opt.recommended ? "is-recommended" : ""}`;
        btn.id = `commit-opt-${opt.key.toLowerCase()}`;
        btn.innerHTML = `
          <div>
            <div class="option-top">
              <span class="option-title">${opt.key}. ${escapeHtml(opt.label)}</span>
              ${opt.recommended ? '<span class="rec-badge">Recommended</span>' : ""}
            </div>
            <div class="option-desc" style="margin-top:6px;">${escapeHtml(opt.desc)}</div>
          </div>
          <div class="option-commit-label">Commit ${opt.key} &amp; Run &rarr;</div>
        `;
        btn.addEventListener("click", () => handleCommit(opt));
        el.optionsContainer.appendChild(btn);
      });
    }

    renderLedger();
  }

  async function handleCommit(option) {
    const dec = getActiveDecision();
    if (!dec) return;

    const timestamp = new Date().toISOString();
    const hash = await shortHash(`${dec.id}:${option.payloadValue}:${timestamp}`);

    const payload = {
      protocol: "tldr/v1",
      state: "RUN",
      surface: state.surface,
      decision_id: dec.id,
      chosen_option: option.key,
      chosen_value: option.payloadValue,
      actor: "human_reviewer",
      ephemeral_side_queries_leaked: 0,
      gdpr_audio_bytes_persisted: 0,
      visual_constraint_bound: state.visualConstraint ? {
        dimensions: state.visualConstraint.dimensions,
        summary: state.visualConstraint.finding
      } : null,
      voice_constraint_note: state.voiceTranscript || null,
      ledger_sha256: hash,
      committed_at: timestamp
    };

    // Write clean commit to Decision Ledger
    state.ledger.unshift({
      hash,
      title: dec.title,
      choice: `${option.key}. ${option.label}`,
      surface: state.surface,
      hadVisual: Boolean(state.visualConstraint),
      hadVoice: Boolean(state.voiceTranscript),
      at: timestamp.slice(11, 19) + " UTC"
    });
    if (state.ledger.length > 8) state.ledger.pop();
    saveLedger();

    // Update RUN JSON Output
    el.runStatus.textContent = `Committed ${option.key} · Agent Resumed (${hash})`;
    el.runStatus.style.color = "#4ADE80";
    el.runJsonOutput.textContent = JSON.stringify(payload, null, 2);

    // Purge ephemeral audio & temp image state on DECIDE commit (GDPR-by-Design)
    clearEphemeralState();
    el.gdprBufferBadge.textContent = "GDPR Media Purged on Commit (0 B retained)";

    // Advance queue
    const scen = getActiveScenario();
    if (state.decisionIndex + 1 < scen.decisions.length) {
      state.decisionIndex += 1;
    } else {
      state.completed = true;
    }
    render();
  }

  function clearEphemeralState() {
    state.visualConstraint = null;
    state.voiceTranscript = null;
    el.ephemeralDrawer.classList.add("hidden");
    el.ephemeralImgWrap.classList.add("hidden");
    el.ephemeralAnswerText.textContent = "";
    el.visionStatusTag.textContent = "Vision Ready";
  }

  function showEphemeralAnswer(tag, text, imageObj) {
    el.ephemeralTag.textContent = tag;
    el.ephemeralAnswerText.textContent = text;
    if (imageObj) {
      el.ephemeralImgThumb.src = imageObj.dataUrl;
      el.ephemeralImgMeta.textContent = `${imageObj.name} (${imageObj.dimensions})`;
      el.ephemeralImgFinding.textContent = imageObj.finding;
      el.ephemeralImgWrap.classList.remove("hidden");
    } else {
      el.ephemeralImgWrap.classList.add("hidden");
    }
    el.ephemeralDrawer.classList.remove("hidden");
  }

  function renderLedger() {
    if (!state.ledger.length) {
      el.ledgerList.innerHTML = '<div class="field-hint">No decisions committed yet in this session. Click any option above to write a signed entry.</div>';
      return;
    }
    el.ledgerList.innerHTML = state.ledger
      .map(
        (item) => `
      <div class="ledger-item">
        <span><strong>#${escapeHtml(item.hash)}</strong> &bull; ${escapeHtml(item.title)} &rarr; <span style="color:var(--phase-run);font-weight:700;">${escapeHtml(item.choice)}</span></span>
        <span style="color:var(--ink-muted);">${escapeHtml(item.surface)}${item.hadVoice ? " + STT" : ""}${item.hadVisual ? " + Img" : ""} &bull; ${escapeHtml(item.at)}</span>
      </div>`
      )
      .join("");
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // Scenario Switching
  el.scenarioBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.customScenario = null;
      state.scenarioKey = btn.dataset.scenario;
      state.decisionIndex = 0;
      state.completed = false;
      clearEphemeralState();
      el.gdprBufferBadge.textContent = "GDPR Audio Buffer: 0 B persisted";
      render();
    });
  });

  // Surface Switching
  el.surfaceBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.surface = btn.dataset.surface;
      render();
    });
  });

  // Copy CLI command
  el.btnCopyCli.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(el.cliCmd.textContent);
      el.btnCopyCli.textContent = "Copied";
      setTimeout(() => (el.btnCopyCli.textContent = "Copy"), 1400);
    } catch (_) {
      el.btnCopyCli.textContent = "Select text";
    }
  });

  // Custom Verbose Text -> Trimmed Lock Card
  el.btnToggleCustom.addEventListener("click", () => {
    el.customBox.classList.toggle("hidden");
  });

  el.btnCloseCustom.addEventListener("click", () => {
    el.customBox.classList.add("hidden");
  });

  el.btnRunCustom.addEventListener("click", () => {
    const raw = el.customInput.value.trim();
    if (!raw) {
      el.customInput.focus();
      return;
    }
    const words = raw.split(/\s+/).filter(Boolean);
    const sentences = raw.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
    const firstSentence = sentences[0] || raw.slice(0, 140);
    const orSplit = raw.split(/\bor\b|\bversus\b|\bvs\.?\b/i).map((p) => p.trim()).filter(Boolean);
    const optALabel = orSplit[0] ? orSplit[0].slice(0, 44) : "Proceed with Proposed Approach";
    const optBLabel = orSplit[1] ? orSplit[1].slice(0, 44) : "Require Narrower Scope Revision";

    state.customScenario = {
      label: "Custom Pasted Output",
      sourceWords: Math.max(words.length, 45),
      trimmedWords: 28,
      decisions: [
        {
          id: "custom-distilled-decision",
          title: "Distilled Fork from Pasted AI Prose",
          brief: firstSentence.length > 150 ? firstSentence.slice(0, 147) + "..." : firstSentence,
          ledgerHint: "Custom Trim · 1 Decision Locked",
          options: [
            {
              key: "A",
              label: optALabel,
              recommended: true,
              desc: "Primary path extracted from your pasted prompt; click chips, mic, or paste screenshot to verify before committing.",
              payloadValue: "custom_option_a"
            },
            {
              key: "B",
              label: optBLabel,
              recommended: false,
              desc: "Alternative branch extracted from pasted text; isolates choice cleanly for downstream execution.",
              payloadValue: "custom_option_b"
            }
          ],
          chips: {
            why: "Distilled from the opening proposition in your pasted prose while discarding filler context.",
            blast: `Reduced ${words.length} raw words down to a single deterministic fork without keeping intermediate prose.`,
            precedent: "Ready to record into your local Semantic Decision Ledger upon Commit."
          },
          voiceSimQuery: "Can I add a visual bug constraint to this custom decision?",
          voiceSimAnswer: "Yes—press Ctrl+V or click Sample Bug Shot to attach a screenshot inside this card before committing."
        }
      ]
    };
    state.decisionIndex = 0;
    state.completed = false;
    clearEphemeralState();
    el.customBox.classList.add("hidden");
    render();
  });

  // Speculative Context Chips
  el.chipsContainer.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-chip]");
    if (!btn) return;
    const dec = getActiveDecision();
    if (!dec) return;
    const mode = btn.dataset.chip;
    const text = dec.chips[mode] || "";
    showEphemeralAnswer(`SPECULATIVE CONTEXT (<50ms CACHE) · LOCK REMAINS ON #${state.decisionIndex + 1}`, text, null);
  });

  // Push-to-Talk Speech-to-Text (Real Web Speech API + Instant Sandbox Simulation)
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    el.micSupportTag.textContent = "Use Simulate (No Browser Mic API)";
  }

  let activeRec = null;
  el.btnMicHold.addEventListener("click", () => {
    const dec = getActiveDecision();
    if (!dec) return;
    if (!SpeechRec) {
      runSimulatedVoice(dec);
      return;
    }
    if (activeRec) {
      activeRec.stop();
      return;
    }
    try {
      activeRec = new SpeechRec();
      activeRec.lang = "en-US";
      activeRec.interimResults = false;
      activeRec.maxAlternatives = 1;
      el.btnMicHold.textContent = "Listening... Click to Stop";
      el.micSupportTag.textContent = "Streaming in-memory...";

      activeRec.onresult = (event) => {
        const transcript = event.results[0][0].transcript;
        state.voiceTranscript = transcript;
        el.gdprBufferBadge.textContent = "GDPR Audio Buffer: Transcribed & Freed (0 B saved)";
        showEphemeralAnswer(
          "SPEECH-TO-TEXT TRANSCRIPT · SCOPED TO ACTIVE LOCK",
          `You asked: "${transcript}" -> Answered in-card: Decision stays locked on "${dec.title}". Your constraint is attached to the final commit payload without polluting the parent thread.`,
          state.visualConstraint
        );
      };

      activeRec.onerror = () => {
        runSimulatedVoice(dec);
      };

      activeRec.onend = () => {
        activeRec = null;
        el.btnMicHold.textContent = "Hold / Click Mic";
        el.micSupportTag.textContent = "Mic Ready";
      };

      activeRec.start();
    } catch (_) {
      runSimulatedVoice(dec);
    }
  });

  el.btnMicSim.addEventListener("click", () => {
    const dec = getActiveDecision();
    if (dec) runSimulatedVoice(dec);
  });

  function runSimulatedVoice(dec) {
    state.voiceTranscript = dec.voiceSimQuery;
    el.gdprBufferBadge.textContent = "GDPR Audio Buffer: 0 B persisted (freed in RAM)";
    showEphemeralAnswer(
      "PUSH-TO-TALK STT (IN-MEMORY) · LOCK HELD",
      `Spoken: "${dec.voiceSimQuery}" \u2192 Ephemeral AI Reply: ${dec.voiceSimAnswer}`,
      state.visualConstraint
    );
  }

  // Screenshot / Image Paste, Drop, File Upload & Canvas Sample Bug Generator
  function inspectImageFile(fileOrDataUrl, fileName) {
    const img = new Image();
    img.onload = () => {
      const dims = `${img.naturalWidth}x${img.naturalHeight}px`;
      const finding = `Vision check (${dims}): Screenshot attached to active lock only. Highlighted region bounds added as visual constraint without leaving this decision.`;
      state.visualConstraint = {
        name: fileName || "pasted-screenshot.png",
        dimensions: dims,
        dataUrl: img.src,
        finding
      };
      el.visionStatusTag.textContent = `Attached (${dims})`;
      showEphemeralAnswer(
        "IN-CARD SCREENSHOT VISION CONTEXT · AUTO-PURGED ON COMMIT",
        `Visual context bound to "${getActiveDecision()?.title || "Lock"}". You can still click Option A/B whenever ready.`,
        state.visualConstraint
      );
    };
    if (typeof fileOrDataUrl === "string") {
      img.src = fileOrDataUrl;
    } else {
      const reader = new FileReader();
      reader.onload = (ev) => {
        img.src = ev.target.result;
      };
      reader.readAsDataURL(fileOrDataUrl);
    }
  }

  document.addEventListener("paste", (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.indexOf("image") !== -1) {
        const file = items[i].getAsFile();
        if (file) {
          inspectImageFile(file, "clipboard-paste.png");
          e.preventDefault();
          break;
        }
      }
    }
  });

  el.dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    el.dropZone.classList.add("is-dragover");
  });

  el.dropZone.addEventListener("dragleave", () => {
    el.dropZone.classList.remove("is-dragover");
  });

  el.dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    el.dropZone.classList.remove("is-dragover");
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file && file.type.startsWith("image/")) {
      inspectImageFile(file, file.name);
    }
  });

  el.imgInput.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) inspectImageFile(file, file.name);
  });

  el.btnSampleImg.addEventListener("click", () => {
    // Generate a real crisp canvas bug screenshot (zero external placeholder dependency)
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 300;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#F5F3EE";
    ctx.fillRect(0, 0, 480, 300);

    ctx.fillStyle = "#FCFBF8";
    ctx.strokeStyle = "#D6D2C8";
    ctx.lineWidth = 2;
    ctx.fillRect(36, 26, 260, 248);
    ctx.strokeRect(36, 26, 260, 248);

    ctx.fillStyle = "#191816";
    ctx.font = "bold 20px sans-serif";
    ctx.fillText("Mobile Viewport 390px", 56, 72);

    ctx.fillStyle = "#57544E";
    ctx.font = "14px sans-serif";
    ctx.fillText("Button overflows right edge:", 56, 108);

    // Clipping button graphic
    ctx.fillStyle = "#FDE8E2";
    ctx.strokeStyle = "#C83E1D";
    ctx.lineWidth = 2;
    ctx.fillRect(110, 140, 240, 44);
    ctx.strokeRect(110, 140, 240, 44);

    ctx.fillStyle = "#C83E1D";
    ctx.font = "bold 14px monospace";
    ctx.fillText("Get Started Now -> [CLIPPED]", 124, 167);

    // Annotation callout
    ctx.strokeStyle = "#B45309";
    ctx.beginPath();
    ctx.moveTo(296, 140);
    ctx.lineTo(360, 96);
    ctx.stroke();
    ctx.fillStyle = "#B45309";
    ctx.font = "bold 13px monospace";
    ctx.fillText("+42px overflow", 336, 86);

    inspectImageFile(canvas.toDataURL("image/png"), "mobile-cta-overflow-bug.png");
  });

  el.btnCloseEphemeral.addEventListener("click", clearEphemeralState);

  el.btnReplay.addEventListener("click", () => {
    state.decisionIndex = 0;
    state.completed = false;
    clearEphemeralState();
    render();
  });

  el.btnExportLedger.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state.ledger, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "tldr-decision-ledger.json";
    a.click();
    URL.revokeObjectURL(url);
  });

  el.btnResetDemo.addEventListener("click", () => {
    state.ledger = [];
    saveLedger();
    state.decisionIndex = 0;
    state.completed = false;
    clearEphemeralState();
    el.runStatus.textContent = "Waiting for commit...";
    el.runStatus.style.color = "";
    el.runJsonOutput.textContent = JSON.stringify({
      state: "LOCKED",
      waiting_for: "human_decision",
      side_queries_leaked_to_main_agent: 0
    }, null, 2);
    render();
  });

  render();
})();
