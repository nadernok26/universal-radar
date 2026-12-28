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
const FEEDS = path.join(ROOT, 'data', 'feeds.json');
const FAILED = path.join(ROOT, 'data', 'failed-domains.json');
const HEALTH = path.join(ROOT, 'data', 'feed-health.json');

const parser = new Parser({
  timeout: 8000,
  headers: {
    // Identify as a real browser so sites that 403 non-browser clients serve their feed.
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
    'Accept-Language': 'en,ar;q=0.8'
  },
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

function cleanAuthor(item) {
  let a = item.creator || item.author || '';
  if (a && typeof a === 'object') a = a.name || a._ || '';
  a = String(a).replace(/<[^>]+>/g, '').replace(/\S+@\S+\.\S+/g, '').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
  // skip when the "author" is just the outlet name
  if (/newsroom|staff|agency|reuters|afp|ap$|editor$/i.test(a) && a.split(' ').length < 2) a = '';
  return a.slice(0, 80);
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

function googleNewsFeeds(keywords, cfg, langsOverride) {
  const feeds = [];
  if (!cfg.useGoogleNews) return feeds;
  const langs = langsOverride || ((cfg.languages && cfg.languages.length) ? cfg.languages
    : [{ label: 'English', hl: 'en-US', gl: 'US', ceid: 'US:en' }]);
  const kws = (keywords || []).slice(0, cfg.maxKeywordQueries || 10);
  for (const lang of langs) {
    for (const kw of kws) {
      // exact phrase (quoted) by default for precision; set "exactPhrase": false for looser, higher-volume matching
      const q = encodeURIComponent(cfg.exactPhrase === false ? kw : ('"' + kw + '"'));
      feeds.push({ name: `Google News (${lang.label}): ${kw}`, url: `https://news.google.com/rss/search?q=${q}&hl=${lang.hl}&gl=${lang.gl}&ceid=${lang.ceid}`, prematched: true });
    }
  }
  return feeds;
}

function bingNewsFeeds(keywords, cfg) {
  const feeds = [];
  if (!cfg.useBingNews) return feeds;
  const kws = (keywords || []).slice(0, cfg.maxKeywordQueries || 10);
  for (const kw of kws) {
    const q = encodeURIComponent(cfg.exactPhrase === false ? kw : ('"' + kw + '"'));
    feeds.push({ name: `Bing News: ${kw}`, url: `https://www.bing.com/news/search?q=${q}&format=RSS`, prematched: true });
  }
  return feeds;
}

// Reddit search (discussion coverage)
function redditFeeds(keywords, cfg) {
  const feeds = [];
  if (!cfg.useReddit) return feeds;
  for (const kw of (keywords || []).slice(0, cfg.maxKeywordQueries || 10)) {
    const q = encodeURIComponent(cfg.exactPhrase === false ? kw : ('"' + kw + '"'));
    feeds.push({ name: `Reddit: ${kw}`, url: `https://www.reddit.com/search.rss?q=${q}&sort=new&limit=50`, prematched: true });
  }
  return feeds;
}

// YouTube search via the Data API (optional; set the GitHub secret YT_API_KEY).
// One combined query per run to stay within the free quota.
function youtubeFeeds(keywords, cfg) {
  if (!cfg.useYouTube || !process.env.YT_API_KEY) return [];
  const kws = (keywords || []).slice(0, cfg.maxKeywordQueries || 10);
  const q = kws.map(k => (cfg.exactPhrase === false ? k : '"' + k + '"')).join('|');
  return [{ name: 'YouTube', youtube: true, query: q, prematched: true }];
}
async function fetchYouTube(query) {
  const key = process.env.YT_API_KEY; if (!key) return null;
  const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&order=date&maxResults=25&q=${encodeURIComponent(query)}&key=${key}`;
  try {
    const r = await withTimeout(fetch(url), 9000);
    if (!r.ok) { console.warn('  ! YouTube API: HTTP ' + r.status); return null; }
    const j = await r.json();
    return (j.items || []).filter(it => it.id && it.id.videoId).map(it => ({
      title: it.snippet.title,
      link: 'https://www.youtube.com/watch?v=' + it.id.videoId,
      isoDate: it.snippet.publishedAt,
      creator: it.snippet.channelTitle,
      contentSnippet: it.snippet.description
    }));
  } catch (e) { console.warn('  ! YouTube API: ' + e.message); return null; }
}

// Google News site: queries to cover outlets that have no usable RSS feed.
// Domains are OR-grouped so one query sweeps many outlets at once.
function siteQueryFeeds(keywords, cfg, domains) {
  const feeds = [];
  if (!cfg.useFailedSiteQueries || !domains || !domains.length) return feeds;
  const kw = (keywords || []).slice(0, cfg.maxKeywordQueries || 10);
  const kwQ = kw.map(k => (cfg.exactPhrase === false ? k : '"' + k + '"')).join(' OR ');
  const lang = (cfg.languages && cfg.languages[0]) || { hl: 'en-US', gl: 'US', ceid: 'US:en' };
  const batch = cfg.siteQueryBatch || 15;
  for (let i = 0; i < domains.length; i += batch) {
    const siteQ = domains.slice(i, i + batch).map(d => 'site:' + d).join(' OR ');
    const q = encodeURIComponent(`(${kwQ}) (${siteQ})`);
    feeds.push({ name: `GN site-group ${i / batch + 1}`, url: `https://news.google.com/rss/search?q=${q}&hl=${lang.hl}&gl=${lang.gl}&ceid=${lang.ceid}`, prematched: true });
  }
  return feeds;
}

// Rule-based tone (no paid AI): count positive vs negative cues (crisis words count negative).
function sentimentOf(text, cfg) {
  const t = ' ' + norm(text) + ' ';
  const pos = (cfg.positiveWords || []).map(norm);
  const neg = [...(cfg.negativeWords || []), ...(cfg.crisisKeywords || [])].map(norm);
  let p = 0, n = 0;
  for (const w of pos) { if (w && t.includes(w)) p++; }
  for (const w of neg) { if (w && t.includes(w)) n++; }
  if (n > p) return 'negative';
  if (p > n) return 'positive';
  return 'neutral';
}
// Classify text against a {label: [keywords]} map; returns the matched labels.
function classify(text, map) {
  const t = ' ' + norm(text) + ' ';
  const out = [];
  for (const [label, words] of Object.entries(map || {})) {
    if ((words || []).some(w => { const n = norm(w); return n && t.includes(n); })) out.push(label);
  }
  return out;
}
function riskOf(text, cfg) { return classify(text, cfg.riskTypes || {}); }
function themesOf(text, cfg) { return classify(text, cfg.themes || {}); }

// Reach weight: bigger outlets count more. Matches source name + domain against tiered lists.
function reachOf(source, link, cfg) {
  const hay = norm((source || '') + ' ' + (link || ''));
  const tiers = cfg.reachTiers || {};
  let best = 0;
  for (const [w, list] of Object.entries(tiers)) {
    const weight = Number(w) || 0;
    if (weight <= best) continue;
    if ((list || []).some(p => p && hay.includes(norm(p)))) best = weight;
  }
  return best || (cfg.reachDefault || 1);
}

function toRecord(item, feed, entityName, hit, cfg) {
  cfg = cfg || {};
  const link = cleanLink(item.link || (item.guid || ''));
  // de-dup on the cleaned title so the same story found via several keyword/language
  // queries collapses to one (Google News redirect links differ per query, titles don't)
  const title = cleanTitle(item.title);
  const base = norm(title) || norm(link) || String(Math.random());
  const id = 'm_' + Buffer.from(base).toString('base64').slice(0, 44);
  let d = new Date(item.isoDate || item.pubDate || Date.now());
  if (isNaN(d.getTime())) d = new Date(); // guard against malformed feed dates
  const source = feed.youtube ? 'YouTube' : sourceOf(item, feed.prematched ? 'Web' : feed.name);
  const summary = String(item.contentSnippet || item.summary || '').slice(0, 320);
  return {
    id,
    title,
    link,
    source,
    author: cleanAuthor(item),
    entity: entityName,
    publishedAt: d.toISOString(),
    summary,
    sentiment: sentimentOf(title + ' ' + summary, cfg),
    reach: reachOf(source, link, cfg),
    risk: riskOf(title + ' ' + summary, cfg),
    themes: themesOf(title + ' ' + summary, cfg),
    matched: hit && hit.length ? hit : [entityName],
    collectedAt: new Date().toISOString()
  };
}

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('hard timeout')), ms))]);
}
function esc(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
// ALERT_EMAIL may be a single address or a comma-separated list; returns an array.
function recipients() { return (process.env.ALERT_EMAIL || '').split(',').map(s => s.trim()).filter(Boolean); }
function dayKeyISO(iso) { const d = new Date(iso); return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10); }

