// Universal Radar — AI journalist finder.
// Finds real, publicly bylined health / medical / pharma journalists for a region or country,
// using Gemini with Google Search grounding, then VERIFIES each one before keeping it:
//   1. their byline/author page loads and shows their name  -> verified "byline page"
//   2. otherwise, Google Search grounding backs a sentence naming them and their outlet -> verified "search grounding"
//   anything else is dropped. Emails are kept ONLY if printed on the fetched byline page.
// Inputs (env): JR_REGION, JR_COUNTRY, JR_COUNT, JR_BEAT, AI_API_KEY, AI_MODEL
import fs from 'node:fs';

const OUT = 'data/journalists.json';
const CFG = readJSON('config.json', {});
const KEY = process.env.AI_API_KEY || '';
const MODELS = [...new Set([process.env.AI_MODEL, CFG.aiModel, 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite'].filter(Boolean))];
const REGION = (process.env.JR_REGION || '').trim();
const COUNTRY = (process.env.JR_COUNTRY || '').trim();
const WANT = Math.max(1, Math.min(40, parseInt(process.env.JR_COUNT || '15', 10) || 15));
const BEAT = (process.env.JR_BEAT || '').trim() || 'health, medicine, healthcare and the pharmaceutical industry';
const PLACE = COUNTRY || REGION || 'the Middle East and North Africa';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function readJSON(p, d) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// --- text normalisation (Latin + Arabic folding) ---
function norm(s) {
  return String(s || '').toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[إأآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}@.\s-]/gu, ' ').replace(/\s+/g, ' ').trim();
}
function nameOnPage(name, text) {
  const n = norm(name); if (!n || n.length < 4) return false;
  if (text.includes(n)) return true;
  const parts = n.split(' ').filter(w => w.length > 1);
  if (parts.length < 2) return false;
  return text.includes(parts[0]) && text.includes(parts[parts.length - 1]);
}
function htmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
}

async function fetchPage(url) {
  if (!/^https?:\/\//i.test(url || '')) return { ok: false, status: 0 };
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(url, { redirect: 'follow', signal: ac.signal, headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'en,ar;q=0.8,fr;q=0.6' } });
    if (!r.ok) return { ok: false, status: r.status, url: r.url };
    const html = (await r.text()).slice(0, 3_000_000);
    return { ok: true, status: r.status, url: r.url, html, text: htmlToText(html) };
  } catch (e) { return { ok: false, status: 0, error: e.name }; }
  finally { clearTimeout(t); }
}

// resolve a Google grounding redirect link to the real article URL (no body download)
async function resolveRedirect(uri) {
  if (!/vertexaisearch|grounding-api-redirect/.test(uri || '')) return uri;
  try {
    const r = await fetch(uri, { redirect: 'manual', headers: { 'User-Agent': UA } });
    return r.headers.get('location') || uri;
  } catch { return uri; }
}

// --- Gemini with Google Search grounding ---
async function geminiSearch(prompt) {
  let lastErr;
  for (const model of MODELS) {
    try { return await geminiSearchWith(model, prompt); }
    catch (e) { lastErr = e; console.log(`Model ${model} failed: ${e.message.slice(0, 160)}`); }
  }
  throw lastErr || new Error('No model available');
}
async function geminiSearchWith(MODEL, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`;
  const body = { contents: [{ role: 'user', parts: [{ text: prompt }] }], tools: [{ google_search: {} }] };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 429 || r.status >= 500) {
      const msg = String(j.error?.message || '').replace(/\s+/g, ' ');
      console.log(`Gemini ${MODEL} HTTP ${r.status}, try ${attempt}: ${msg.slice(0, 260)}`);
      if (/quota|limit: ?0|billing|exceeded your current quota/i.test(msg) && !/per minute|perminute/i.test(msg)) throw new Error(`quota (${MODEL}): ${msg.slice(0, 160)}`);
      await sleep(12000 * attempt); continue;
    }
    if (!r.ok) throw new Error(`Gemini HTTP ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
    const cand = (j.candidates || [])[0] || {};
    const text = (cand.content?.parts || []).map(p => p.text || '').join('');
    const gm = cand.groundingMetadata || {};
    const chunks = (gm.groundingChunks || []).map(c => ({ uri: c.web?.uri || '', title: c.web?.title || '' }));
    const supports = (gm.groundingSupports || []).map(s => ({ text: s.segment?.text || '', idx: s.groundingChunkIndices || [] }));
    return { text, chunks, supports, queries: gm.webSearchQueries || [] };
  }
  throw new Error('Gemini unavailable after retries');
}

function parseList(text) {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = m ? m[1] : (text.match(/\[[\s\S]*\]/) || [''])[0];
  try { const a = JSON.parse(raw); return Array.isArray(a) ? a : []; } catch { return []; }
}

function buildPrompt(n, exclude) {
  return [
    `Use Google Search to find up to ${n} real, currently active journalists who report on ${BEAT} for news outlets in ${PLACE}.`,
    `Include health/medical/science correspondents, health editors and pharma or business-of-health reporters at newspapers, news sites, TV and radio — in English and in the local language(s).`,
    exclude.length ? `Do NOT include any of these people (already found): ${exclude.join('; ')}.` : '',
    `Rules — follow strictly:`,
    `- Only people you found in search results with a byline or author page. Never invent a person.`,
    `- "profileUrl" must be a real URL from your search results: their author/byline page on the outlet's site, or a specific article they wrote.`,
    `- "email" ONLY if it is printed publicly on their byline/author page. Otherwise "". Never guess or construct an email.`,
    `- "evidence": one short sentence describing what they cover, based on what the source shows.`,
    `Return ONLY a JSON array inside a \`\`\`json code block. Each item:`,
    `{"name":"name as bylined in Latin script","nameNative":"name in native script or \\"\\"","outlet":"","country":"","beat":"","profileUrl":"","email":"","evidence":""}`
  ].filter(Boolean).join('\n');
}

