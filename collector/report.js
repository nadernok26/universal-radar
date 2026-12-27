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
function countBy(items, fn) { const m = {}; for (const i of items) { const k = fn(i) || '—'; m[k] = (m[k] || 0) + 1; } return m; }
function topEntries(obj, n) { return Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n); }

function run() {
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

  const report = {
    id: 'r_' + now.getTime(),
    createdAt: now.toISOString(),
    fromISO: from.toISOString(),
    toISO: now.toISOString(),
    topic: data.topic || '',
    total: fresh.length,
    summary,
    byOutlet: topEntries(byOutlet, 10),
    byEntity: Object.entries(byEntity).sort((a, b) => b[1] - a[1]),
    headlines
  };

  store.reports = [report, ...(store.reports || [])].slice(0, 90); // keep ~30 days (3/day)
  store.updatedAt = now.toISOString();
  fs.writeFileSync(REPORTS, JSON.stringify(store, null, 2));
  console.log(`Report ${report.id}: ${fresh.length} new mentions since ${from.toISOString()}.`);
}

run();
