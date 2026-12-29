// Universal Radar — journalist requests (HARO by Featured, Source of Sources, Qwoted digests).
// Reads the request digests that arrive in the app's AgentMail inbox, splits them into single requests,
// tags each with the app's topics (Health, Medical, Pharma, Investment in pharma manufacturing, Sports)
// and writes data/requests.json for the dashboard and the email digest. No AI.
import fs from 'node:fs';

const OUT = 'data/requests.json';
const readJSON = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const CFG = readJSON('config.json', {});
const KEY = process.env.AGENTMAIL_API_KEY || '';
const INBOX = process.env.AGENTMAIL_INBOX_ID || CFG.agentmailInbox || '';
const API = 'https://api.agentmail.to/v0';
const SENDERS = /helpareporter|featured\.com|haro|sourceofsources|source of sources|qwoted|connectively|responsesource|journorequest/i;
const KEEP_DAYS = 30;

const TOPIC_RX = {
  pharma: /\b(pharma\w*|drugs?|drugmakers?|medicines?|medications?|pharmacy|pharmacies|pharmacists?|biosimilars?|generics?|vaccines?|fda|ema|prescriptions?|antibiotics?|insulin|biotech\w*|glp-?1|ozempic|wegovy|semaglutide|clinical trials?)\b/i,
  medical: /\b(hospitals?|doctors?|physicians?|surgery|surgeons?|clinical|clinics?|patients?|treatments?|therapy|therapies|diagnos\w+|medical|oncolog\w+|cardiolog\w+|nurses?|dermatolog\w+|dentists?|healthcare providers?)\b/i,
  health: /\b(health\w*|wellness|nutrition\w*|diet\w*|diseases?|virus|outbreak|pandemic|mental health|obesity|diabetes|cancer|fitness|sleep|public health|longevity|women'?s health|menopause)\b/i,
  invest: /\b((pharma\w*|drug|biotech\w*|medicine)\b.{0,60}\b(manufactur\w*|factory|plant|facility|investment|invest\w*|expansion|reshoring|onshoring|supply chain|production))|((manufactur\w*|factory|plant|facility|investment|reshoring|onshoring|supply chain|production)\b.{0,60}\b(pharma\w*|drugs?|biotech\w*|medicines?))/i,
  sports: /\b(sports?|athletes?|football|soccer|basketball|tennis|golf|marathon|olympi\w+|fifa|nba|nfl|coach(es|ing)?|fitness coach|sports medicine)\b/i
};
const topicsOf = t => Object.keys(TOPIC_RX).filter(k => TOPIC_RX[k].test(t));

const clean = s => String(s || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
const htmlToText = h => String(h || '').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

// field labels used by HARO and similar digests
const FIELDS = ['Summary', 'Name', 'Category', 'Email', 'Media Outlet', 'Media Outlet Name', 'Outlet', 'Media Outlet Website', 'Website', 'Deadline', 'Query', 'Requirements', 'Publication', 'Journalist', 'Reply to'];
const LABEL_RX = new RegExp('^\\s*(?:\\d+\\)\\s*)?(' + FIELDS.map(f => f.replace(/ /g, '\\s+')).join('|') + ')\\s*:\\s*', 'i');
function parseDigest(text, receivedAt, source) {
  const lines = clean(text).split('\n');
  const blocks = []; let cur = null, field = null;
  for (const raw of lines) {
    const m = raw.match(LABEL_RX);
    if (m) {
      const f = m[1].replace(/\s+/g, ' ').toLowerCase();
      if (f === 'summary') { if (cur) blocks.push(cur); cur = {}; }
      if (!cur) cur = {};
      field = f; cur[field] = (cur[field] ? cur[field] + ' ' : '') + raw.slice(m[0].length).trim();
      continue;
    }
    if (cur && field && raw.trim()) {
      if (/^-{3,}|^={3,}|^back to top/i.test(raw.trim())) { field = null; continue; }
      cur[field] = (cur[field] + '\n' + raw.trim()).slice(0, 4000);
    }
  }
  if (cur) blocks.push(cur);
  return blocks.filter(b => b.summary && (b.query || b.requirements)).map(b => {
    const summary = clean(b.summary).replace(/^\d+\)\s*/, '').slice(0, 240);
    const query = clean([b.query, b.requirements ? 'Requirements: ' + b.requirements : ''].filter(Boolean).join('\n\n')).slice(0, 2500);
    const reply = ((b.email || b['reply to'] || '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i) || [''])[0].toLowerCase();
    const outlet = clean(b['media outlet'] || b['media outlet name'] || b.outlet || b.publication || '').slice(0, 160);
    const site = ((b['media outlet website'] || b.website || outlet).match(/https?:\/\/\S+|[a-z0-9-]+\.[a-z.]{2,}\S*/i) || [''])[0];
    const deadlineText = clean(b.deadline || '').slice(0, 80);
    const dl = parseDeadline(deadlineText, receivedAt);
    const topics = topicsOf(summary + ' ' + query + ' ' + (b.category || ''));
    const id = 'q_' + Buffer.from(summary + '|' + reply).toString('base64').replace(/[^a-z0-9]/gi, '').slice(0, 24);
    return { id, source, receivedAt, summary, query, category: clean(b.category || '').slice(0, 60), journalist: clean(b.name || b.journalist || '').slice(0, 100),
      outlet: outlet.replace(/https?:\/\/\S+/g, '').trim() || outlet, outletUrl: site ? (site.startsWith('http') ? site : 'https://' + site) : '', replyTo: reply,
      deadline: isNaN(dl) ? '' : new Date(dl).toISOString(), deadlineText, topics, relevant: topics.length > 0 };
  });
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const TZ = { est: -5, edt: -4, et: -5, cst: -6, cdt: -5, mst: -7, mdt: -6, pst: -8, pdt: -7, pt: -8, utc: 0, gmt: 0, bst: 1, cet: 1, cest: 2 };
// "7:00 PM EST - 30 December", "Dec 30, 2026 5pm ET", or any date the JS parser understands
function parseDeadline(t, receivedAt) {
  if (!t) return NaN;
  const tm = t.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b\s*([a-z]{2,4})?/i) || t.match(/(\d{1,2}):(\d{2})()\s*([a-z]{2,4})?/i);
  const dm = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,})|\b([a-z]{3,})\.?\s+(\d{1,2})\b/i);
  if (!dm) { const d0 = Date.parse(t); return d0; }
  const day = +(dm[1] || dm[4]); const mon = MONTHS.indexOf(String(dm[2] || dm[3]).slice(0, 3).toLowerCase()); if (mon < 0) return NaN;
  let h = 23, mi = 59, off = 0;
  if (tm) { h = +tm[1] % 12 + (/pm/i.test(tm[3] || '') ? 12 : 0); if (!tm[3]) h = +tm[1]; mi = +(tm[2] || 0); off = TZ[String(tm[4] || 'utc').toLowerCase()] ?? 0; }
  const ym = t.match(/\b(20\d{2})\b/);
  const ref = new Date(receivedAt || Date.now()); let y = ym ? +ym[1] : ref.getUTCFullYear();
  let ts = Date.UTC(y, mon, day, h - off, mi);
  if (!ym && ts < ref.getTime() - 30 * 864e5) ts = Date.UTC(y + 1, mon, day, h - off, mi);   // a January deadline received in December
  return ts;
}
async function api(path) {
  const r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + KEY } });
  if (!r.ok) throw new Error('AgentMail HTTP ' + r.status);
  return r.json();
}

