// Universal Radar — report builder (no AI)
// Runs on a schedule (3x/day). Reads data/mentions.json, summarizes everything
// collected since the previous report, and prepends a report to data/reports.json.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const MENTIONS = path.join(ROOT, 'data', 'mentions.json');
const REPORTS = path.join(ROOT, 'data', 'reports.json');

function readJSON(p, fb) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return fb; } }

// Optional AI narrative via any OpenAI-compatible endpoint (set the GitHub secrets
// AI_API_KEY, and optionally AI_BASE_URL / AI_MODEL). Falls back to null if unset or on error.
async function aiNarrative(topic, statsSummary, headlines) {
  const key = process.env.AI_API_KEY;
  if (!key) return { ok: false, error: null }; // no key = silent rule-based mode
  const base = (process.env.AI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, '');
  const model = process.env.AI_MODEL || 'gemini-2.0-flash';
  const list = headlines.slice(0, 30)
    .map(h => `- [${h.source || 'Web'}${h.publishedAt ? (', ' + String(h.publishedAt).slice(0, 10)) : ''}] ${h.title}`)
    .join('\n');
  const prompt = `You are a media-monitoring analyst preparing a short brief on news coverage of "${topic}". Use ONLY the headlines below — do not invent facts, numbers, or quotes. Be concise and practical.\n\nStats: ${statsSummary}\n\nHeadlines:\n${list}\n\nReturn ONLY a JSON object with these keys and nothing else:\n{"summary":"2-4 sentence overview","stood_out":["short bullet", "..."],"risks":["short bullet", "..."],"next_steps":["short actionable bullet", "..."]}\nEach array has 2-4 short bullets. If coverage is thin, say so briefly.`;
  try {
    const r = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.4 })
    });
    if (!r.ok) { const b = (await r.text()).slice(0, 160); console.warn('AI call failed: HTTP ' + r.status + ' ' + b); return { ok: false, error: 'HTTP ' + r.status + ' — ' + b.replace(/\s+/g, ' ') }; }
    const j = await r.json();
    let txt = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
    txt = txt.replace(/```json/gi, '').replace(/```/g, '').trim();
    const m = txt.match(/\{[\s\S]*\}/); if (m) txt = m[0];
    const o = JSON.parse(txt);
    const arr = v => (Array.isArray(v) ? v : []).slice(0, 6).map(s => String(s).slice(0, 300)).filter(Boolean);
    return { ok: true, data: { summary: String(o.summary || '').slice(0, 1400), stoodOut: arr(o.stood_out), risks: arr(o.risks), nextSteps: arr(o.next_steps) } };
  } catch (e) { console.warn('AI narrative error: ' + e.message); return { ok: false, error: String(e.message || 'error').slice(0, 160) }; }
}
function countBy(items, fn) { const m = {}; for (const i of items) { const k = fn(i) || '—'; m[k] = (m[k] || 0) + 1; } return m; }
function topEntries(obj, n) { return Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n); }

async function run() {
  const data = readJSON(MENTIONS, { items: [] });
  const store = readJSON(REPORTS, { updatedAt: null, reports: [] });
  const items = data.items || [];
  const now = new Date();
  const prev = store.reports && store.reports[0];
  const from = prev ? new Date(prev.toISO) : new Date(now.getTime() - 8 * 3600 * 1000);

  const when = i => new Date(i.collectedAt || i.publishedAt || now);
  const fresh = items.filter(i => { const t = when(i); return t > from && t <= now; });

  const byOutlet = countBy(fresh, i => i.source || 'Web');
  const byEntity = countBy(fresh, i => i.entity || '—');
  const topOut3 = topEntries(byOutlet, 3);
  const entEntries = Object.entries(byEntity).sort((a, b) => b[1] - a[1]);
  const withByline = fresh.filter(i => i.author).length;
  const topicName = data.topic || 'the topic';

  let summary;
  if (!fresh.length) {
    summary = 'No new coverage was collected in this window.';
  } else {
    const nOut = Object.keys(byOutlet).length;
    const parts = [];
    parts.push(`${fresh.length} new mention${fresh.length === 1 ? '' : 's'} of ${topicName} ${fresh.length === 1 ? 'was' : 'were'} collected across ${nOut} outlet${nOut === 1 ? '' : 's'}.`);
    if (topOut3.length) parts.push(`Coverage was led by ${topOut3.map(o => `${o[0]} (${o[1]})`).join(', ')}.`);
    if (entEntries.length > 1) parts.push(`By entity — ${entEntries.map(e => `${e[0]}: ${e[1]}`).join(', ')}.`);
    if (withByline) parts.push(`${withByline} carried a named byline.`);
    summary = parts.join(' ');
  }

  const headlines = fresh
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt))
    .slice(0, 40)
    .map(i => ({ title: i.title, link: i.link, source: i.source, author: i.author || '', publishedAt: i.publishedAt, entity: i.entity || '' }));

  let ai = null, aiError = null;
  if (fresh.length) {
    const res = await aiNarrative(data.topic || 'the topic', summary, headlines);
    if (res.ok) ai = res.data; else aiError = res.error;
  }

  const report = {
    id: 'r_' + now.getTime(),
    createdAt: now.toISOString(),
    fromISO: from.toISOString(),
    toISO: now.toISOString(),
    topic: data.topic || '',
    total: fresh.length,
    summary,
    ai,
    aiError,
    byOutlet: topEntries(byOutlet, 10),
    byEntity: Object.entries(byEntity).sort((a, b) => b[1] - a[1]),
    headlines
  };

  store.reports = [report, ...(store.reports || [])].slice(0, 90); // keep ~30 days (3/day)
  store.updatedAt = now.toISOString();
  fs.writeFileSync(REPORTS, JSON.stringify(store, null, 2));
  console.log(`Report ${report.id}: ${fresh.length} new mentions since ${from.toISOString()}.${ai ? ' (AI narrative added)' : ''}`);
}

run().catch(e => { console.error(e); process.exit(1); });
