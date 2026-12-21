import type { LockEnvelope } from '../../core/src/index.ts';

function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export interface ApprovalPageInput {
  readonly lock?: LockEnvelope;
  readonly token?: string;
  readonly status: 'pending' | 'committed' | 'cancelled' | 'invalid';
  readonly message?: string;
  readonly chosenLabel?: string;
  readonly signer?: string;
}

/**
 * A plain, dependency-free page where a person approves a locked decision.
 * Used by the local MCP HTTP server and the channel gateway.
 */
export function renderApprovalPage(input: ApprovalPageInput): string {
  const { lock, token, status } = input;
  const title = lock ? esc(lock.brief.title) : 'Decision';
  let body: string;

  if (status === 'invalid' || !lock) {
    body = `<p class="note">${esc(input.message ?? 'This approval link is not valid. Ask for a new one.')}</p>`;
  } else if (status === 'committed') {
    body = `<p class="done">Decided: <b>${esc(input.chosenLabel ?? '')}</b>${input.signer ? ` by ${esc(input.signer)}` : ''}. The agent will continue.</p>`;
  } else if (status === 'cancelled') {
    body = '<p class="note">This decision was dismissed.</p>';
  } else {
    const lines = lock.brief.lines.map((l) => `<li>${esc(l)}</li>`).join('');
    const options = lock.brief.options
      .map((o, i) => {
        const letter = String.fromCharCode(65 + i);
        const tags = [o.recommended ? 'Recommended' : '', o.reversible === false ? 'Irreversible' : '']
          .filter(Boolean)
          .map((t) => `<span class="tag">${t}</span>`)
          .join(' ');
        return `<button type="submit" name="option" value="${esc(o.id)}" class="opt${o.recommended ? ' rec' : ''}">
          <span class="letter">${letter}</span>
          <span class="txt"><b>${esc(o.label)}</b> ${tags}<br><small>${esc(o.summary)}</small></span>
        </button>`;
      })
      .join('');
    body = `<ul class="lines">${lines}</ul>
      <form method="post" action="/approve/${encodeURIComponent(lock.lockId)}">
        <input type="hidden" name="t" value="${esc(token ?? '')}">
        <label class="who">Your name <input name="signer" required maxlength="80" placeholder="e.g. @bach" autocomplete="nickname"></label>
        ${options}
      </form>
      <form method="post" action="/approve/${encodeURIComponent(lock.lockId)}/dismiss" class="dismiss">
        <input type="hidden" name="t" value="${esc(token ?? '')}">
        <button type="submit">Dismiss without deciding</button>
      </form>`;
  }

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex">
<title>TLDR · ${title}</title>
<style>
  :root{--ink:#0F0F10;--cobalt:#0A47FF;--paper:#F2F1ED}
  *{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
  main{max-width:560px;margin:40px auto;padding:0 20px}
  .brand{font-weight:800;letter-spacing:.08em;font-size:13px}.brand b{color:var(--cobalt)}
  h1{font-size:22px;margin:8px 0 12px}
  .lines{padding-left:18px;margin:0 0 20px}
  .who{display:block;margin:0 0 14px;font-size:14px}.who input{display:block;width:100%;margin-top:4px;padding:10px;border:1px solid #ccc;border-radius:8px;font:inherit}
  .opt{display:flex;gap:12px;align-items:flex-start;width:100%;text-align:left;margin:0 0 10px;padding:14px;border:1.5px solid var(--ink);border-radius:12px;background:#fff;font:inherit;cursor:pointer}
  .opt.rec{border-color:var(--cobalt)}.opt:hover{background:#f7f7ff}
  .letter{font-weight:800;color:var(--cobalt);min-width:18px}
  .tag{font-size:11px;padding:1px 6px;border-radius:99px;background:var(--ink);color:#fff;margin-left:4px}
  .dismiss button{background:none;border:0;color:#555;text-decoration:underline;cursor:pointer;font:inherit;font-size:14px;padding:0}
  .done{padding:14px;border-radius:12px;background:#fff;border:1.5px solid var(--cobalt)}
  .note{padding:14px;border-radius:12px;background:#fff}
</style></head>
<body><main>
<div class="brand">TL<b>D</b>R · Decide</div>
<h1>${title}</h1>
${body}
</main></body></html>`;
}
