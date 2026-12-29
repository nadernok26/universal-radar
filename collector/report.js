// Universal Radar — report builder + 3x/day email digest.
// Runs on a schedule (3x/day). Reads data/mentions.json, summarizes everything
// collected since the previous report, detects competitor moves, writes a report
// to data/reports.json, and (if email is configured) sends a digest to recipients.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const MENTIONS = path.join(ROOT, 'data', 'mentions.json');
const REPORTS = path.join(ROOT, 'data', 'reports.json');
const CONFIG = path.join(ROOT, 'config.json');

function readJSON(p, fb) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return fb; } }
function esc(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function recipients() { return (process.env.ALERT_EMAIL || '').split(',').map(s => s.trim()).filter(Boolean); }

// ---- AI narrative via any OpenAI-compatible endpoint. Default model is
// gemini-flash-latest (auto-tracks the current Gemini Flash). No temperature:
// newer Gemini models reject sampling params. Falls back to gemini-flash-latest.
async function callAI(base, key, model, prompt) {
  const r = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] })
  });
  return r;
}
async function aiNarrative(cfg, topic, statsSummary, headlines) {
  const key = process.env.AI_API_KEY;
  if (!key) return { ok: false, error: null };
  const base = (process.env.AI_BASE_URL || cfg.aiBaseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, '');
  const primary = process.env.AI_MODEL || cfg.aiModel || 'gemini-flash-latest';
  const list = headlines.slice(0, 30).map(h => `- [${h.source || 'Web'}${h.publishedAt ? (', ' + String(h.publishedAt).slice(0, 10)) : ''}] ${h.title}`).join('\n');
  const prompt = `You are a media-monitoring analyst preparing a short brief on news coverage of "${topic}". Use ONLY the headlines below — do not invent facts, numbers, or quotes. Be concise and practical.\n\nStats: ${statsSummary}\n\nHeadlines:\n${list}\n\nReturn ONLY a JSON object with these keys and nothing else:\n{"summary":"2-4 sentence overview","stood_out":["short bullet", "..."],"risks":["short bullet", "..."],"next_steps":["short actionable bullet", "..."]}\nEach array has 2-4 short bullets. If coverage is thin, say so briefly.`;
  const models = [...new Set([primary, 'gemini-flash-latest'])];
  let lastErr = null;
  for (const model of models) {
    try {
      const r = await callAI(base, key, model, prompt);
      if (!r.ok) { const b = (await r.text()).slice(0, 180); lastErr = 'HTTP ' + r.status + ' — ' + b.replace(/\s+/g, ' '); console.warn(`AI call failed (${model}): ` + lastErr); continue; }
      const j = await r.json();
      let txt = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
      txt = txt.replace(/```json/gi, '').replace(/```/g, '').trim();
      const m = txt.match(/\{[\s\S]*\}/); if (m) txt = m[0];
      const o = JSON.parse(txt);
      const arr = v => (Array.isArray(v) ? v : []).slice(0, 6).map(s => String(s).slice(0, 300)).filter(Boolean);
      return { ok: true, data: { summary: String(o.summary || '').slice(0, 1400), stoodOut: arr(o.stood_out), risks: arr(o.risks), nextSteps: arr(o.next_steps) }, model };
    } catch (e) { lastErr = String(e.message || 'error').slice(0, 180); console.warn(`AI narrative error (${model}): ` + lastErr); }
  }
  return { ok: false, error: lastErr };
}
function countBy(items, fn) { const m = {}; for (const i of items) { const k = fn(i) || '—'; m[k] = (m[k] || 0) + 1; } return m; }
function topEntries(obj, n) { return Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n); }

// ---- Competitor-move detection: competitor mentions carrying a "move" theme.
function detectMoves(cfg, fresh, topic) {
  const moveThemes = cfg.moveThemes || ['Product & launches', 'Regulatory & quality', 'Partnerships & deals', 'R&D & clinical', 'Financial'];
  const moves = fresh.filter(i => i.entity && i.entity !== topic && (i.themes || []).some(t => moveThemes.includes(t)))
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
  return moves.map(i => ({ entity: i.entity, title: i.title, link: i.link, source: i.source, publishedAt: i.publishedAt, themes: (i.themes || []).filter(t => moveThemes.includes(t)) }));
}

