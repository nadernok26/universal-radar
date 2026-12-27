// Universal Radar — feed collector
// Runs on GitHub Actions (open network). Reads config.json, fetches RSS
// (custom feeds + Google News searches), filters by keywords, dedupes,
// and writes data/mentions.json. No AI involved — plain keyword matching.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Parser from 'rss-parser';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CONFIG = path.join(ROOT, 'config.json');
const OUT = path.join(ROOT, 'data', 'mentions.json');

const parser = new Parser({
  timeout: 20000,
  headers: { 'User-Agent': 'UniversalRadar/1.0 (+github actions)' },
  customFields: { item: [['source', 'source'], ['dc:creator', 'creator']] }
});

function readJSON(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return fallback; }
}

// Arabic-aware normalization for matching + dedupe
function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u0640]/g, '')                 // tatweel
    .replace(/[\u064B-\u0652]/g, '')          // Arabic diacritics
    .replace(/[\u0622\u0623\u0625]/g, '\u0627') // alef variants -> alef
    .replace(/\u0629/g, '\u0647')             // ta marbuta -> ha
    .replace(/\u064A/g, '\u0649')             // ya -> alef maqsura
    .replace(/[\s\u00A0]+/g, ' ')
    .trim();
}

function textOf(item) {
  return [item.title, item.contentSnippet, item.content, item.summary]
    .filter(Boolean).join(' ');
}

function matches(item, cfg) {
  const hay = norm(textOf(item));
  const kws = (cfg.keywords || []).map(norm).filter(Boolean);
  const inc = kws.length ? kws.some(k => hay.includes(k)) : true;
  if (!inc) return null;
  const excl = (cfg.exclude || []).map(norm).filter(Boolean);
  if (excl.some(k => hay.includes(k))) return null;
  const must = (cfg.mustAlso || []).map(norm).filter(Boolean);
  if (must.length && !must.some(k => hay.includes(k))) return null;
  const hit = kws.filter(k => hay.includes(k));
  return hit.length ? hit : (cfg.keywords || []).slice(0, 1);
}

function cleanLink(link) {
  if (!link) return '';
  try {
    const u = new URL(link);
    // Google News wraps the real URL; keep as-is but drop tracking noise
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'oc']
      .forEach(p => u.searchParams.delete(p));
    return u.toString();
  } catch (_) { return link; }
}

function sourceOf(item, feedName) {
  if (item.source) {
    if (typeof item.source === 'string') return item.source;
    if (item.source._) return item.source._;
  }
  if (item.creator) return item.creator;
  // Google News titles end with " - Source Name"
  const m = /\s-\s([^-]{2,60})$/.exec(item.title || '');
  if (m) return m[1].trim();
  return feedName || 'Web';
}

function cleanTitle(title) {
  // strip the trailing " - Source" that Google News appends
  return String(title || '').replace(/\s-\s[^-]{2,60}$/, '').trim() || String(title || '');
}

function buildFeeds(cfg) {
  const feeds = [];
  for (const f of (cfg.customFeeds || [])) {
    if (f && f.url) feeds.push({ name: f.name || f.url, url: f.url, country: f.country || '' });
  }
  if (cfg.useGoogleNews) {
    const langs = (cfg.languages && cfg.languages.length) ? cfg.languages
      : [{ label: 'English', hl: 'en-US', gl: 'US', ceid: 'US:en' }];
    const kws = (cfg.keywords || []).slice(0, cfg.maxKeywordQueries || 10);
    for (const lang of langs) {
      for (const kw of kws) {
        const q = encodeURIComponent('"' + kw + '"');
        const url = `https://news.google.com/rss/search?q=${q}&hl=${lang.hl}&gl=${lang.gl}&ceid=${lang.ceid}`;
        feeds.push({ name: `Google News (${lang.label}): ${kw}`, url, country: '', google: true });
      }
    }
  }
  return feeds;
}

async function run() {
  const cfg = readJSON(CONFIG, {});
  const prev = readJSON(OUT, { items: [] });
  const byId = new Map();
  for (const it of (prev.items || [])) byId.set(it.id, it);

  const feeds = buildFeeds(cfg);
  console.log(`Collecting from ${feeds.length} feed(s) for topic "${cfg.topic || '(none)'}"`);

  let added = 0, scanned = 0;
  for (const feed of feeds) {
    let parsed;
    try {
      parsed = await parser.parseURL(feed.url);
    } catch (e) {
      console.warn(`  ! ${feed.name}: ${e.message}`);
      continue;
    }
    const items = (parsed.items || []).slice(0, cfg.perFeedLimit || 60);
    for (const item of items) {
      scanned++;
      const hit = matches(item, cfg);
      if (!hit) continue;
      const link = cleanLink(item.link || (item.guid || ''));
      const id = 'm_' + Buffer.from(norm(link || item.title || '')).toString('base64').slice(0, 40);
      if (byId.has(id)) continue;
      const when = item.isoDate || item.pubDate || new Date().toISOString();
      byId.set(id, {
        id,
        title: cleanTitle(item.title),
        link,
        source: sourceOf(item, feed.name),
        country: feed.country || '',
        publishedAt: new Date(when).toISOString(),
        summary: String(item.contentSnippet || item.summary || '').slice(0, 320),
        matched: hit,
        collectedAt: new Date().toISOString()
      });
      added++;
    }
  }

  let all = Array.from(byId.values())
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
  const cap = cfg.maxItems || 1500;
  if (all.length > cap) all = all.slice(0, cap);

  const out = {
    title: cfg.title || 'Universal Radar',
    topic: cfg.topic || '',
    keywords: cfg.keywords || [],
    updatedAt: new Date().toISOString(),
    total: all.length,
    items: all
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(`Scanned ${scanned} items, added ${added} new, stored ${all.length} total.`);
}

export { norm, matches, sourceOf, cleanTitle, cleanLink, buildFeeds };

// Only run the collector when executed directly (not when imported by tests)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch(e => { console.error(e); process.exit(1); });
}
