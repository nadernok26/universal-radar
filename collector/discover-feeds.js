// Universal Radar — RSS feed discovery (runs on GitHub Actions, open network)
// Reads data/sites.json, finds each site's RSS/Atom feed (page <link> tag first,
// then common patterns), validates it, and writes:
//   data/feeds.json          -> working feeds the collector will use
//   data/feed-discovery.json -> full per-site results (success + failed)
//   data/feed-discovery.csv  -> same, as a downloadable spreadsheet

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const SITES = path.join(ROOT, 'data', 'sites.json');
const FEEDS = path.join(ROOT, 'data', 'feeds.json');
const REPORT = path.join(ROOT, 'data', 'feed-discovery.json');
const CSV = path.join(ROOT, 'data', 'feed-discovery.csv');
const FAILED = path.join(ROOT, 'data', 'failed-domains.json');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const CONCURRENCY = 14;
const TIMEOUT = 12000;
const CANDIDATES = ['/feed/', '/feed', '/rss', '/rss.xml', '/index.xml', '/atom.xml', '/feed/rss/', '/?feed=rss2', '/feeds/posts/default?alt=rss', '/en/rss', '/rss/all.xml'];

function readJSON(p, fb) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return fb; } }

async function fetchText(url, limit) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'User-Agent': UA, 'Accept': '*/*' } });
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    const text = await r.text();
    return { ok: r.ok, status: r.status, ct, text: limit ? text.slice(0, limit) : text, url: r.url };
  } catch (e) { return { ok: false, status: 0, ct: '', text: '', err: (e && e.name === 'AbortError') ? 'timeout' : String(e.message || e) }; }
  finally { clearTimeout(t); }
}

function isFeedBody(text) {
  const head = (text || '').slice(0, 1500).trim();
  return /^<\?xml/i.test(head) || /<rss\b/i.test(head) || /<feed\b/i.test(head) || /<rdf:rdf/i.test(head);
}

async function validateFeed(url) {
  const r = await fetchText(url, 4000);
  if (!r.ok) return false;
  if (/xml|rss|atom/.test(r.ct) && isFeedBody(r.text)) return true;
  return isFeedBody(r.text);
}

function feedLinksFromHtml(html, base) {
  const out = [];
  const tags = html.match(/<link\b[^>]*>/gi) || [];
  for (const tag of tags) {
    if (!/rel=["']?[^"'>]*alternate/i.test(tag)) continue;
    if (!/type=["']?application\/(rss|atom)\+xml/i.test(tag)) continue;
    const m = tag.match(/href=["']?([^"'>\s]+)/i);
    if (m) { try { out.push(new URL(m[1], base).toString()); } catch (_) {} }
  }
  return out;
}

async function discover(site) {
  const base = site.website;
  // 1) homepage -> <link rel=alternate type=rss/atom>
  const home = await fetchText(base, 300000);
  if (home.ok && home.text) {
    for (const link of feedLinksFromHtml(home.text, home.url || base)) {
      if (await validateFeed(link)) return { status: 'ok', feed: link, how: 'link-tag' };
    }
  }
  // 2) common candidate paths
  let origin;
  try { origin = new URL(base).origin; } catch (_) { origin = base; }
  for (const c of CANDIDATES) {
    const url = origin + c;
    if (await validateFeed(url)) return { status: 'ok', feed: url, how: 'pattern' };
  }
  const reason = home.ok ? 'no feed link or pattern matched' : ('homepage ' + (home.err || ('HTTP ' + home.status)));
  return { status: 'failed', feed: '', reason };
}

async function pool(items, n, worker) {
  const res = new Array(items.length); let i = 0, done = 0;
  async function run() {
    while (i < items.length) {
      const k = i++;
      res[k] = await worker(items[k], k);
      if ((++done) % 100 === 0) console.log(`  …${done}/${items.length}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
  return res;
}

function csvEsc(v) { v = (v == null ? '' : String(v)); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }

async function run() {
  const sites = readJSON(SITES, []);
  const cfg = readJSON(path.join(ROOT, 'config.json'), {});
  const existing = new Set((cfg.customFeeds || []).map(f => (f.url || '').toLowerCase()));
  console.log(`Discovering feeds for ${sites.length} sites (concurrency ${CONCURRENCY})…`);

  const results = await pool(sites, CONCURRENCY, async (s) => {
    const d = await discover(s);
    return { name: s.name, country: s.country, region: s.region, website: s.website, status: d.status, feed: d.feed || '', how: d.how || '', reason: d.reason || '' };
  });

  const ok = results.filter(r => r.status === 'ok');
  const seen = new Set(existing);
  const feeds = [];
  for (const r of ok) {
    const u = r.feed.toLowerCase();
    if (seen.has(u)) continue; seen.add(u);
    feeds.push({ name: r.name, url: r.feed, country: r.country, region: r.region });
  }

  fs.writeFileSync(FEEDS, JSON.stringify({ generatedAt: new Date().toISOString(), count: feeds.length, feeds }, null, 1));
  fs.writeFileSync(REPORT, JSON.stringify({ generatedAt: new Date().toISOString(), total: results.length, success: ok.length, failed: results.length - ok.length, results }, null, 1));
  const header = ['name', 'country', 'region', 'website', 'status', 'feed', 'how', 'reason'];
  const csv = [header.join(',')].concat(results.map(r => header.map(h => csvEsc(r[h])).join(','))).join('\n');
  fs.writeFileSync(CSV, '\ufeff' + csv);

  // failed domains -> used by the collector for Google News site: coverage
  const failedDomains = [...new Set(results.filter(r => r.status !== 'ok').map(r => { try { return new URL(r.website).hostname.replace(/^www\./, ''); } catch (_) { return null; } }).filter(Boolean))];
  fs.writeFileSync(FAILED, JSON.stringify({ generatedAt: new Date().toISOString(), count: failedDomains.length, domains: failedDomains }, null, 1));

  console.log(`Done. ${ok.length}/${results.length} sites have feeds; ${feeds.length} new added to data/feeds.json.`);
}

run().catch(e => { console.error(e); process.exit(1); });
