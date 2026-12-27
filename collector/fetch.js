// Universal Radar — feed collector
// Runs on GitHub Actions (open network). Reads config.json, fetches RSS
// (Google News searches for the topic + each competitor, plus any custom feeds),
// filters by keywords, tags each item with its entity (for Share of Voice),
// dedupes, and writes data/mentions.json. No AI — plain keyword matching.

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

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u0640]/g, '')
    .replace(/[\u064B-\u0652]/g, '')
    .replace(/[\u0622\u0623\u0625]/g, '\u0627')
    .replace(/\u0629/g, '\u0647')
    .replace(/\u064A/g, '\u0649')
    .replace(/[\s\u00A0]+/g, ' ')
    .trim();
}

function textOf(item) {
  return [item.title, item.contentSnippet, item.content, item.summary].filter(Boolean).join(' ');
}

function hitKeywords(item, keywords) {
  const hay = norm(textOf(item));
  const kws = (keywords || []).map(norm).filter(Boolean);
  const hit = kws.filter(k => hay.includes(k));
  return (kws.length === 0) ? [] : hit;
}

function passesGlobal(item, cfg) {
  const hay = norm(textOf(item));
  const excl = (cfg.exclude || []).map(norm).filter(Boolean);
  if (excl.some(k => hay.includes(k))) return false;
  const must = (cfg.mustAlso || []).map(norm).filter(Boolean);
  if (must.length && !must.some(k => hay.includes(k))) return false;
  return true;
}

function cleanLink(link) {
  if (!link) return '';
  try {
    const u = new URL(link);
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'oc']
      .forEach(p => u.searchParams.delete(p));
    return u.toString();
  } catch (_) { return link; }
}

function sourceOf(item, feedName) {
  if (item.source) { if (typeof item.source === 'string') return item.source; if (item.source._) return item.source._; }
  if (item.creator) return item.creator;
  const m = /\s-\s([^-]{2,60})$/.exec(item.title || '');
  if (m) return m[1].trim();
  return feedName || 'Web';
}

function cleanTitle(title) {
  return String(title || '').replace(/\s-\s[^-]{2,60}$/, '').trim() || String(title || '');
}

// Normalize competitors into {name, keywords}
function entitiesOf(cfg) {
  const list = [{ name: cfg.topic || 'Topic', keywords: (cfg.keywords || []), main: true }];
  for (const c of (cfg.competitors || [])) {
    if (!c) continue;
    if (typeof c === 'string') list.push({ name: c, keywords: [c], main: false });
    else if (c.name) list.push({ name: c.name, keywords: (c.keywords && c.keywords.length) ? c.keywords : [c.name], main: false });
  }
  return list;
}

function googleNewsFeeds(keywords, cfg) {
  const feeds = [];
  if (!cfg.useGoogleNews) return feeds;
  const langs = (cfg.languages && cfg.languages.length) ? cfg.languages
    : [{ label: 'English', hl: 'en-US', gl: 'US', ceid: 'US:en' }];
  const kws = (keywords || []).slice(0, cfg.maxKeywordQueries || 10);
  for (const lang of langs) {
    for (const kw of kws) {
      const q = encodeURIComponent('"' + kw + '"');
      feeds.push({ name: `Google News (${lang.label}): ${kw}`, url: `https://news.google.com/rss/search?q=${q}&hl=${lang.hl}&gl=${lang.gl}&ceid=${lang.ceid}`, google: true });
    }
  }
  return feeds;
}

function toRecord(item, feed, entityName, hit) {
  const link = cleanLink(item.link || (item.guid || ''));
  const id = 'm_' + Buffer.from(norm(link || item.title || '')).toString('base64').slice(0, 44);
  const when = item.isoDate || item.pubDate || new Date().toISOString();
  return {
    id,
    title: cleanTitle(item.title),
    link,
    source: sourceOf(item, feed.name),
    entity: entityName,
    publishedAt: new Date(when).toISOString(),
    summary: String(item.contentSnippet || item.summary || '').slice(0, 320),
    matched: hit && hit.length ? hit : [entityName],
    collectedAt: new Date().toISOString()
  };
}

async function fetchFeed(feed) {
  try { return (await parser.parseURL(feed.url)).items || []; }
  catch (e) { console.warn(`  ! ${feed.name}: ${e.message}`); return null; }
}

async function run() {
  const cfg = readJSON(CONFIG, {});
  const prev = readJSON(OUT, { items: [] });
  const byId = new Map();
  for (const it of (prev.items || [])) byId.set(it.id, it);

  const entities = entitiesOf(cfg);
  const customFeeds = (cfg.customFeeds || []).filter(f => f && f.url).map(f => ({ name: f.name || f.url, url: f.url }));
  console.log(`Entities: ${entities.map(e => e.name).join(', ')}`);

  let added = 0, scanned = 0;

  for (const ent of entities) {
    const feeds = googleNewsFeeds(ent.keywords, cfg).concat(ent.main ? customFeeds : []);
    for (const feed of feeds) {
      const items = await fetchFeed(feed);
      if (!items) continue;
      for (const item of items.slice(0, cfg.perFeedLimit || 60)) {
        scanned++;
        if (!passesGlobal(item, cfg)) continue;
        const hit = hitKeywords(item, ent.keywords);
        if (ent.keywords.length && hit.length === 0) continue; // custom feed item must still mention the entity
        const rec = toRecord(item, feed, ent.name, hit);
        if (byId.has(rec.id)) continue;
        byId.set(rec.id, rec);
        added++;
      }
    }
  }

  let all = Array.from(byId.values()).sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
  const cap = cfg.maxItems || 1500;
  if (all.length > cap) all = all.slice(0, cap);

  const out = {
    title: cfg.title || 'Universal Radar',
    topic: cfg.topic || '',
    keywords: cfg.keywords || [],
    entities: entities.map(e => e.name),
    updatedAt: new Date().toISOString(),
    total: all.length,
    items: all
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(`Scanned ${scanned}, added ${added} new, stored ${all.length} total.`);
}

export { norm, hitKeywords, passesGlobal, sourceOf, cleanTitle, cleanLink, entitiesOf, googleNewsFeeds };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch(e => { console.error(e); process.exit(1); });
}