// Crisis alert via Telegram (secrets TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID).
async function sendTelegram(items, cfg, opts) {
  opts = opts || {};
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return false;
  const lines = items.slice(0, 10).map(i => `\u26A0\uFE0F ${i.title}${(i.risk && i.risk.length) ? ' [' + i.risk.join(', ') + ']' : ''}\n${i.source || 'Web'}${i.author ? ' · ' + i.author : ''}\n${i.link || ''}`);
  const banner = opts.kind === 'risk' ? `\uD83D\uDEA8 RISK ALERT — ${cfg.topic || 'topic'}: ${opts.label || ''}` : opts.kind === 'spike' ? `\uD83D\uDCC8 COVERAGE SPIKE — ${cfg.topic || 'topic'}` : `\uD83D\uDEA8 ALERT — ${cfg.topic || 'topic'} (${items.length} new)`;
  const text = banner + (opts.note ? '\n' + opts.note : '') + '\n\n' + lines.join('\n\n');
  try {
    const r = await withTimeout(fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true })
    }), 9000);
    if (!r.ok) console.warn('Telegram alert failed: HTTP ' + r.status + ' ' + (await r.text()).slice(0, 120));
    return r.ok;
  } catch (e) { console.warn('Telegram alert error: ' + e.message); return false; }
}