async function run() {
  const store = readJSON(OUT, { updatedAt: null, inbox: INBOX, items: [], processed: [] });
  store.inbox = INBOX; store.items = store.items || []; store.processed = store.processed || [];
  if (!KEY || !INBOX) { console.log('Journalist requests: AgentMail key or inbox not set; skipping.'); store.status = 'no-inbox'; fs.writeFileSync(OUT, JSON.stringify(store)); return; }
  let added = 0, digests = 0;
  try {
    const list = await api(`/inboxes/${encodeURIComponent(INBOX)}/messages?limit=50`);
    for (const m of list.messages || []) {
      if (store.processed.includes(m.message_id)) continue;
      const from = String(m.from || ''), subject = String(m.subject || '');
      if (!SENDERS.test(from + ' ' + subject)) continue;
      const full = await api(`/inboxes/${encodeURIComponent(INBOX)}/messages/${encodeURIComponent(m.message_id)}`);
      const text = full.text || htmlToText(full.html || full.extracted_html || '') || full.extracted_text || '';
      const source = /source ?of ?sources/i.test(from + subject) ? 'Source of Sources' : /qwoted/i.test(from + subject) ? 'Qwoted' : 'HARO (Featured)';
      const reqs = parseDigest(text, m.timestamp || m.created_at || new Date().toISOString(), source);
      digests++;
      for (const q of reqs) if (!store.items.some(x => x.id === q.id)) { store.items.push(q); added++; }
      store.processed.push(m.message_id);
    }
    store.status = 'ok';
  } catch (e) { console.log('Journalist requests: ' + e.message); store.status = 'error: ' + e.message; }
  const cutoff = Date.now() - KEEP_DAYS * 864e5;
  store.items = store.items.filter(q => Date.parse(q.receivedAt) > cutoff).sort((a, b) => (b.receivedAt || '').localeCompare(a.receivedAt || ''));
  store.processed = store.processed.slice(-500);
  store.updatedAt = new Date().toISOString();
  store.digests = (store.digests || 0) + digests;
  fs.writeFileSync(OUT, JSON.stringify(store));
  console.log(`Journalist requests: ${digests} new digest(s), ${added} new request(s); ${store.items.filter(q => q.relevant).length} of ${store.items.length} match your topics.`);
}

export { parseDigest };
if (process.argv[1] && process.argv[1].endsWith('requests.js')) run().catch(e => { console.error(e); process.exit(0); });