// ---- Email digest ----
function digestHtml(cfg, report) {
  const topic = esc(report.topic || 'Universal Radar');
  const row = h => `<p style="margin:0 0 12px;line-height:1.4"><a href="${esc(h.link || '')}" style="font-weight:600;color:#1a56db;text-decoration:none">${esc(h.title)}</a><br><span style="color:#777;font-size:13px">${esc(h.source || 'Web')}${h.author ? ' · ' + esc(h.author) : ''}${(h.themes && h.themes.length) ? ' · ' + esc(h.themes.join(', ')) : ''}</span></p>`;
  const sec = (title, arr) => { if (!arr || !arr.length) return ''; const lis = arr.map(x => '<li style="font-size:13px;margin:3px 0">' + esc(x) + '</li>').join(''); return '<div style="margin-top:14px"><div style="font-weight:700;font-size:13px;color:#334155;text-transform:uppercase">' + esc(title) + '</div><ul style="margin:6px 0 0;padding-left:18px">' + lis + '</ul></div>'; };
  const summaryBlock = report.ai
    ? `<p style="font-size:14px;margin:0 0 4px">${esc(report.ai.summary)}</p>${sec('What stood out', report.ai.stoodOut)}${sec('Risks to watch', report.ai.risks)}${sec('Suggested next steps', report.ai.nextSteps)}`
    : `<p style="font-size:14px;margin:0 0 4px">${esc(report.summary)}</p>`;
  const moves = report.competitorMoves || [];
  const movesBlock = moves.length
    ? `<div style="margin-top:18px"><div style="font-weight:700;font-size:13px;color:#b45309;text-transform:uppercase">Competitor moves (${moves.length})</div>${moves.slice(0, 8).map(m => `<p style="margin:8px 0 0;font-size:13px"><b>${esc(m.entity)}</b> — ${m.link ? `<a href="${esc(m.link)}" style="color:#1a56db;text-decoration:none">${esc(m.title)}</a>` : esc(m.title)}<br><span style="color:#888;font-size:12px">${esc(m.source || 'Web')} · ${esc(m.themes.join(', '))}</span></p>`).join('')}</div>`
    : '';
  const heads = (report.headlines || []).slice(0, 12).map(row).join('');
  const TN = { health: 'Health', medical: 'Medical', pharma: 'Pharma', invest: 'Pharma manufacturing investment', sports: 'Sports' };
  const rq = report.requests || [];
  const rqBlock = rq.length
    ? `<div style="margin-top:18px"><div style="font-weight:700;font-size:13px;color:#047857;text-transform:uppercase">Journalists looking for sources (${rq.length})</div>${rq.map(q => `<p style="margin:8px 0 0;font-size:13px"><b>${esc(q.summary)}</b><br><span style="color:#555">${esc(q.outlet || 'Outlet not named')}${q.journalist ? ' · ' + esc(q.journalist) : ''} · ${esc((q.topics || []).map(t => TN[t] || t).join(', '))}${q.deadlineText ? ' · deadline ' + esc(q.deadlineText) : ''}</span>${q.replyTo ? `<br><a href="mailto:${esc(q.replyTo)}?subject=${encodeURIComponent('Re: ' + q.summary)}" style="color:#1a56db;text-decoration:none">Reply to the journalist</a>` : ''}</p>`).join('')}</div>`
    : '';
  const foot = `<p style="color:#999;font-size:12px;margin:22px 0 0;border-top:1px solid #eee;padding-top:10px">Universal Radar · automated media intelligence · digest</p>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#111;max-width:660px"><h2 style="margin:0 0 2px;font-size:19px">${topic} — Media digest</h2><p style="color:#555;margin:0 0 16px;font-size:13px">${report.total} new mention(s) this window · ${new Date(report.createdAt).toUTCString().slice(0, 22)}</p>${summaryBlock}${rqBlock}${movesBlock}<div style="margin-top:18px;font-weight:700;font-size:13px;color:#334155;text-transform:uppercase">Headlines</div>${heads}${foot}</div>`;
}
function digestText(report) {
  const L = [`${report.topic || 'Universal Radar'} — Media digest`, `${report.total} new mention(s)`, '', (report.ai ? report.ai.summary : report.summary) || ''];
  if ((report.competitorMoves || []).length) { L.push('', 'Competitor moves:'); report.competitorMoves.slice(0, 8).forEach(m => L.push(`- ${m.entity}: ${m.title} (${m.themes.join(', ')}) ${m.link || ''}`)); }
  if ((report.requests || []).length) { L.push('', 'Journalists looking for sources:'); report.requests.forEach(q => L.push(`- ${q.summary} — ${q.outlet || ''}${q.deadlineText ? ' (deadline ' + q.deadlineText + ')' : ''} reply: ${q.replyTo || ''}`)); }
  L.push('', 'Headlines:');
  (report.headlines || []).slice(0, 12).forEach(h => L.push(`- ${h.title} — ${h.source || 'Web'} ${h.link || ''}`));
  return L.join('\n');
}
async function sendDigest(cfg, report) {
  const to = recipients();
  if (!to.length) { console.log('Digest skipped: no ALERT_EMAIL recipients.'); return; }
  const subject = `${report.topic || 'Universal Radar'} - Media digest`;
  const html = digestHtml(cfg, report), text = digestText(report);
  const am = process.env.AGENTMAIL_API_KEY, inbox = process.env.AGENTMAIL_INBOX_ID || cfg.agentmailInbox;
  const rs = process.env.RESEND_API_KEY;
  try {
    if (am && inbox) {
      // keep the From display name consistent
      try { await fetch(`https://api.agentmail.to/v0/inboxes/${encodeURIComponent(inbox)}`, { method: 'PATCH', headers: { 'Authorization': 'Bearer ' + am, 'Content-Type': 'application/json' }, body: JSON.stringify({ display_name: cfg.senderName || 'Universal Radar' }) }); } catch (_) {}
      const r = await fetch(`https://api.agentmail.to/v0/inboxes/${encodeURIComponent(inbox)}/messages/send`, {
        method: 'POST', headers: { 'Authorization': 'Bearer ' + am, 'Content-Type': 'application/json' },
        body: JSON.stringify({ to, subject, text, html })
      });
      console.log(r.ok ? `Digest emailed to ${to.length} recipient(s) via AgentMail.` : 'Digest email failed: HTTP ' + r.status + ' ' + (await r.text()).slice(0, 140));
    } else if (rs) {
      const from = process.env.ALERT_FROM || 'Universal Radar <onboarding@resend.dev>';
      const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'Authorization': 'Bearer ' + rs, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to, subject, html }) });
      console.log(r.ok ? `Digest emailed to ${to.length} recipient(s) via Resend.` : 'Digest email failed: HTTP ' + r.status);
    } else {
      console.log('Digest skipped: no email provider configured (AGENTMAIL_API_KEY or RESEND_API_KEY).');
    }
  } catch (e) { console.warn('Digest send error: ' + e.message); }
}