// Shared alert body: hyperlink each headline on its title; no bare URLs.
function alertHtml(items, cfg, opts) {
  opts = opts || {};
  const rows = items.slice(0, 15).map(i => {
    const title = esc(i.title || '(untitled)');
    const head = i.link ? `<a href="${esc(i.link)}" style="font-weight:bold;color:#1a56db;text-decoration:none">${title}</a>` : `<b>${title}</b>`;
    const riskTag = (i.risk && i.risk.length) ? ` <span style="color:#b91c1c;font-weight:700">[${esc(i.risk.join(', '))}]</span>` : '';
    const meta = `${esc(i.source || 'Web')}${i.author ? ' · ' + esc(i.author) : ''}${riskTag}`;
    return `<p style="margin:0 0 14px;line-height:1.4">${head}<br><span style="color:#777;font-size:13px">${meta}</span></p>`;
  }).join('');
  const topic = esc(cfg.topic || 'Universal Radar');
  let heading, sub, hcol = '#111';
  if (opts.kind === 'risk') { heading = `&#9888;&#65039; ${topic} — Risk alert`; sub = `${esc(opts.label || '')} &middot; ${items.length} flagged mention(s):`; hcol = '#b91c1c'; }
  else if (opts.kind === 'spike') { heading = `${topic} — Coverage spike`; sub = esc(opts.note || (items.length + ' recent mention(s):')); hcol = '#b45309'; }
  else { heading = `${topic} — News`; sub = `${items.length} recent mention(s):`; }
  const foot = `<p style="color:#999;font-size:12px;margin:20px 0 0;border-top:1px solid #eee;padding-top:10px">Universal Radar · automated media monitoring</p>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#111;max-width:640px"><h2 style="margin:0 0 4px;font-size:18px;font-weight:700;color:${hcol}">${heading}</h2><p style="color:#555;margin:0 0 16px;font-size:14px">${sub}</p>${rows}${foot}</div>`;
}
// Plain-text fallback (clients that don't render HTML): title then link.
function alertText(items, cfg, opts) {
  opts = opts || {};
  const topic = (cfg && cfg.topic) || 'Universal Radar';
  const title = opts.kind === 'risk' ? (topic + ' — Risk alert: ' + (opts.label || '')) : opts.kind === 'spike' ? (topic + ' — Coverage spike') : (topic + ' — News');
  const sub = opts.kind === 'spike' && opts.note ? opts.note : (items.length + ' mention(s):');
  return title + '\n' + sub + '\n\n' + items.slice(0, 15).map(i => `- ${i.title || '(untitled)'}${(i.risk && i.risk.length) ? ' [' + i.risk.join(', ') + ']' : ''}\n  ${i.source || 'Web'}${i.author ? ' · ' + i.author : ''}${i.link ? '\n  ' + i.link : ''}`).join('\n\n');
}
// Email subject — plain and professional, no emoji.
function alertSubject(cfg, opts) {
  opts = opts || {};
  const topic = cfg.topic || 'Universal Radar';
  if (opts.kind === 'risk') return `${topic} - Risk alert: ${opts.label || 'flagged coverage'}`;
  if (opts.kind === 'spike') return `${topic} - Coverage spike detected`;
  return cfg.alertSubject || `${topic} - News`;
}