const GENERIC_MAIL = /^(info|news|newsroom|editor|editorial|contact|hello|support|press|admin|webmaster|ads|advert|marketing|sales|letters|feedback|desk|noreply|no-reply)@/i;

async function verify(c, grounding) {
  const out = { ...c, email: '', verified: '', sourceUrl: '' };
  const names = [c.name, c.nameNative].filter(Boolean);
  // 1) byline page
  const pg = await fetchPage(c.profileUrl);
  if (pg.ok) {
    const t = norm(pg.text);
    if (names.some(n => nameOnPage(n, t))) {
      out.verified = 'byline page'; out.sourceUrl = pg.url || c.profileUrl;
      const pageMails = [...new Set((pg.html.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []).map(x => x.toLowerCase()))].filter(x => !GENERIC_MAIL.test(x) && !/\.(png|jpe?g|gif|webp|svg)$/.test(x));
      const claimed = String(c.email || '').toLowerCase().trim();
      if (claimed && pageMails.includes(claimed)) out.email = claimed;
      else {
        // an author page showing exactly one personal email whose local part matches the name
        const toks = norm(c.name).split(' ').filter(w => w.length > 2);
        const mine = pageMails.filter(m => toks.some(tk => m.split('@')[0].includes(tk)));
        if (mine.length === 1) out.email = mine[0];
      }
      return out;
    }
  }
  // 2) Google Search grounding: a supported sentence names the person (and ideally the outlet)
  const nn = names.map(norm); const outlet = norm(c.outlet);
  for (const s of grounding.supports) {
    const st = norm(s.text);
    if (nn.some(n => nameOnPage(n, st)) && (!outlet || st.includes(outlet.split(' ')[0]))) {
      const chunk = grounding.chunks[s.idx[0]];
      out.verified = 'search grounding';
      out.sourceUrl = chunk ? await resolveRedirect(chunk.uri) : (c.profileUrl || '');
      return out;
    }
  }
  return null;
}

function slug(s) { return norm(s).replace(/\s+/g, '-').slice(0, 60); }

async function run() {
  const store = readJSON(OUT, { updatedAt: null, items: [], runs: [] });
  store.items = store.items || []; store.runs = store.runs || [];
  const runInfo = { at: new Date().toISOString(), region: REGION, country: COUNTRY, beat: BEAT, wanted: WANT, suggested: 0, verified: 0, added: 0, dropped: [], status: 'ok' };

  if (!KEY) {
    runInfo.status = 'error'; runInfo.error = 'AI_API_KEY secret is not set';
    console.log('No AI_API_KEY — cannot search.');
  } else {
    const known = new Set(store.items.map(i => norm(i.name)));
    const keep = []; const seen = new Set();
    for (let round = 1; round <= 3 && keep.length < WANT; round++) {
      const need = Math.min(15, WANT - keep.length);
      const exclude = [...store.items.filter(i => (!COUNTRY || i.country === COUNTRY)).map(i => i.name), ...keep.map(k => k.name)].slice(0, 80);
      let g;
      try { g = await geminiSearch(buildPrompt(need, exclude)); }
      catch (e) { console.log('Search failed:', e.message); runInfo.status = 'error'; runInfo.error = e.message.slice(0, 200); break; }
      const list = parseList(g.text);
      console.log(`Round ${round}: ${list.length} suggested, ${g.chunks.length} sources, queries: ${g.queries.slice(0, 4).join(' | ')}`);
      if (!list.length) break;
      runInfo.suggested += list.length;
      let newThisRound = 0;
      for (const c of list) {
        const k = norm(c.name);
        if (!k || seen.has(k)) continue; seen.add(k);
        const v = await verify(c, g);
        if (!v) { runInfo.dropped.push(c.name); console.log(`  ✗ ${c.name} (${c.outlet}) — could not verify`); continue; }
        runInfo.verified++;
        console.log(`  ✓ ${c.name} (${c.outlet}) — ${v.verified}${v.email ? ' + email' : ''}`);
        if (known.has(k)) continue;
        keep.push(v); newThisRound++;
        if (keep.length >= WANT) break;
      }
      if (!newThisRound) break;
      await sleep(3000);
    }
    for (const v of keep) {
      store.items.push({
        id: 'ai_' + slug(v.name) + '_' + slug(v.outlet).slice(0, 20),
        type: 'journalist', name: String(v.name).trim(), nameNative: String(v.nameNative || '').trim(),
        outlet: String(v.outlet || '').trim(), country: String(v.country || COUNTRY || '').trim(), region: REGION,
        beat: String(v.beat || '').trim(), email: v.email || '', phone: '',
        sourceUrl: v.sourceUrl, verified: v.verified,
        notes: [String(v.evidence || '').trim(), v.email ? 'Email published on byline page.' : ''].filter(Boolean).join(' '),
        foundAt: runInfo.at
      });
    }
    runInfo.added = keep.length;
  }
  runInfo.dropped = runInfo.dropped.slice(0, 40);
  store.runs.unshift(runInfo); store.runs = store.runs.slice(0, 30);
  store.updatedAt = runInfo.at;
  fs.writeFileSync(OUT, JSON.stringify(store, null, 1));
  console.log(`Done: ${runInfo.suggested} suggested, ${runInfo.verified} verified, ${runInfo.added} new added for ${PLACE}. Status: ${runInfo.status}`);
}

run().catch(e => { console.error(e); process.exit(1); });