async function run() {
  const cfg = readJSON(CONFIG, {});
  const data = readJSON(MENTIONS, { items: [] });
  const store = readJSON(REPORTS, { updatedAt: null, reports: [] });
  const items = data.items || [];
  const now = new Date();
  const prev = store.reports && store.reports[0];
  const from = prev ? new Date(prev.toISO) : new Date(now.getTime() - 8 * 3600 * 1000);
  const topic = data.topic || cfg.topic || 'the topic';

  const when = i => new Date(i.collectedAt || i.publishedAt || now);
  const fresh = items.filter(i => { const t = when(i); return t > from && t <= now; });

  const byOutlet = countBy(fresh, i => i.source || 'Web');
  const byEntity = countBy(fresh, i => i.entity || '—');
  const topOut3 = topEntries(byOutlet, 3);
  const entEntries = Object.entries(byEntity).sort((a, b) => b[1] - a[1]);
  const withByline = fresh.filter(i => i.author).length;
  const moves = detectMoves(cfg, fresh, topic);

  let summary;
  if (!fresh.length) { summary = 'No new coverage was collected in this window.'; }
  else {
    const nOut = Object.keys(byOutlet).length; const parts = [];
    parts.push(`${fresh.length} new mention${fresh.length === 1 ? '' : 's'} of ${topic} ${fresh.length === 1 ? 'was' : 'were'} collected across ${nOut} outlet${nOut === 1 ? '' : 's'}.`);
    if (topOut3.length) parts.push(`Coverage was led by ${topOut3.map(o => `${o[0]} (${o[1]})`).join(', ')}.`);
    if (entEntries.length > 1) parts.push(`By entity — ${entEntries.map(e => `${e[0]}: ${e[1]}`).join(', ')}.`);
    if (moves.length) parts.push(`${moves.length} competitor move${moves.length === 1 ? '' : 's'} detected.`);
    if (withByline) parts.push(`${withByline} carried a named byline.`);
    summary = parts.join(' ');
  }

  const headlines = fresh.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt)).slice(0, 40)
    .map(i => ({ title: i.title, link: i.link, source: i.source, author: i.author || '', publishedAt: i.publishedAt, entity: i.entity || '' }));

  let ai = null, aiError = null, aiModel = null;
  if (fresh.length) {
    const res = await aiNarrative(cfg, topic, summary, headlines);
    if (res.ok) { ai = res.data; aiModel = res.model; } else aiError = res.error;
  }

  // journalist requests (HARO by Featured etc.) that match the app's topics and are still open
  const RQ = readJSON('data/requests.json', { items: [] });
  const requests = (RQ.items || []).filter(q => q.relevant && Date.parse(q.receivedAt) > from.getTime() - 864e5 && (!q.deadline || Date.parse(q.deadline) > now.getTime()))
    .slice(0, 10).map(q => ({ summary: q.summary, outlet: q.outlet, journalist: q.journalist, replyTo: q.replyTo, deadline: q.deadline, deadlineText: q.deadlineText, topics: q.topics, source: q.source }));
  const report = {
    id: 'r_' + now.getTime(), createdAt: now.toISOString(), fromISO: from.toISOString(), toISO: now.toISOString(),
    topic: data.topic || '', total: fresh.length, summary, ai, aiError, aiModel,
    byOutlet: topEntries(byOutlet, 10), byEntity: entEntries, competitorMoves: moves, headlines, requests
  };

  store.reports = [report, ...(store.reports || [])].slice(0, 90);
  store.updatedAt = now.toISOString();
  fs.writeFileSync(REPORTS, JSON.stringify(store, null, 2));
  console.log(`Report ${report.id}: ${fresh.length} new mentions since ${from.toISOString()}.${ai ? ' (AI brief via ' + aiModel + ')' : ''} ${moves.length} competitor move(s).`);

  // 3x/day email digest — only when there is something to report.
  if (fresh.length || requests.length) await sendDigest(cfg, report);
  else console.log('Digest skipped: no new coverage this window.');
}

run().catch(e => { console.error(e); process.exit(1); });