// Crisis alert via email using Resend (secrets RESEND_API_KEY + ALERT_EMAIL; optional ALERT_FROM).
async function sendEmailAlert(items, cfg, opts) {
  const key = process.env.RESEND_API_KEY, to = recipients();
  if (!key || !to.length) return false;
  const from = process.env.ALERT_FROM || 'Universal Radar <onboarding@resend.dev>';
  const html = alertHtml(items, cfg, opts);
  try {
    const r = await withTimeout(fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, subject: alertSubject(cfg, opts), html })
    }), 9000);
    if (!r.ok) console.warn('Email alert failed: HTTP ' + r.status + ' ' + (await r.text()).slice(0, 160));
    return r.ok;
  } catch (e) { console.warn('Email alert error: ' + e.message); return false; }
}

// Set the AgentMail inbox's From display name (runs every scan, so it's always correct).
async function ensureSenderName(cfg) {
  const key = process.env.AGENTMAIL_API_KEY, inbox = process.env.AGENTMAIL_INBOX_ID || cfg.agentmailInbox;
  if (!key || !inbox) return;
  const senderName = cfg.senderName || 'Universal Radar';
  try {
    const pr = await withTimeout(fetch(`https://api.agentmail.to/v0/inboxes/${encodeURIComponent(inbox)}`, {
      method: 'PATCH', headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ display_name: senderName })
    }), 6000);
    if (pr.ok) console.log('Sender display name set to "' + senderName + '".');
    else console.warn('Set display name failed: HTTP ' + pr.status + ' :: ' + (await pr.text()).slice(0, 400));
  } catch (e) { console.warn('Set display name error: ' + e.message); }
}

// Crisis alert via AgentMail (secrets AGENTMAIL_API_KEY + AGENTMAIL_INBOX_ID + ALERT_EMAIL).
async function sendAgentMail(items, cfg, opts) {
  const key = process.env.AGENTMAIL_API_KEY, inbox = process.env.AGENTMAIL_INBOX_ID || cfg.agentmailInbox, to = recipients();
  if (!key || !inbox || !to.length) return false;
  const html = alertHtml(items, cfg, opts);
  const text = alertText(items, cfg, opts);
  try {
    const r = await withTimeout(fetch(`https://api.agentmail.to/v0/inboxes/${encodeURIComponent(inbox)}/messages/send`, {
      method: 'POST', headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, subject: alertSubject(cfg, opts), text, html })
    }), 9000);
    if (!r.ok) console.warn('AgentMail alert failed: HTTP ' + r.status + ' ' + (await r.text()).slice(0, 160));
    return r.ok;
  } catch (e) { console.warn('AgentMail alert error: ' + e.message); return false; }
}

async function sendAlert(items, cfg, opts) {
  const tg = await sendTelegram(items, cfg, opts);
  // Email channel: AgentMail if its key is set, otherwise Resend.
  const em = process.env.AGENTMAIL_API_KEY ? await sendAgentMail(items, cfg, opts) : await sendEmailAlert(items, cfg, opts);
  return tg || em;
}

async function fetchFeed(feed) {
  try { const parsed = await withTimeout(parser.parseURL(feed.url), 9000); return (parsed && parsed.items) || []; }
  catch (e) { console.warn(`  ! ${feed.name}: ${e.message}`); return null; }
}

async function run() {
  const cfg = readJSON(CONFIG, {});
  await ensureSenderName(cfg);
  const prev = readJSON(OUT, { items: [] });
  const byId = new Map();
  for (const it of (prev.items || [])) {
    // backfill derived fields on items collected before these features existed
    const txt = (it.title || '') + ' ' + (it.summary || '');
    if (it.sentiment === undefined) it.sentiment = sentimentOf(txt, cfg);
    if (it.reach === undefined) it.reach = reachOf(it.source, it.link, cfg);
    if (it.risk === undefined) it.risk = riskOf(txt, cfg);
    if (it.themes === undefined) it.themes = themesOf(txt, cfg);
    byId.set(it.id, it);
  }

  const entities = entitiesOf(cfg);
  const discovered = (readJSON(FEEDS, { feeds: [] }).feeds) || [];
  const customFeeds = [...(cfg.customFeeds || []), ...discovered]
    .filter(f => f && f.url).map(f => ({ name: f.name || f.url, url: f.url }));
  console.log(`Entities: ${entities.map(e => e.name).join(', ')} | custom feeds: ${customFeeds.length}`);

  // Build the full task list (entity x feed), then fetch with a concurrency pool
  // so hundreds of feeds finish in minutes instead of serially.
  const failedDomains = (readJSON(FAILED, { domains: [] }).domains) || [];
  const health = readJSON(HEALTH, { feeds: {} });
  if (!health.feeds) health.feeds = {};
  const nowISO = new Date().toISOString();
  const PRUNE_AT = cfg.pruneAt || 6;           // consecutive failures before a feed is pruned
  const compLangs = (cfg.languages || []).slice(0, cfg.competitorLangCount || 4);

  const tasks = [];
  let prunedSkipped = 0;
  for (const ent of entities) {
    let feeds = ent.main
      ? googleNewsFeeds(ent.keywords, cfg).concat(bingNewsFeeds(ent.keywords, cfg)).concat(redditFeeds(ent.keywords, cfg)).concat(youtubeFeeds(ent.keywords, cfg)).concat(customFeeds).concat(siteQueryFeeds(ent.keywords, cfg, failedDomains))
      : googleNewsFeeds(ent.keywords, cfg, compLangs).concat(bingNewsFeeds(ent.keywords, cfg)).concat(redditFeeds(ent.keywords, cfg));
    for (const feed of feeds) {
      // Prune: skip RSS feeds that have failed many runs in a row (give them an
      // occasional retry in case they recover). Search sources are never pruned.
      if (!feed.prematched) {
        const h = health.feeds[feed.url];
        if (h && h.fails >= PRUNE_AT && Math.random() > 0.12) { prunedSkipped++; continue; }
      }
      tasks.push({ ent, feed });
    }
  }
  console.log(`Fetching ${tasks.length} feeds (${prunedSkipped} pruned)…`);

  let added = 0, scanned = 0, ti = 0, responded = 0, failed = 0;
  const CONC = cfg.concurrency || 50;
  async function worker() {
    while (ti < tasks.length) {
      const { ent, feed } = tasks[ti++];
      const key = feed.youtube ? 'youtube' : feed.url;
      const items = feed.youtube ? await fetchYouTube(feed.query) : await fetchFeed(feed);
      const h = health.feeds[key] || (health.feeds[key] = { fails: 0 });
      if (items === null) { h.fails = (h.fails || 0) + 1; h.lastTryAt = nowISO; failed++; continue; }
      h.fails = 0; h.lastOkAt = nowISO; responded++;
      for (const item of items.slice(0, cfg.perFeedLimit || 60)) {
        scanned++;
        try {
          if (!passesGlobal(item, cfg)) continue;
          const hit = hitKeywords(item, ent.keywords);
          // Search engines (Google/Bing News) already matched the query, so keep their items even
          // if the snippet doesn't repeat the phrase. Custom/discovered feeds must mention the entity.
          if (!feed.prematched && ent.keywords.length && hit.length === 0) continue;
          const rec = toRecord(item, feed, ent.name, hit, cfg);
          const existing = byId.get(rec.id);
          if (existing) {
            // Clean attribution: the main brand (EVA) always wins over a competitor, so an
            // article mentioning EVA counts as EVA — never double-counted as a competitor.
            if (ent.main && existing.entity !== ent.name) existing.entity = ent.name;
            // Same article from another source: enrich a missing byline (and adopt the
            // outlet's own name) from a copy that carries one — e.g. the outlet's RSS feed
            // over the bare search-engine result.
            if (!existing.author && rec.author) {
              existing.author = rec.author;
              if (!feed.prematched && rec.source) existing.source = rec.source;
            }
            // Prefer a real publisher URL over a Google News redirect link (which can hit
            // Google's "automated queries" wall). Bing and direct feeds give real URLs.
            const isGoogle = u => /news\.google\.com/.test(u || '');
            if (isGoogle(existing.link) && rec.link && !isGoogle(rec.link)) {
              existing.link = rec.link;
              if (!feed.prematched && rec.source) existing.source = rec.source;
            }
            // keep reach in step with the best-known source/link
            existing.reach = reachOf(existing.source, existing.link, cfg);
            continue;
          }
          byId.set(rec.id, rec);
          added++;
        } catch (_) { /* skip any malformed item — never let it kill the run */ }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONC, tasks.length) }, worker));

  health.lastRun = { at: nowISO, feedsTotal: tasks.length, responded, failed, newMentions: added, pruned: prunedSkipped };
  fs.writeFileSync(HEALTH, JSON.stringify(health, null, 1));

  let all = Array.from(byId.values()).sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
  const cap = cfg.maxItems || 1500;
  if (all.length > cap) all = all.slice(0, cap);

  // Manual test alert: dispatch the workflow with test_alert=true to fire one email now.
  if (process.env.TEST_ALERT === 'true') {
    const topicT = cfg.topic || '';
    const sample = all.filter(i => i.entity === topicT).slice(0, 5);
    const testItems = sample.length ? sample : [{ title: `Test alert — ${cfg.title || 'Universal Radar'} is working`, source: 'Universal Radar', link: cfg.repoUrl || '' }];
    const ok = await sendAlert(testItems, cfg);
    console.log('TEST_ALERT send: ' + (ok ? 'sent to recipients' : 'FAILED (check keys/recipients)'));
  }

  // Crisis alerts: new, recent, main-brand mentions hitting a risk keyword
  const crisis = (cfg.crisisKeywords || []).map(norm).filter(Boolean);
  if (crisis.length) {
    const maxAge = (cfg.alertMaxAgeDays || 3) * 86400000;
    const topic = cfg.topic || '';
    const alerts = all.filter(i => i.entity === topic && !i.alerted
      && (Date.now() - new Date(i.publishedAt).getTime()) <= maxAge
      && crisis.some(k => norm((i.title || '') + ' ' + (i.summary || '')).includes(k)));
    if (alerts.length) {
      const types = [...new Set(alerts.flatMap(i => i.risk || []))];
      const opts = types.length ? { kind: 'risk', label: types.join(', ') } : {};
      const ok = await sendAlert(alerts, cfg, opts);
      if (ok) { alerts.forEach(i => i.alerted = true); console.log(`Crisis alert sent (${opts.label || 'general'}) for ${alerts.length} item(s).`); }
    }
  }

  // Early-warning: flag abnormal brand volume or negative-tone spikes vs a 14-day baseline.
  try {
    const topic = cfg.topic || '';
    const brand = all.filter(i => i.entity === topic);
    const today = new Date().toISOString().slice(0, 10);
    const baseDays = []; for (let d = 1; d <= 14; d++) baseDays.push(new Date(Date.now() - d * 86400000).toISOString().slice(0, 10));
    const cnt = (arr, dk) => arr.filter(i => dayKeyISO(i.publishedAt) === dk).length;
    const vols = baseDays.map(dk => cnt(brand, dk));
    const mean = vols.reduce((a, b) => a + b, 0) / (vols.length || 1);
    const sd = Math.sqrt(vols.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (vols.length || 1));
    const todayVol = cnt(brand, today);
    const neg = arr => arr.filter(i => i.sentiment === 'negative');
    const negToday = cnt(neg(brand), today);
    const negMean = baseDays.map(dk => cnt(neg(brand), dk)).reduce((a, b) => a + b, 0) / (baseDays.length || 1);
    const volSpike = todayVol >= (cfg.spikeMinVolume || 4) && todayVol >= Math.max(mean * 2, mean + 2 * sd);
    const negSpike = negToday >= (cfg.spikeMinNeg || 3) && negToday >= Math.max(negMean * 2, negMean + 2);
    health.spike = { date: today, todayVol, baseline: Math.round(mean * 10) / 10, negToday, negBaseline: Math.round(negMean * 10) / 10, volSpike, negSpike, isSpike: volSpike || negSpike };
    if ((volSpike || negSpike) && health.spikeAlertedDate !== today) {
      const note = [volSpike ? `Volume ${todayVol} today vs ~${Math.round(mean)}/day average.` : '', negSpike ? `Negative coverage ${negToday} today vs ~${Math.round(negMean)} average.` : ''].filter(Boolean).join(' ');
      const spikeItems = brand.filter(i => dayKeyISO(i.publishedAt) === today).slice(0, 10);
      const ok = await sendAlert(spikeItems.length ? spikeItems : brand.slice(0, 5), cfg, { kind: 'spike', note });
      if (ok) { health.spikeAlertedDate = today; console.log('Spike alert sent: ' + note); }
    }
  } catch (e) { console.warn('Spike check error: ' + e.message); }
  fs.writeFileSync(HEALTH, JSON.stringify(health, null, 1));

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

export { norm, hitKeywords, passesGlobal, sourceOf, cleanTitle, cleanLink, entitiesOf, googleNewsFeeds, bingNewsFeeds, redditFeeds, siteQueryFeeds };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Exit immediately once the data is written — don't wait for abandoned feed
  // connections (cut off at 9s) to close on their own, which can add many minutes.
  run().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
}
