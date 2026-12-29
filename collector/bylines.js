// Universal Radar — Byline harvester (no AI).
// Builds a database of real health / medical / pharma journalists by reading the author
// metadata that news sites publish on their own article pages.
//
//   For each outlet in data/sites.json (1,800 outlets, 100+ countries):
//     1. respect robots.txt
//     2. find recent health articles: the site's health section(s), its news sitemap, its RSS feeds
//     3. open each article and read the author from its structured data (JSON-LD, meta tags, rel=author)
//     4. drop agencies, desks, staff and outlet names; keep real people
//     5. count health articles per journalist, keep sample articles as proof
//     6. emails / social handles ONLY when printed on the journalist's own author page on that outlet
//   Plus (own coverage): reads the author of your brand & competitor mentions where the article
//   address is known (Bing links) or the headline matches an article the harvester has read.
//
// Inputs (env): BY_REGION, BY_COUNTRY, BY_MAX_OUTLETS, BY_BUDGET_MIN
// Outputs: data/journalist-db.json (dashboard), data/mention-authors.json (dashboard), data/bylines-state.json (crawler)
import fs from 'node:fs';
import crypto from 'node:crypto';
import Parser from 'rss-parser';
import { regionOf, canonCountry, REGIONS, normPhone, countryFromHost } from './geo.js';

function hostOfSite(u) { try { return new URL(u).hostname.replace(/^www\d?\./, '').toLowerCase(); } catch { return ''; } }
const SITES = (() => {
  // original outlet list + outlets discovered in Google News health coverage worldwide; regions from real geography
  const seen = new Set(), out = [];
  const add = (name, website, country) => { let h = ''; try { h = new URL(website).hostname.replace(/^www\d?\./, '').toLowerCase(); } catch {} if (!h || seen.has(h)) return; seen.add(h); const c = canonCountry(country); out.push({ name, website, country: c, region: regionOf(c) }); };
  for (const s of readJSON('data/sites.json', [])) if (s.website) add(s.name, s.website, s.country);
  for (const o of (readJSON('config.json', {}).extraOutlets || [])) { if (o && o.website) { const w = /^https?:/i.test(o.website) ? o.website : 'https://' + o.website; add(o.name || hostOfSite(w), w, o.country || countryFromHost(hostOfSite(w)) || ''); const x = out.find(y => y.website === w); if (x) x.mine = true; } }
  for (const o of (readJSON('data/outlets-discovered.json', { outlets: [] }).outlets || [])) add(o.name, o.website, o.country);
  // sites that already write about your brand and competitors (from your mentions)
  for (const m of (readJSON('data/mentions.json', { items: [] }).items || [])) {
    let h = '';
    try { const u = new URL(m.link || ''); if (/bing\.com$/.test(u.hostname)) h = hostOfSite(u.searchParams.get('url') || ''); } catch {}
    if (!h && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(String(m.source || ''))) h = String(m.source).toLowerCase().replace(/^www\./, '');
    const c = h && countryFromHost(h); if (h && c) add(h, 'https://' + h, c);
  }
  return out;
})();
const FEEDS = readJSON('data/feeds.json', { feeds: [] }).feeds || [];
const CFG = readJSON('config.json', {});
const MENTIONS = readJSON('data/mentions.json', { items: [] });
const DB_FILE = 'data/journalist-db.json', MA_FILE = 'data/mention-authors.json', ST_FILE = 'data/bylines-state.json';

const REGION = (process.env.BY_REGION || '').trim();
const COUNTRY = (process.env.BY_COUNTRY || '').trim();
const WORLD = /^(world|worldwide|all|global)$/i.test(REGION);
const TARGETED = !!(REGION || COUNTRY);
const ENRICH_ONLY = String(process.env.BY_MAX_OUTLETS || '').trim() === '0';
const MAX_OUTLETS = ENRICH_ONLY ? 0 : (parseInt(process.env.BY_MAX_OUTLETS || '', 10) || (TARGETED && !/^(world|worldwide|all|global)$/i.test((process.env.BY_REGION || '').trim()) ? 320 : 400));
const BUDGET_MS = (parseFloat(process.env.BY_BUDGET_MIN || '') || 28) * 60000;
const PARALLEL = 8, PER_OUTLET_ARTICLES = 30, HOST_GAP_MS = 700, MENTION_FETCHES = 60;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const T0 = Date.now();
const outOfTime = () => Date.now() - T0 > BUDGET_MS;

function readJSON(p, d) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } }
const sleep = ms => new Promise(r => setTimeout(r, ms));
// never let a single slow site stall the run
function withTimeout(promise, ms, fallback) {
  let t; return Promise.race([Promise.resolve(promise).catch(() => fallback), new Promise(r => { t = setTimeout(() => r(fallback), ms); })]).finally(() => clearTimeout(t));
}
// feed/XML values can be objects ({_: 'text', $: {...}}) — always turn them into plain text safely
function toStr(x) {
  if (x == null) return '';
  if (typeof x === 'string') return x;
  if (typeof x === 'number') return String(x);
  if (Array.isArray(x)) return x.map(toStr).filter(Boolean).join(', ');
  if (typeof x === 'object') return toStr(x._ ?? x['@value'] ?? x['#text'] ?? x.name ?? x.term ?? '');
  return '';
}
const h8 = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 10);

/* ---------------- text helpers ---------------- */
function norm(s) {
  return String(s || '').toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[إأآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(laquo|raquo|hellip|mdash|ndash|rsquo|lsquo|ldquo|rdquo|bull|middot|shy|zwnj|zwj|lrm|rlm);/g, (_, n) => ({ laquo: '«', raquo: '»', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', bull: '•', middot: '·', shy: '', zwnj: '', zwj: '', lrm: '', rlm: '' })[n])
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}
const stripTags = s => decodeEntities(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\d?\./, '').toLowerCase(); } catch { return ''; } }
function absUrl(href, base) { try { const u = new URL(decodeEntities(href), base); u.hash = ''; return u.href; } catch { return ''; } }
function sameSite(u, host) { const h = hostOf(u); return h === host || h.endsWith('.' + host) || host.endsWith('.' + h); }

/* ---------------- health lexicon ---------------- */
const HEALTH_LATIN = /\b(health|healthcare|medical|medicine|medicines|hospitals?|pharma|pharmaceuticals?|drugs?|drugmakers?|vaccines?|vaccination|diseases?|cancer|diabetes|doctors?|patients?|clinics?|clinical|wellness|virus|viral|outbreak|epidemic|pandemic|surgery|surgeons?|therapy|treatments?|biotech|nutrition|mental health|obesity|cardiac|heart disease|stroke|alzheimer|dementia|hiv|aids|malaria|tuberculosis|antibiotics?|fda|ema|who|nhs|insulin|oncology|biosimilars?|generics?|generic drugs?|pharmacy|pharmacies|pharmacists?|prescriptions?|therapeutics|medications?|medtech|healthtech|medical devices?|pediatric|paediatric|nursing|nurses|sante|santé|medicale?|médicale?|médecins?|hôpital|hopital|médicaments?|medicaments?|vaccins?|maladies?|pharmaceutique|salud|saude|saúde|médicos?|medicos?|hospitales?|medicamentos?|vacunas?|enfermedad|gesundheit|medizin|krankenhaus|arzneimittel|impfung|salute|medicina|farmaci|ospedale)\b/i;
const HEALTH_AR = [' صحه ', ' الصحه ', 'صحي ', 'صحيه', ' طبي', ' الطب ', 'اطباء', 'طبيب', 'مستشفي', 'دواء', 'الدواء', 'ادويه', 'لقاح', ' مرض ', ' المرض ', 'امراض', 'سرطان',  ' السكري ', 'مرضي السكر', ' علاج', 'مريض', ' مرضي ', 'صيدل', 'فيروس', 'جراحه', 'الرعايه الصحيه', 'التامين الصحي', 'وباء', 'الكلي', 'القلب', 'الضغط', 'السمنه', 'التغذيه', 'الانسولين', 'مناعه', 'المناعه', 'عدوي', 'اعراض', 'الانفلونزا', 'نزلات البرد', 'الصداع', 'الاسنان', 'المعده', 'الكبد', 'الرئه', 'العظام', 'المفاصل', 'فيتامين', 'الكوليسترول', 'الحمل ', 'الولاده', 'الدوره الشهريه', 'الجهاز الهضمي', 'الشيخوخه', 'متحور', 'كورونا', 'الرعايه الصحيه', 'هيئه الدواء', 'الصيادله', 'الصيدليات'];
const SPORTS = /\b(goalscorer|hat-?trick|tournament|championship|quarter-?finals?|semi-?finals?|grand prix|formula (1|one)|f1|rugby|basketball|volleyball|handball|athletics|marathon|olympic medals?|gold medal|stadium|premier league|la liga|serie a|bundesliga|ligue 1|champions league|world cup|afcon|sports?|football|soccer|league|striker|midfielder|goalkeeper|fifa|uefa|squad|fixture|cricket|tennis|nba|nfl|olympics?|al hilal|al nassr|al ittihad|al ahly|zamalek)\b/i;
const SPORTS_AR = ['المنتخب', 'منتخب', 'ملعب', 'الملعب', 'الدوري', 'الاولمبيه', 'اولمبياد', 'هدفين', 'رياضه', 'الرياضه', 'مباراه', 'المباراه', 'لاعب', 'اللاعب', 'لاعبي', 'المدرب', 'الزمالك', 'الاهلي', 'كاس العالم', 'كاس الامم', 'بطوله', 'الفيفا', 'كره القدم', 'كرة القدم', 'الكره', 'ركله جزاء', 'الدوري الممتاز'];
function isSports(t) { if (SPORTS.test(t)) return true; const n = ' ' + norm(t) + ' '; return SPORTS_AR.some(w => n.includes(' ' + w + ' ') || n.includes(' ال' + w + ' ')); }
const HEALTH_OTHER = ['健康', '医疗', '医院', '药品', '医药', '疫苗', '疾病', '癌症', 'स्वास्थ्य', 'दवा', 'अस्पताल', 'चिकित्सा', 'बीमारी', 'वैक्सीन'];
function isHealthText(t) {
  if (!t) return false;
  if (HEALTH_LATIN.test(t)) return true;
  const n = (' ' + norm(t) + ' ').replace(/ ?ال?صرف ال?صحي/g, ' ').replace(/محاصيل سكري\S*|ال?محاصيل ال?سكري\S*/g, ' ');
  return HEALTH_AR.some(w => n.includes(w)) || HEALTH_OTHER.some(w => t.includes(w));
}
const HEALTH_PATH = /(^|[\/_.-])(health|healthcare|sante|salud|saude|gesundheit|salute|medical|medicine|wellness|pharma|sehha|seha|sahha|tibb|health-news|health-and-wellness|lifestyle\/health)([\/_.-]|$)/i;
const HEALTH_NAV = ['health', 'الصحه', 'صحه', 'صحتك', 'صحه وطب', 'طب وصحه', 'صحه وجمال', 'الصحه والجمال', 'health wellness', 'health and wellness', 'medicine', 'wellness', 'sante', 'salud', 'saude', 'gesundheit', 'salute', 'healthcare', 'pharma', '健康', 'स्वास्थ्य'];

// an article counts as health when its own headline or section says so (and it is not sport);
// coming from a health section counts only when the article does not declare another section
const OTHER_LATIN = /\b(horoscope|zodiac|recipe|fashion|celebrity|election|stocks?|bourse|series|movie|film|concert|album|court|trial of|arrested|police)\b/i;
const OTHER_AR = ['برج ', 'الابراج', 'توقعات برج', 'طريقه عمل', 'وصفه', 'فستان', 'البورصه', 'الانتخابات', 'مسلسل', 'فيلم', 'الفنان', 'الفنانه', 'حفل', 'الاغنيه', 'اغنيه', 'المتهمين', 'المتهم', 'قضيه', 'ضبط', 'النيابه', 'جنايات', 'الجمارك'];
function healthOf(title, section, url, via) {
  const t = String(title || ''), sec = String(section || '');
  let path = ''; try { path = decodeURIComponent(new URL(url).pathname); } catch {}
  if (isSports(t) || (sec && isSports(sec)) || /(^|\/)(sports?|riyada|riyadah|kora|football)(\/|$)/i.test(path)) return false;
  const nt = ' ' + norm(t) + ' ';
  if (OTHER_LATIN.test(t) || OTHER_AR.some(w => nt.includes(w))) return false;
  if (isHealthText(t)) return true;
  if (sec && (isHealthText(sec) || HEALTH_NAV.includes(norm(sec)))) return true;
  if (HEALTH_PATH.test(path)) return true;
  return false;   // a health headline, health section label or health URL is required
}

/* ---------------- topics: Health · Medical · Pharma · Investment in pharma manufacturing · Sports ---------------- */
const TOPIC_KEYS = ['health', 'medical', 'pharma', 'invest', 'sports'];
const LX = {
  pharma: /\b(pharma|pharmaceuticals?|drugs?|drugmakers?|medicines?|medications?|pharmacy|pharmacies|pharmacists?|biosimilars?|generics?|vaccines?|vaccination|fda|ema|drug approval|prescriptions?|antibiotics?|insulin|biotech|biopharma|api|active pharmaceutical|médicaments?|pharmaceutique|medicamentos?|farmac[eé]utic[ao]s?|farmaci|arzneimittel|impfstoff)\b/i,
  medical: /\b(hospitals?|doctors?|physicians?|surgery|surgeons?|surgical|clinical|clinics?|patients?|treatments?|therapy|therapies|diagnosis|diagnostic|medical devices?|oncology|cardiology|icu|nurses?|nursing|transplant|hôpital|médecins?|chirurgie|hospital(es)?|médicos?|cirugía|krankenhaus|klinik|ärzte|arzt|ospedale|medico)\b/i,
  health: /\b(health|healthcare|public health|wellness|nutrition|diet|diseases?|virus|viral|outbreak|epidemic|pandemic|mental health|obesity|diabetes|cancer|flu|influenza|covid|who|ministry of health|health insurance|santé|salud|saúde|gesundheit|salute|sanità)\b/i,
  sports: SPORTS
};
const LX_AR = {
  pharma: ['دواء', 'الدواء', 'ادويه', 'الادويه', 'الدوائي', 'الدوائيه', 'صيدل', 'لقاح', 'لقاحات', 'هيئه الدواء', 'المستحضرات', 'مستحضر', 'مضاد حيوي', 'الانسولين', 'البدائل الحيويه', 'المثائل الحيويه'],
  medical: ['مستشفي', 'مستشفيات', 'طبيب', 'اطباء', 'الاطباء', 'جراحه', 'جراحيه', 'عمليه جراحيه', ' علاج', 'مريض', 'مرضي ', 'تشخيص', 'عياده', 'الاورام', 'القلب', 'التمريض', 'زراعه', 'الطوارئ', 'طبي', 'الطبيه'],
  health: [' صحه ', ' الصحه ', 'وزاره الصحه', 'وزير الصحه', 'صحي ', 'صحيه', 'التغذيه', ' مرض ', 'امراض', 'فيروس', 'وباء', ' السكري ', 'السمنه', 'التامين الصحي', 'الرعايه الصحيه', 'الصحه النفسيه', 'فيتامين', 'الانفلونزا', 'كورونا', 'متحور', 'مناعه', 'عدوي'],
  sports: SPORTS_AR
};
const INVEST_LATIN = /\b(manufactur\w*|factory|factories|plant|plants|facility|facilities|production line|production capacity|capacity|localis\w+|localiz\w+|investment|invests?|investing|expansion|greenfield|industrial zone|production)\b/i;
const INVEST_AR = ['مصنع', 'مصانع', 'تصنيع', 'انتاج', 'الانتاج', 'استثمار', 'استثمارات', 'الاستثماري', 'توطين', 'خط انتاج', 'خطوط انتاج', 'طاقه انتاجيه', 'توسعات', 'منطقه صناعيه', 'المنطقه الصناعيه', 'صناعه الدواء', 'الصناعات الدوائيه'];
function hitsTopic(k, text) {
  if (!text) return false;
  if (k === 'sports') return isSports(text);
  if (LX[k].test(text)) return true;
  const n = ' ' + norm(text) + ' ';
  return LX_AR[k].some(w => n.includes(w));
}
function investText(text) {
  if (!text) return false;
  const n = ' ' + norm(text) + ' ';
  const inv = INVEST_LATIN.test(text) || INVEST_AR.some(w => n.includes(w));
  const ph = hitsTopic('pharma', text) || /صناعه الدواء|الصناعات الدوائيه|الادويه/.test(n);
  return inv && ph;
}
// which of the five topics an article belongs to (from its own headline, declared section and URL)
function topicsOf(title, section, url, via) {
  const t = String(title || ''), sec = String(section || '');
  let path = ''; try { path = decodeURIComponent(new URL(url).pathname); } catch {}
  const sportsPath = /(^|\/)(sports?|riyada|riyadah|kora|football|deportes|calcio|fussball|fu%C3%9Fball)(\/|$)/i.test(path);
  if (isSports(t) || (sec && isSports(sec)) || sportsPath) return ['sports'];
  const nt = ' ' + norm(t) + ' ';
  if (OTHER_LATIN.test(t) || OTHER_AR.some(w => nt.includes(w))) return [];
  const out = new Set();
  const both = t + ' ' + sec;
  if (investText(t)) { out.add('invest'); out.add('pharma'); }
  for (const k of ['pharma', 'medical', 'health']) if (hitsTopic(k, t)) out.add(k);
  if (!out.size && sec) for (const k of ['pharma', 'medical', 'health']) if (hitsTopic(k, sec) || (k === 'health' && HEALTH_NAV.includes(norm(sec)))) out.add(k);
  if (!out.size && HEALTH_PATH.test(path)) out.add(/pharma/i.test(path) ? 'pharma' : 'health');
  if (!out.size && isHealthText(t)) out.add('health');
  if (!out.size && via === 'sports') out.add('sports');   // from the site's own sports section
  return [...out];
}
const anyTopicText = t => TOPIC_KEYS.some(k => k === 'invest' ? investText(t) : hitsTopic(k, t)) || isHealthText(t);

/* ---------------- polite fetching ---------------- */
const hostQueue = new Map();
async function politeFetch(url, { accept = 'text/html,application/xhtml+xml', max = 3_000_000, redirect = 'follow' } = {}) {
  const host = hostOf(url);
  const prev = hostQueue.get(host) || Promise.resolve();
  let release; const mine = new Promise(r => (release = r));
  hostQueue.set(host, prev.then(() => mine));
  await prev;
  let released = false; const done = () => { if (!released) { released = true; setTimeout(release, HOST_GAP_MS); } };
  return withTimeout(politeFetchInner(url, { accept, max, redirect }, done), 25000, { ok: false, status: 0, error: 'timeout' }).finally(done);
}
async function politeFetchInner(url, { accept, max, redirect }, done) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(url, { redirect, signal: ac.signal, headers: { 'User-Agent': UA, 'Accept': accept, 'Accept-Language': 'en,ar;q=0.9,fr;q=0.7,*;q=0.5' } });
    if (redirect === 'manual') return { ok: false, status: r.status, location: r.headers.get('location') || '' };
    if (!r.ok) return { ok: false, status: r.status, url: r.url };
    const ct = r.headers.get('content-type') || '';
    if (!/html|xml|rss|atom|text\/plain/i.test(ct)) return { ok: false, status: 415, url: r.url };
    const reader = r.body.getReader(); const chunks = []; let size = 0;
    while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; chunks.push(value); if (size > max) { try { await reader.cancel(); } catch {} break; } }
    return { ok: true, status: r.status, url: r.url, body: Buffer.concat(chunks).toString('utf8') };
  } catch (e) { return { ok: false, status: 0, error: e.name }; }
  finally { clearTimeout(t); try { ac.abort(); } catch {} done(); }
}

/* ---------------- robots.txt ---------------- */
const robotsCache = new Map();
async function robotsFor(origin) {
  if (robotsCache.has(origin)) return robotsCache.get(origin);
  const res = { rules: [], sitemaps: [] };
  const r = await politeFetch(origin + '/robots.txt', { accept: 'text/plain,*/*', max: 500_000 });
  if (r.ok) {
    let applies = false, inGroupHeader = false;
    for (const raw of r.body.split(/\r?\n/)) {
      const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
      const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/); if (!m) continue;
      const k = m[1].toLowerCase(), v = m[2].trim();
      if (k === 'sitemap') { res.sitemaps.push(v); continue; }
      if (k === 'user-agent') { if (!inGroupHeader) applies = false; inGroupHeader = true; if (v === '*') applies = true; continue; }
      inGroupHeader = false;
      if (applies && (k === 'disallow' || k === 'allow') && v) {
        const rx = new RegExp('^' + v.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
        res.rules.push({ allow: k === 'allow', len: v.length, rx });
      }
    }
  }
  robotsCache.set(origin, res);
  return res;
}
async function allowed(url) {
  let u; try { u = new URL(url); } catch { return false; }
  const rb = await robotsFor(u.origin);
  const path = u.pathname + u.search;
  let best = null;
  for (const r of rb.rules) if (r.rx.test(path) && (!best || r.len > best.len || (r.len === best.len && r.allow))) best = r;
  return !best || best.allow;
}

/* ---------------- author extraction ---------------- */
const AGENCIES = ['reuters', 'afp', 'ap', 'associated press', 'bloomberg', 'xinhua', 'pti', 'ians', 'ani', 'tnn', 'uni', 'wam', 'spa', 'kuna', 'qna', 'bna', 'ona', 'mena', 'petra', 'sana', 'aps', 'efe', 'dpa', 'ansa', 'anadolu', 'aa', 'apa', 'bernama', 'kyodo', 'yonhap', 'cna', 'ips', 'irna', 'reuters health', 'healthday', 'medpage', 'pa media', 'press association', 'rtt news', 'business wire', 'pr newswire', 'globe newswire', 'zawya', 'ا ش ا', 'وكاله', 'وكالات', 'رويترز', 'فرانس برس', 'ا ف ب', 'د ب ا', 'شينخوا', 'الاناضول', 'واس', 'وام', 'كونا', 'قنا', 'بنا'];
const JUNK_WORDS = /\b(pfizer|novartis|sanofi|hoffmann-la roche|astrazeneca|gsk|glaxosmithkline|msd|abbvie|eli lilly|novo nordisk|johnson & johnson|boehringer ingelheim|amgen|gilead|biogen|moderna|viatris|hikma|julphar|spimaco|centreone|sponsored|advertorial|partner content|brand studio|plc|gmbh|llc|focus|euronews|undefined|null|unknown|redazione|redaktion|redaction|rédaction|redaccion|redacción|redacao|redação|zeitung|nachrichten|presse|agentur|quotidiano|giornale|gazzetta|periodico|periódico|diario|diário|equipe|équipe|view all|all articles|all posts|more articles|more from|read more|follow|articles|posts|staff|team|desk|editors?|editorial|admin|administrator|newsroom|bureau|services?|agency|agencies|online|digital|web|webdesk|correspondents?|reporters?|journalists?|columnists?|senior|chief|freelance|intern|contributors?|guest|sponsored|partner|content|studio|brand|marketing|press release|media|news|newsdesk|report|writer|anonymous|unknown|author|edited|compiled|updated|published|copyright|photo|photos|video|wire|feeds?|rss|syndicat\w*|tribune|times|daily|gazette|post|journal|magazine|herald|express|network|channel|tv|radio|online|portal|group|limited|ltd|inc|corp|foundation|ministry|government)\b/i;
const JUNK_AR = ['نيوز', 'تايمز', 'بوست', 'نت', 'الاخباريه', 'الاخباري', 'مقالات', 'الكاتب', 'الكتاب', 'جميع', 'عرض', 'المزيد', 'محرر', 'المحرر', 'التحرير', 'فريق', 'قسم', 'اخبار', 'الاخبار', 'بوابه', 'موقع', 'مصادر', 'خاص', 'متابعات', 'اداره', 'الاداره', 'وكاله', 'وكالات', 'صحيفه', 'جريده', 'مجله', 'قناه', 'شبكه', 'مكتب', 'مراسل', 'مراسلنا', 'مندوب', 'وحده', 'ديسك', 'اونلاين', 'الكتروني', 'رسمي', 'بيان', 'الوزاره', 'وزاره', 'هيئه', 'مستشفي'];
const PREFIX = /^(by|written by|reported by|story by|words by|text by|posted by|par|por|von|di|door|av|af|بواسطة|بواسطه|بقلم|كتب|كتبت|كتب ـ|كتبت ـ|اعداد|إعداد|تقرير|حوار|متابعة|ترجمة|تحرير|مراسل|from|with)\s*[:\-–—]?\s*/i;
function titleCase(s) { return s.replace(/\S+/g, w => w[0].toUpperCase() + w.slice(1).toLowerCase()); }

const PLACES = ['القاهره','الجيزه','الاسكندريه','الدقهليه','الشرقيه','القليوبيه','كفر الشيخ','الغربيه','المنوفيه','البحيره','الاسماعيليه','بورسعيد','بور سعيد','السويس','دمياط','الفيوم','بني سويف','المنيا','اسيوط','سوهاج','قنا','الاقصر','اسوان','البحر الاحمر','الوادي الجديد','مطروح','مرسي مطروح','شمال سيناء','جنوب سيناء','سيناء','العريش','طنطا','المنصوره','الزقازيق','بنها','شبين الكوم','دمنهور','دبي','ابوظبي','ابو ظبي','الشارقه','عجمان','الرياض','جده','الدمام','مكه','المدينه','الدوحه','الكويت','المنامه','مسقط','عمان','بيروت','دمشق','بغداد','الخرطوم','تونس','الجزائر','الرباط','طرابلس','غزه','القدس','رام الله','واشنطن','لندن','باريس','جنيف','نيويورك','cairo','giza','alexandria','dubai','abu dhabi','sharjah','riyadh','jeddah','doha','kuwait','manama','muscat','amman','beirut','london','washington','new york','geneva','paris'];
function stripPlace(p) {
  if (/[:：]/.test(p)) p = p.split(/[:：]/).pop().trim();
  let n = norm(p), changed = true;
  while (changed) {
    changed = false;
    for (const pl of PLACES) {
      if (n === pl) return '';
      if (n.startsWith(pl + ' ')) { const words = pl.split(' ').length; p = p.split(/\s+/).slice(words).join(' '); n = norm(p); changed = true; break; }
    }
  }
  return p;
}
const HONORIFIC = /^(dr|dr\.|prof|prof\.|professor|mr|mr\.|mrs|mrs\.|ms|ms\.|eng|eng\.|الدكتور|الدكتوره|الدكتورة|دكتور|دكتوره|دكتورة|الأستاذ|الاستاذ|الأستاذة|الاستاذة|أ\.|د\.|د|ا\.د|أ\.د|المهندس|م\.)\s+/i;
function cleanNames(raw, outlet) {
  const out = [];
  if (/https?:\/\/|www\./i.test(String(raw || ''))) return out;
  const variants = [outlet.name, ...(outlet.aliases || [])].map(norm).filter(Boolean);
  const pieces = String(raw || '').split(/\s*(?:,|،|;|\||\/|&|\+|\band\b|\bet\b|\by\b|\bund\b| و |\s-\s|\s–\s|\s—\s|\n)\s*/i);
  const outletN = norm(outlet.name || ''), hostLabel = (outlet.host || '').split('.')[0];
  for (let p of pieces) {
    p = decodeEntities(p).replace(PREFIX, '').replace(PREFIX, '').replace(/^[\s:\-–—.]+|[\s:\-–—.]+$/g, '').replace(/\s+/g, ' ').trim();
    p = p.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[«»"“”„]/g, ' ').replace(/^[\s\-\u2010-\u2015\u0640:.|]+|[\s\-\u2010-\u2015\u0640:.|]+$/g, '').replace(/\s+/g, ' ').trim();
    p = p.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/^(?:د|م|أ\.د|ا\.د|Dr|Prof)\.\s*/i, '');
    p = stripPlace(p.replace(HONORIFIC, '').replace(HONORIFIC, '').trim()); p = p.replace(HONORIFIC, '').trim();
    if (!p || /https?:|www\.|@|\d|[<>{}=_#]|[A-Za-z]\.[A-Za-z]{2,}/.test(p)) continue;
    const isCJK = /^[\u4e00-\u9fff]{2,4}$/.test(p.replace(/\s/g, ''));
    if ((!isCJK && p.length < 4) || p.length > 42) continue;
    const n = norm(p); if (!n) continue;
    const toks = n.split(' ');
    if (variants.some(v => v.length > 2 && (n === v || n.includes(v) || v.includes(n)))) continue;
    if (!isCJK && (toks.length < 2 || toks.length > 5)) continue;
    if (AGENCIES.includes(n) || toks.some(t => AGENCIES.includes(t) && t.length >= 3 && toks.length <= 2)) continue;
    if (JUNK_WORDS.test(p) || JUNK_AR.some(w => (' ' + n + ' ').includes(' ' + w + ' '))) continue;
    if (/نيوز|يورو|ار تي|سكاي|بي بي سي|سي ان ان/.test(n) || [' مصر ', ' السعوديه ', ' الامارات ', ' الكويت ', ' قطر ', ' البحرين ', ' عمان '].some(w => (' ' + n + ' ').includes(w))) continue;
    if (outletN && (n === outletN || n.includes(outletN) || outletN.includes(n))) continue;
    if (hostLabel && hostLabel.length > 3 && n.replace(/\s/g, '').includes(hostLabel)) continue;
    if (toks.every(t => t.length <= 1)) continue;
    if (/^[A-Z\s.'-]+$/.test(p) && /[A-Z]{3}/.test(p)) p = titleCase(p);
    if (/^[a-z\s.'-]+$/.test(p)) p = titleCase(p);
    if (!out.some(x => norm(x) === n)) out.push(p);
  }
  return out.slice(0, 4);
}

function* walk(o) {
  if (!o || typeof o !== 'object') return;
  if (Array.isArray(o)) { for (const x of o) yield* walk(x); return; }
  yield o;
  for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement']) if (o[k]) yield* walk(o[k]);
}
const ARTICLE_TYPES = /^(newsarticle|article|reportagenewsarticle|analysisnewsarticle|opinionnewsarticle|backgroundnewsarticle|blogposting|scholarlyarticle|medicalscholarlyarticle|liveblogposting|webpage)$/i;

function extractArticle(html, url, outlet) {
  const res = { title: '', date: '', section: '', keywords: '', authors: [], authorUrl: '', isArticle: false };
  const metas = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = (tag.match(/\b(?:name|property|itemprop)\s*=\s*["']([^"']+)["']/i) || [])[1];
    const val = (tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i) || [])[1];
    if (key && val != null) { const k = key.toLowerCase(); (metas[k] = metas[k] || []).push(decodeEntities(val).trim()); }
  }
  // the outlet's own names (any script) so they are never mistaken for a person
  const aliases = new Set(outlet.aliases || []);
  for (const k of ['og:site_name', 'application-name', 'apple-mobile-web-app-title', 'twitter:site', 'publisher']) for (const v of metas[k] || []) if (v && !/^https?:/.test(v)) aliases.add(v.replace(/^@/, ''));
  const tt = stripTags((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  const tparts = tt.split(/\s[|\-–—]\s/); if (tparts.length > 1) aliases.add(tparts[tparts.length - 1]);
  const ldPublishers = [];
  const O2 = { ...outlet, aliases: [...aliases] };
  const authorCands = []; let authorUrl = ''; const ldAuthorMeta = [];
  const good = () => authorCands.flatMap(a => cleanNames(a, { ...O2, aliases: [...O2.aliases, ...ldPublishers] })).length > 0;
  // 1) JSON-LD
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data = JSON.parse(m[1].replace(/[\u0000-\u001f]+/g, ' ')); } catch { continue; }
    for (const node of walk(data)) {
      const types = [].concat(node['@type'] || []).map(String);
      if (types.some(t => /^(website|organization|newsmediaorganization)$/i.test(t)) && node.name) ldPublishers.push(String(node.name));
      if (node.publisher && node.publisher.name) ldPublishers.push(String(node.publisher.name));
      if (!types.some(t => ARTICLE_TYPES.test(t))) continue;
      if (types.some(t => /article|posting/i.test(t))) res.isArticle = true;
      res.title = res.title || stripTags(toStr(node.headline || node.name));
      res.date = res.date || toStr(node.datePublished || node.dateCreated);
      res.section = res.section || toStr([].concat(node.articleSection || []));
      res.keywords = res.keywords || toStr([].concat(node.keywords || []));
      for (const a of [].concat(node.author || [], node.creator || [])) {
        if (!a) continue;
        if (typeof a === 'string') authorCands.push(a);
        else if (typeof a === 'object' && !/organization/i.test([].concat(a['@type'] || []).join(','))) {
          if (a.name) authorCands.push(toStr(a.name));
          ldAuthorMeta.push({ name: toStr(a.name), email: toStr(a.email).replace(/^mailto:/i, ''), sameAs: [].concat(a.sameAs || [], a.url || []).map(toStr).filter(u => /^https?:/.test(u)) });
          const au = a.url || a['@id'] || (Array.isArray(a.sameAs) ? '' : '');
          if (!authorUrl && typeof au === 'string' && /^https?:/.test(au) && sameSite(au, outlet.host)) authorUrl = au;
        }
      }
    }
  }
  // 2) meta tags
  if (!good()) {
    for (const k of ['author', 'article:author', 'dc.creator', 'dcterms.creator', 'parsely-author', 'sailthru.author', 'byl', 'cxenseparse:author', 'article:author_name', 'og:article:author']) {
      for (const v of metas[k] || []) {
        if (/^https?:/.test(v)) { if (!authorUrl && sameSite(v, outlet.host)) authorUrl = v; continue; }
        authorCands.push(v);
      }
    }
  }
  // 3) rel=author / itemprop=author
  if (!good()) {
    for (const m of html.matchAll(/<a\b[^>]*\brel\s*=\s*["'][^"']*\bauthor\b[^"']*["'][^>]*>([\s\S]{1,200}?)<\/a>/gi)) {
      authorCands.push(stripTags(m[1]));
      const href = (m[0].match(/href\s*=\s*["']([^"']+)["']/i) || [])[1];
      if (href && !authorUrl) { const a = absUrl(href, url); if (sameSite(a, outlet.host)) authorUrl = a; }
    }
    for (const m of html.matchAll(/itemprop\s*=\s*["']author["'][\s\S]{0,400}?itemprop\s*=\s*["']name["'][^>]*?(?:content\s*=\s*["']([^"']+)["'][^>]*>|>([^<]{2,80})<)/gi)) authorCands.push(m[1] || m[2] || '');
  }
  // 3b) author block linking to the writer's page: <div class="author"><a href="/writer/123" title="Name">Name</a>
  if (!good()) {
    const AUTH_HREF = /\/(?:writer|writers|author|authors|journalist|journalists|profile|columnist|columnists|reporter|reporters|kuttab|katib|staff)\/[^"'#?]+/i;
    for (const blk of html.matchAll(/class\s*=\s*["'][^"']*\b(?:authors?|byline|writer|writers|article-writer|news-writer)\b[^"']*["'][^>]*>([\s\S]{0,700}?)<\/(?:div|span|p|section|ul)>/gi)) {
      for (const a of blk[1].matchAll(/<a\b([^>]*)>([\s\S]{0,300}?)<\/a>/gi)) {
        const href = (a[1].match(/href\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
        if (!AUTH_HREF.test(href)) continue;
        const ttl = (a[1].match(/title\s*=\s*["']([^"']+)["']/i) || [])[1];
        authorCands.push(decodeEntities(ttl || stripTags(a[2])));
        const abs = absUrl(href, url); if (!authorUrl && sameSite(abs, outlet.host)) authorUrl = abs;
      }
      if (good()) break;
    }
  }
  // 4) visible byline classes (last resort)
  if (!good()) {
    for (const m of html.matchAll(/<(?:span|div|p|a|address)\b[^>]*class\s*=\s*["'][^"']*\b(?:byline__name|author-name|author__name|authorName|article-author|writer-name|byline-name|c-byline__author|story-byline|news-author)\b[^"']*["'][^>]*>([\s\S]{1,240}?)<\/(?:span|div|p|a|address)>/gi)) authorCands.push(stripTags(m[1]));
  }
  // 5) byline printed as plain text just under the headline
  if (!good()) {
    const i = html.search(/<h1[\s>]/i);
    const zone = (i >= 0 ? html.slice(i, i + 9000) : html.slice(0, 12000)).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>|<\/(p|div|span|li|h\d|time|a)>/gi, '\n').replace(/<[^>]+>/g, ' ');
    const text = decodeEntities(zone).replace(/[ \t]+/g, ' ');
    const pats = [
      /(?:^|\n)\s*(?:[Bb]y|[Ww]ritten [Bb]y|[Rr]eported [Bb]y|[Ww]ords [Bb]y|BY|[Pp]ar|[Pp]or|[Vv]on|[Dd]i|[Dd]oor)\s+([A-ZÀ-Ý][\p{L}'’.-]+(?:\s+(?:[A-ZÀ-Ý][\p{L}'’.-]+|de|da|del|van|von|al|el|bin|ibn)){1,4})\s*(?:\n|,|\||·|•|$)/u,
      /(?:^|\n)\s*(?:كتب|كتبت|بقلم|كتب ـ|كتبت ـ|إعداد|اعداد|تقرير|متابعة)\s*[:：\-–ـ]?\s*([\u0600-\u06FF]+(?:\s+[\u0600-\u06FF]+){1,3})\s*(?:\n|،|\||·|•|$)/u
    ];
    for (const rx of pats) { const m = text.match(rx); if (m) { authorCands.push(m[1]); if (good()) break; } }
  }
  // author page link from visible markup if still unknown
  if (!authorUrl) {
    const m = html.match(/<a\b[^>]*href\s*=\s*["']([^"']*\/(?:author|authors|writer|writers|journalist|journalists|profile|columnist|kuttab|katib|reporter)s?\/[^"'?#]+)["']/i);
    if (m) { const a = absUrl(m[1], url); if (sameSite(a, outlet.host)) authorUrl = a; }
  }
  res.title = res.title || (metas['og:title'] || [])[0] || stripTags((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  res.date = res.date || (metas['article:published_time'] || metas['og:published_time'] || metas['publishdate'] || metas['pubdate'] || [])[0] || '';
  res.section = res.section || (metas['article:section'] || [])[0] || '';
  res.keywords = res.keywords || [...(metas['news_keywords'] || []), ...(metas['keywords'] || []), ...(metas['article:tag'] || [])].join(', ');
  if (!res.isArticle && ((metas['og:type'] || [])[0] || '').toLowerCase() === 'article') res.isArticle = true;
  const O3 = { ...O2, aliases: [...O2.aliases, ...ldPublishers] };
  res.authors = [...new Set(authorCands.flatMap(a => cleanNames(a, O3)))].slice(0, 4);
  res.siteAliases = O3.aliases;
  res.emails = emailsWithContext(html).slice(0, 30);
  // the author's own links and handle, as the article declares them (only when there is one author)
  res.social = {};
  if (res.authors.length === 1) {
    const meta = ldAuthorMeta.find(m => m.name && norm(cleanNames(m.name, O3)[0] || '') === norm(res.authors[0])) || (ldAuthorMeta.length === 1 ? ldAuthorMeta[0] : null);
    const links = meta ? meta.sameAs : [];
    const site = ((metas['twitter:site'] || [])[0] || '').replace(/^@/, '').toLowerCase();
    const cr = ((metas['twitter:creator'] || [])[0] || '').trim().replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, '').replace(/^@/, '');
    if (/^[A-Za-z0-9_]{2,15}$/.test(cr) && cr.toLowerCase() !== site) res.social.x = '@' + cr;
    for (const u of links) {
      const xm = u.match(/^https?:\/\/(www\.)?(x|twitter)\.com\/([A-Za-z0-9_]{2,15})\/?$/i); if (xm && !res.social.x && xm[3].toLowerCase() !== site) res.social.x = '@' + xm[3];
      if (/linkedin\.com\/in\//i.test(u)) res.social.linkedin = res.social.linkedin || u;
      if (/facebook\.com\/(?!sharer|share|dialog)[^/?#]+/i.test(u) && !sameSite(u, outlet.host)) res.social.facebook = res.social.facebook || u;
      if (/instagram\.com\/[A-Za-z0-9_.]+/i.test(u)) res.social.instagram = res.social.instagram || u;
      if (!/(x|twitter|linkedin|facebook|instagram|youtube|tiktok|threads|wikipedia)\.com|wikipedia\.org/i.test(u) && !sameSite(u, outlet.host)) res.social.website = res.social.website || u;
    }
    if (meta && /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(meta.email)) res.social.email = meta.email.toLowerCase();
  }
  res.authorUrl = authorUrl;
  return res;
}

/* ---------------- candidate discovery ---------------- */
const NOT_ARTICLE = /\/(tag|tags|topic|topics|category|categories|section|sections|author|authors|writer|writers|page|search|video|videos|gallery|galleries|photo|photos|live|login|register|subscribe|subscription|about|contact|privacy|terms|newsletter|podcast|podcasts|events?|jobs|careers|advertise|rss|feed|amp\/?$)(\/|$)|\.(jpe?g|png|gif|webp|svg|pdf|mp4|mp3|zip|xml|css|js)(\?|$)|^mailto:|^javascript:|#/i;
function looksLikeArticle(u, host) {
  if (!sameSite(u, host)) return false;
  let p; try { p = decodeURIComponent(new URL(u).pathname); } catch { return false; }
  if (p.length < 12 || NOT_ARTICLE.test(p)) return false;
  const segs = p.split('/').filter(Boolean); if (!segs.length) return false;
  const last = segs[segs.length - 1];
  return /\d{4,}/.test(p) || (last.match(/-/g) || []).length >= 3 || last.length >= 40 || /\.html?$/.test(last) && last.length > 15;
}
function linksIn(html, base) {
  const out = [];
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,300}?)<\/a>/gi)) out.push({ url: absUrl(m[1], base), text: stripTags(m[2]) });
  return out.filter(l => l.url);
}
const SPORTS_NAV = ['sport', 'sports', 'رياضه', 'الرياضه', 'كره القدم', 'كره', 'deportes', 'sports news', 'calcio', 'fussball', 'football', 'soccer'];
const SPORTS_PATH = /(^|[\/_.-])(sport|sports|riyada|riyadah|kora|football|deportes|calcio|fussball)([\/_.-]|$)/i;
const BIZ_NAV = ['business', 'economy', 'اقتصاد', 'الاقتصاد', 'اقتصاد وبورصه', 'بنوك واستثمار', 'استثمار', 'صناعه', 'economie', 'économie', 'economia', 'economía', 'wirtschaft', 'industry', 'companies', 'markets'];
const BIZ_PATH = /(^|[\/_.-])(business|economy|economie|economia|wirtschaft|eqtisad|iqtisad|industry|companies|investment)([\/_.-]|$)/i;
function findSections(html, base, host, NAV, PATH, n) {
  const scored = [];
  for (const l of linksIn(html, base)) {
    if (!sameSite(l.url, host)) continue;
    let path = ''; try { path = decodeURIComponent(new URL(l.url).pathname); } catch { continue; }
    if (path.split('/').filter(Boolean).length > 3) continue;
    const t = norm(l.text); let sc = 0;
    if (NAV.includes(t)) sc += 3;
    if (PATH.test(path)) sc += 2;
    if (sc) scored.push({ url: l.url, s: sc });
  }
  const seen = new Set();
  return scored.filter(x => x.s >= 2).sort((a, b) => b.s - a.s).filter(x => !seen.has(x.url) && seen.add(x.url)).slice(0, n).map(x => x.url);
}
function findHealthSections(html, base, host) {
  const scored = [];
  for (const l of linksIn(html, base)) {
    if (!sameSite(l.url, host)) continue;
    let path = ''; try { path = decodeURIComponent(new URL(l.url).pathname); } catch { continue; }
    if (path.split('/').filter(Boolean).length > 3) continue;
    const t = norm(l.text);
    let s = 0;
    if (HEALTH_NAV.includes(t)) s += 3; else if (t && t.split(' ').length <= 4 && isHealthText(l.text)) s += 1;
    if (HEALTH_PATH.test(path) || HEALTH_PATH.test(path.toLowerCase())) s += 2;
    if (s) scored.push({ url: l.url, s });
  }
  const seen = new Set();
  return scored.filter(x => x.s >= 2).sort((a, b) => b.s - a.s).filter(x => !seen.has(x.url) && seen.add(x.url)).slice(0, 2).map(x => x.url);
}
async function sitemapHealth(origin, host, sitemaps) {
  const out = [];
  let list = sitemaps.filter(s => /news/i.test(s)).slice(0, 2);
  if (!list.length) list = sitemaps.slice(0, 1);
  for (let sm of list) {
    if (!(await allowed(sm))) continue;
    let r = await politeFetch(sm, { accept: 'application/xml,text/xml,*/*', max: 2_500_000 });
    if (!r.ok) continue;
    if (/<sitemapindex/i.test(r.body)) {
      const kids = [...r.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(m => decodeEntities(m[1]));
      const newsKids = kids.filter(k => /news/i.test(k));
      const pick = newsKids.length ? newsKids.slice(0, 1) : [...new Set([kids[0], kids[kids.length - 1]].filter(Boolean))];
      let body = '';
      for (const k of pick) { if (!(await allowed(k))) continue; const rr = await politeFetch(k, { accept: 'application/xml,text/xml,*/*', max: 2_500_000 }); if (rr.ok) body += rr.body; }
      if (!body) continue;
      r = { ok: true, body };
    }
    for (const m of r.body.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
      const loc = decodeEntities((m[1].match(/<loc>\s*([^<\s]+)\s*<\/loc>/i) || [])[1] || '');
      if (!loc || !sameSite(loc, host)) continue;
      const title = stripTags((m[1].match(/<news:title>([\s\S]*?)<\/news:title>/i) || [])[1] || '').replace(/^<!\[CDATA\[|\]\]>$/g, '');
      const kw = stripTags((m[1].match(/<news:keywords>([\s\S]*?)<\/news:keywords>/i) || [])[1] || '');
      let path = ''; try { path = decodeURIComponent(new URL(loc).pathname); } catch {}
      if (anyTopicText(title + ' ' + kw) || HEALTH_PATH.test(path) || SPORTS_PATH.test(path)) out.push({ url: loc, title, health: true, via: 'sitemap' });
      if (out.length >= 80) break;
    }
    if (out.length) break;
  }
  return out;
}
const rss = new Parser({ timeout: 15000, headers: { 'User-Agent': UA }, customFields: { item: [['dc:creator', 'dcCreator']] } });
async function feedHealth(feedUrls, host, outlet) {
  const out = [];
  for (const f of feedUrls.slice(0, 3)) {
    if (!(await allowed(f))) continue;
    const r = await politeFetch(f, { accept: 'application/rss+xml,application/xml,text/xml,*/*', max: 2_000_000 });
    if (!r.ok) continue;
    const feed = await withTimeout(rss.parseString(r.body), 20000, null); if (!feed) continue;
    const feedIsHealth = isHealthText(f) || HEALTH_PATH.test(f) || isHealthText(toStr(feed.title));
    for (const it of feed.items || []) {
      const link = toStr(it.link); if (!link || !sameSite(link, host)) continue;
      const title = stripTags(toStr(it.title));
      const text = [title, toStr(it.categories), toStr(it.contentSnippet).slice(0, 200)].join(' ');
      if (!(feedIsHealth || anyTopicText(text) || SPORTS_PATH.test(f))) continue;
      const rawAuthor = toStr(it.dcCreator || it.creator || it.author);
      const fm = rawAuthor.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
      const feedAuthors = cleanNames(rawAuthor.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig, ' '), outlet);
      out.push({ url: link, title, date: toStr(it.isoDate || it.pubDate), health: true, via: 'rss', feedAuthors, feedEmail: fm && feedAuthors.length === 1 ? fm[0].toLowerCase() : '' });
    }
  }
  return out;
}

/* ---------------- email discovery (only addresses published on the outlet's own pages) ---------------- */
const MAIL_RX = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
const NEWSROOM_PREF = ['newsroom', 'news', 'editor', 'editors', 'editorial', 'desk', 'tips', 'health', 'redaction', 'redaccion', 'redazione', 'redaktion', 'redacao', 'contact', 'info'];
function emailsWithContext(html) {
  const out = new Map();
  const clean = String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  for (const m of clean.matchAll(MAIL_RX)) {
    const e = m[0].toLowerCase().replace(/^mailto:/, '');
    if (/\.(png|jpe?g|gif|webp|svg|css|js)$/.test(e) || /example\.|sentry|wixpress|@2x|domain\.com|email\.com|yourname|u00/.test(e)) continue;
    const ctx = norm(stripTags(clean.slice(Math.max(0, m.index - 600), m.index + 300)));
    if (!out.has(e)) out.set(e, ctx); else out.set(e, out.get(e) + ' ' + ctx);
  }
  return [...out].map(([email, ctx]) => ({ email, ctx }));
}
const local = e => e.split('@')[0].toLowerCase();
const isGeneric = e => new RegExp('^(' + NEWSROOM_PREF.join('|') + '|hello|support|press|admin|webmaster|ads|advert|advertising|marketing|sales|letters|feedback|noreply|no-reply|subscriptions?|office|media|pr|team|mail|web|online|digital|social)\\d*@', 'i').test(e);
function latSkel(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '')
    .replace(/kh/g, 'k').replace(/gh/g, 'g').replace(/sh/g, 's').replace(/ch/g, 's').replace(/th/g, 't').replace(/dh/g, 'd').replace(/ph/g, 'f')
    .replace(/j/g, 'g').replace(/q/g, 'k').replace(/c/g, 'k').replace(/x/g, 'ks').replace(/v/g, 'f').replace(/[aeiouyw]/g, '').replace(/(.)\1+/g, '$1');
}
const AR2L = { 'ب': 'b', 'ت': 't', 'ث': 't', 'ج': 'g', 'ح': 'h', 'خ': 'k', 'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 's', 'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'غ': 'g', 'ف': 'f', 'ق': 'k', 'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h', 'ة': '' };
const arLight = s => String(s || '').replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[إأآٱ]/g, 'ا').replace(/ى/g, 'ي');
function arSkel(word) {
  let w = arLight(word).replace(/\s/g, ''); if (w.startsWith('ال') && w.length > 4) w = w.slice(2);
  return [...w].map(ch => AR2L[ch] ?? '').join('').replace(/(.)\1+/g, '$1');
}
function nameSkels(name) {
  const toks = norm(name).split(' ').filter(t => t.length > 1);
  return toks.map(t => /[\u0600-\u06ff]/.test(t) ? arSkel(t) : latSkel(t.replace(/^(el|al)(?=[a-z]{4,})/, ''))).filter(k => k.length >= 2);
}
// how strongly an email's local part belongs to a person: 2 = first+last (or initial+last), 1 = one name, 0 = none
function localScore(name, email) {
  const loc = local(email);
  const segs = loc.split(/[._\-+0-9]+/).filter(Boolean);
  if (!segs.length) return 0;
  const single = segs.length === 1;
  const segSk = segs.map(sg => latSkel(sg.replace(/^(el|al)(?=[a-z]{3,})/, '')));
  const toks = arLight(name).toLowerCase().split(/\s+/).map(t => t.replace(/[^\p{L}]/gu, '')).filter(t => t.length > 1 && !/^(al|el|bin|ibn|de|da|di|van|von|le|la)$/.test(t));
  if (!toks.length) return 0;
  const isAr = t => /[\u0600-\u06ff]/.test(t);
  // where (which segment / position) a name part appears; -1 = not found
  const pos = t => {
    let k, rawT = '';
    if (isAr(t)) k = arSkel(t);
    else { rawT = t.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/^(el|al)(?=[a-z]{4,})/, ''); k = latSkel(rawT); }
    if (rawT && rawT.length >= 3) {
      for (let i = 0; i < segs.length; i++) {
        const sg = segs[i].replace(/^(el|al)(?=[a-z]{3,})/, '');
        if (sg === rawT) return i * 100;
        if (rawT.length >= 4) { const at = segs[i].indexOf(rawT); if (at >= 0 && (single || segs[i].length - rawT.length <= 2)) return i * 100 + at; }
      }
    }
    if (!k || k.length < 2) return -1;
    for (let i = 0; i < segs.length; i++) {
      if (rawT && rawT.length >= 3 && segs[i].replace(/^(el|al)(?=[a-z]{3,})/, '') === rawT) return i * 100;
      if (segSk[i] === k) return i * 100;
      if (single && k.length >= 3) { const at = segSk[i].indexOf(k); if (at >= 0) return at; }
    }
    return -1;
  };
  const first = toks[0], last = toks[toks.length - 1];
  const pf = pos(first), pl = pos(last);
  const initialOk = () => {
    if (single) return false;
    if (segs[0].length !== 1) return false;
    if (isAr(first)) { const k = arSkel(first); return !k || /^[اعأإآ]/.test(arLight(first)) || k[0] === latSkel(segs[0] + 'x')[0]; }
    return segs[0] === first[0];
  };
  if (toks.length > 1 && pl >= 0 && ((pf >= 0 && pf < pl) || initialOk())) return 2;
  if (toks.length > 1 && pl >= 0 && !isAr(first)) {          // initial glued to the surname: nlacsina, jhilotin_fl, kalamir
    const seg = segs[Math.floor(pl / 100)], at = pl % 100;
    if (at > 0 && seg.startsWith(first[0]) && (at <= 2 || /^.(al|el)$/.test(seg.slice(0, at)))) return 2;
  }
  if (single && toks.length > 1 && !toks.some(isAr)) {          // annalee, hassanali
    const plain = toks.map(t => t.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''));
    if (segs[0] === plain.join('') || segs[0] === [...plain].reverse().join('')) return 2;
  }
  return (pl >= 0 || pf >= 0) ? 1 : 0;
}
function ctxHasName(name, ctx) { const n = norm(name); if (!n || !ctx) return false; if (ctx.includes(n)) return true; const t = n.split(' ').filter(x => x.length > 1); return t.length >= 2 && ctx.includes(t[0]) && ctx.includes(t[t.length - 1]); }
// choose this person's email from a page; ownPage = the page is theirs (verified author page)
function pickEmail(name, found, ownPage) {
  const personal = found.filter(f => !isGeneric(f.email));
  const scored = personal.map(f => ({ ...f, s: localScore(name, f.email) + (ctxHasName(name, f.ctx) ? 2 : 0) }));
  const need = ownPage ? 1 : 3;
  for (const f of scored) if (localScore(name, f.email) < 1) f.s = Math.min(f.s, ownPage ? 0 : 2);   // the address itself must carry the person's name          // on shared pages (staff lists, articles) need name next to the address AND a matching address, or a very strong address match
  const best = scored.filter(f => f.s >= need).sort((a, b) => b.s - a.s);
  if (!best.length) return '';
  if (best.length > 1 && best[0].s === best[1].s) return '';   // ambiguous: never guess
  return best[0].email;
}
const NOT_EDITORIAL = /^(sales|marketing|ads?|advert\w*|subscri\w*|webmaster|jobs?|careers?|hr|recruit\w*|privacy|legal|billing|accounts?|finance|noreply|no-reply|donotreply|abuse|dpo|gdpr|cookies?|unsubscribe|partners?|sponsor\w*|commercial|business|ecommerce|shop|store|admin|root|postmaster|hostmaster|security|tech|it|dev|wordpress|wp)\d*$/i;
function newsroomOf(found, host) {
  const own = f => { const d = f.email.split('@')[1] || ''; return f.email.endsWith('@' + host) || d.endsWith('.' + host) || host.endsWith(d); };
  const label = host.split('.')[0];
  const rank = f => { const l = local(f.email).replace(/\d+$/, ''); const i = NEWSROOM_PREF.indexOf(l); if (i >= 0) return i; if (l === label || /news|edit|desk|tahrir|akhbar|redac|redaz|readers?|letters|feedback|hello|office|mail|contact|info/.test(l)) return 50; return 99; };
  const cand = found.filter(f => own(f) && !NOT_EDITORIAL.test(local(f.email)) && rank(f) < 99);
  cand.sort((a, b) => rank(a) - rank(b));
  return cand.length ? cand[0].email : '';
}
// the outlet's published switchboard / WhatsApp number on its contact pages
function phonesIn(html) {
  const out = [];
  for (const m of String(html || '').matchAll(/href\s*=\s*["']tel:([+0-9 ()\-.]{7,24})["']/gi)) out.push(m[1].trim());
  for (const m of String(html || '').matchAll(/href\s*=\s*["']https?:\/\/(?:wa\.me|api\.whatsapp\.com\/send\?phone=)\/?(\d{8,15})/gi)) out.push('+' + m[1] + ' (WhatsApp)');
  if (!out.length) {
    const t = stripTags(String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' '));
    for (const m of t.matchAll(/(?:tel|phone|telephone|hotline|هاتف|تليفون|تلفون|الهاتف|رقم الهاتف|للاتصال|الخط الساخن)\s*[:：\-]?\s*(\+?[0-9][0-9 ()\-]{6,20}[0-9])/gi)) out.push(m[1].trim());
  }
  return [...new Set(out)].filter(p => p.replace(/\D/g, '').length >= 7);
}
const CONTACT_TEXT = /(our writers|our journalists|authors|writers|columnists|contributors|meet the team|الكتاب|كتاب الموقع|الكتّاب|فريق الموقع|contact|about|our team|team|staff|editorial|masthead|who we are|our people|newsroom|impressum|redaction|rédaction|redacción|redação|redaktion|chi siamo|contatti|من نحن|اتصل بنا|اتصل|هيئة التحرير|أسرة التحرير|اسرة التحرير|فريق التحرير|فريق العمل|الهيئة التحريرية|للتواصل)/i;
const CONTACT_HREF = /\/(authors|writers|columnists|contributors|journalists|reporters|kuttab|our-people|people|meet-the-team|the-team|staff-directory|contact|contact-us|contactus|about|about-us|aboutus|team|our-team|staff|editorial|editorial-team|masthead|who-we-are|newsroom|impressum|redaction|redaccion|redazione|redaktion|chi-siamo|contatti)(\/|\.|$|\?)/i;
async function outletMailbox(st, homeHtml, base, host) {
  if (st.mail && st.mail.v === 2 && st.mail.checked && Date.now() - Date.parse(st.mail.checked) < 30 * 864e5) return st.mail;
  const pages = []; const seenU = new Set();
  for (const l of linksIn(homeHtml || '', base)) {
    if (!sameSite(l.url, host) || seenU.has(l.url)) continue;
    let path = ''; try { path = decodeURIComponent(new URL(l.url).pathname); } catch { continue; }
    if (CONTACT_HREF.test(path) || (l.text.length < 40 && CONTACT_TEXT.test(l.text))) { seenU.add(l.url); pages.push(l.url); }
    if (pages.length >= 6) break;
  }
  let found = emailsWithContext(homeHtml || ''); let phones = [];
  for (const u of pages) { if (!(await allowed(u))) continue; const r = await politeFetch(u); if (r.ok) { found = found.concat(emailsWithContext(r.body)); if (/contact|اتصل|تواصل|about|من نحن|impressum|contatti|kontakt/i.test(u + ' ' + r.body.slice(0, 3000))) phones = phones.concat(phonesIn(r.body)); } }
  if (!phones.length) phones = phonesIn((homeHtml || '').slice(-60000));   // site footer
  const merged = new Map(); for (const f of found) merged.set(f.email, (merged.get(f.email) || '') + ' ' + f.ctx);
  const list = [...merged].map(([email, ctx]) => ({ email, ctx: ctx.slice(0, 2500) }));
  const okPhones = phones.map(p => normPhone(p, canonCountry(st.country))).filter(Boolean);
  st.mail = { v: 2, checked: new Date().toISOString(), pages: pages.length, newsroom: newsroomOf(list, host), phone: okPhones[0] || '', people: list.filter(f => !isGeneric(f.email)).slice(0, 120) };
  return st.mail;
}
function applyMailbox(host, mb) {
  for (const j of Object.values(state.journalists)) {
    if (j.host !== host) continue;
    if (mb.newsroom) j.newsroom = mb.newsroom;
    if (mb.phone) { const ph = normPhone(mb.phone, canonCountry(j.country)); if (ph) j.outletPhone = ph; }
    if (!j.email && mb.people.length) setEmail(j, pickEmail(j.name, mb.people, false), 'outlet staff page');
  }
}
function setEmail(j, email, source) { if (email && !j.email) { j.email = email; j.emailSource = source; } }

/* ---------------- author page enrichment ---------------- */
const GENERIC_MAIL = /^(info|news|newsroom|editor|editors|editorial|contact|hello|support|press|admin|webmaster|ads|advert|advertising|marketing|sales|letters|feedback|desk|noreply|no-reply|subscriptions?|tips|office|media|pr)@/i;
async function enrichAuthor(j) {
  if (!j.authorUrl || !(await allowed(j.authorUrl))) return;
  const r = await politeFetch(j.authorUrl);
  j.authorPageChecked = new Date().toISOString();
  if (!r.ok) return;
  const text = norm(stripTags(r.body));
  const toks = norm(j.name).split(' ').filter(t => t.length > 1);
  if (!(toks.length && toks.every(t => text.includes(t)))) return;   // page must actually be theirs
  const latin = norm(j.name).split(' ').filter(t => /^[a-z]{3,}$/.test(t));
  setEmail(j, pickEmail(j.name, emailsWithContext(r.body), true), 'author page');
  const socials = [...r.body.matchAll(/href\s*=\s*["'](https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{2,15}))["'\/?]/gi)]
    .map(m => ({ url: m[1], handle: m[2] })).filter(s => latin.some(t => s.handle.toLowerCase().includes(t.slice(0, 4))) || localScore(j.name, s.handle + '@x') >= 2);
  if (socials.length) j.x = '@' + socials[0].handle;
  const li = (r.body.match(/href\s*=\s*["'](https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([A-Za-z0-9_-]{3,100}))["'\/?]/i) || []);
  if (li[1] && (latin.some(t => li[2].toLowerCase().includes(t.slice(0, 4))) || localScore(j.name, li[2].replace(/-/g, '.') + '@x') >= 2)) j.linkedin = li[1];
  const nameish = h => latin.some(t => h.toLowerCase().includes(t.slice(0, 4))) || localScore(j.name, h.replace(/[-_]/g, '.') + '@x') >= 1;
  if (!j.facebook) { const fb = [...r.body.matchAll(/href\s*=\s*["'](https?:\/\/(?:[a-z]+\.)?facebook\.com\/(?!sharer|share|dialog|plugins|tr\b)([A-Za-z0-9.\-]{3,80}))["'\/?]/gi)].find(m => nameish(m[2])); if (fb) j.facebook = fb[1]; }
  if (!j.instagram) { const ig = [...r.body.matchAll(/href\s*=\s*["'](https?:\/\/(?:www\.)?instagram\.com\/([A-Za-z0-9_.]{3,40}))["'\/?]/gi)].find(m => nameish(m[2])); if (ig) j.instagram = ig[1]; }
  // a work phone printed as a tel: link on their own author page
  if (!j.phone) {
    const body = r.body.replace(/<footer[\s\S]*?<\/footer>/gi, ' ');
    const tels = [...new Set([...body.matchAll(/href\s*=\s*["']tel:([+0-9 ()\-]{7,22})["']/gi)].filter(m => ctxHasName(j.name, norm(stripTags(body.slice(Math.max(0, m.index - 600), m.index + 300))))).map(m => normPhone(m[1], canonCountry(j.country))).filter(Boolean))];
    if (tels.length === 1) j.phone = tels[0];
  }
  // their own website, when the author page links to one, and an address published there
  if (!j.website) {
    const site = [...r.body.matchAll(/<a\b[^>]*href\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi)]
      .map(m => ({ u: m[1], t: stripTags(m[2]) }))
      .find(x => !sameSite(x.u, j.host) && !/(x|twitter|linkedin|facebook|instagram|youtube|tiktok|threads|whatsapp|telegram|google|apple|wikipedia|bit\.ly)\./i.test(x.u) && (/website|my site|portfolio|blog|موقعي|الموقع الشخصي/i.test(x.t) || nameish(hostOf(x.u).split('.')[0])));
    if (site) j.website = site.u;
  }
  if (j.website && !j.email && (await allowed(j.website))) {
    for (const u of [j.website, new URL('/contact', j.website).href]) {
      if (!(await allowed(u))) continue;
      const w = await politeFetch(u); if (!w.ok) continue;
      const e = pickEmail(j.name, emailsWithContext(w.body), true);
      if (e && localScore(j.name, e) >= 1) { setEmail(j, e, 'personal website'); break; }
    }
  }
}

/* ---------------- state ---------------- */
const STATE_VERSION = 5;
let state = readJSON(ST_FILE, null);
if (!state || state.version !== STATE_VERSION) { console.log('Starting a fresh journalist database (rules version ' + STATE_VERSION + ').'); state = { version: STATE_VERSION, outlets: {}, journalists: {}, titleIndex: {}, titleOrder: [], mentionDone: {} }; }
const MA = (state.journalists && Object.keys(state.journalists).length) ? readJSON(MA_FILE, { updatedAt: null, map: {} }) : { updatedAt: null, map: {} };
const jKey = (name, host) => norm(name) + '|' + host;

function record(name, outlet, art, opts = {}) {
  const k = jKey(name, outlet.host);
  const j = state.journalists[k] || (state.journalists[k] = {
    id: 'j_' + h8(k), name, outlet: outlet.name, host: outlet.host, country: outlet.country, region: outlet.region,
    authorUrl: '', email: '', x: '', linkedin: '', health: 0, total: 0, firstSeen: '', lastSeen: '', samples: [], seen: [], covers: {}
  });
  const ah = h8(art.url);
  if (opts.authorUrl && !j.authorUrl) j.authorUrl = opts.authorUrl;
  if (opts.entity) j.covers[opts.entity] = (j.covers[opts.entity] || 0) + (j.seen.includes(ah) ? 0 : 1);
  if (j.seen.includes(ah)) return j;
  j.seen.push(ah); if (j.seen.length > 150) j.seen = j.seen.slice(-150);
  j.total++; if (art.health) j.health++;
  j.topics = j.topics || {}; for (const t of art.topics || []) j.topics[t] = (j.topics[t] || 0) + 1;
  const d = art.date && !isNaN(Date.parse(art.date)) ? new Date(art.date).toISOString() : new Date().toISOString();
  if (!j.firstSeen || d < j.firstSeen) j.firstSeen = d;
  if (!j.lastSeen || d > j.lastSeen) j.lastSeen = d;
  if ((art.topics && art.topics.length) || opts.entity) {
    j.samples.unshift({ title: (art.title || '').slice(0, 200), url: art.url, date: d });
    j.samples = j.samples.sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 5);
  }
  return j;
}
function indexTitle(title, keys) {
  const t = norm(title); if (t.length < 25) return;
  const hk = h8(t);
  if (!state.titleIndex[hk]) { state.titleOrder.push(hk); }
  state.titleIndex[hk] = keys;
  if (state.titleOrder.length > 40000) { for (const old of state.titleOrder.splice(0, state.titleOrder.length - 40000)) delete state.titleIndex[old]; }
}

/* ---------------- per-outlet crawl ---------------- */
function feedsForHost(host) {
  const urls = [...FEEDS.map(f => f.url), ...((CFG.customFeeds || []).map(f => f.url))].filter(u => sameSite(u, host));
  return [...new Set(urls)];
}
async function crawlOutlet(site) {
  const host = hostOf(site.website); if (!host) return null;
  const outlet = { name: site.name, host, country: site.country, region: site.region };
  const st = state.outlets[host] || (state.outlets[host] = { name: site.name, country: site.country, region: site.region, seen: [], crawls: 0 });
  const log = { host, status: 'ok', sections: [], candidates: 0, read: 0, withAuthor: 0, people: 0 };
  try {
    const rb = await robotsFor(new URL(site.website).origin);
    if (!(await allowed(site.website))) { log.status = 'blocked by robots.txt'; return log; }
    const home = await politeFetch(site.website);
    let cands = [];
    if (home.ok) {
      const base = home.url || site.website;
      const secs = findHealthSections(home.body, base, host).concat(findSections(home.body, base, host, ['pharma', 'الدواء', 'ادويه', 'صيدله', 'طب', 'medicine', 'pharmaceuticals'], /(^|[\/_.-])(pharma|pharmaceuticals?|medicine|medical|dawaa|adwia)([\/_.-]|$)/i, 1));
      const spo = findSections(home.body, base, host, SPORTS_NAV, SPORTS_PATH, 1);
      const biz = findSections(home.body, base, host, BIZ_NAV, BIZ_PATH, 1);
      log.sections = [...secs, ...spo, ...biz];
      for (const [list, kind] of [[secs, 'health'], [spo, 'sports'], [biz, 'biz']]) for (const s of list) {
        if (!(await allowed(s))) continue;
        const r = await politeFetch(s); if (!r.ok) continue;
        for (const l of linksIn(r.body, r.url || s)) {
          if (!looksLikeArticle(l.url, host)) continue;
          if (kind === 'biz' && !investText(l.text)) continue;          // from business pages keep only pharma-manufacturing investment stories
          cands.push({ url: l.url, title: l.text, health: true, via: kind === 'health' ? 'section' : kind });
        }
      }
      // homepage headlines that are clearly health
      for (const l of linksIn(home.body, base)) if (looksLikeArticle(l.url, host) && l.text.length > 20 && anyTopicText(l.text)) cands.push({ url: l.url, title: l.text, health: true, via: 'home' });
    } else log.status = 'homepage ' + (home.status || home.error || 'failed');
    cands.push(...await sitemapHealth(new URL(site.website).origin, host, rb.sitemaps));
    cands.push(...await feedHealth(feedsForHost(host), host, outlet));
    // dedupe, skip already-read, newest-ish first
    const seen = new Set(st.seen); const uniq = []; const u2 = new Set();
    for (const c of cands) { const k = h8(c.url.replace(/[?#].*$/, '')); if (u2.has(k) || seen.has(k)) continue; u2.add(k); uniq.push({ ...c, key: k }); }
    log.candidates = uniq.length;
    if (!home.ok && !uniq.length) return log;
    const people = new Set();
    const pre = c => (c.via === 'sports' || isSports(c.title || '')) ? 'sports' : (c.via === 'biz' || investText(c.title || '')) ? 'invest' : 'health';
    const quota = { health: 28, invest: 10, sports: 12 }; const take = [];
    for (const c of uniq) { const k = pre(c); if (quota[k] > 0) { quota[k]--; take.push(c); } }
    for (const c of take) {
      if (outOfTime()) break;
      st.seen.push(c.key);
      let art = { url: c.url, title: c.title, date: c.date || '', health: c.health, authors: c.feedAuthors || [], authorUrl: '', social: c.feedEmail ? { email: c.feedEmail } : null };
      if (await allowed(c.url)) {
        const r = await politeFetch(c.url);
        if (r.ok) {
          log.read++;
          const x = extractArticle(r.body, r.url || c.url, outlet);
          art = { ...art, url: r.url || c.url, title: x.title || art.title, date: x.date || art.date, authors: x.authors.length ? x.authors : art.authors, authorUrl: x.authorUrl,
            topics: topicsOf(x.title || art.title, x.section, r.url || c.url, c.via), emails: x.emails, social: Object.assign({}, art.social || {}, x.social || {}) };
        }
      }
      if (!art.topics) art.topics = topicsOf(art.title, '', art.url, c.via);
      art.health = art.topics.some(t => t !== 'sports');
      if (!art.authors.length) continue;
      log.withAuthor++;
      const keys = art.authors.map(a => { const j = record(a, outlet, art, { authorUrl: art.authors.length === 1 ? art.authorUrl : '' }); people.add(j.id);
        if (art.emails && art.emails.length && !j.email) setEmail(j, pickEmail(a, art.emails, false), 'article byline');
        if (art.authors.length === 1 && art.social) {
          const so = art.social;
          if (so.email && !j.email && localScore(a, so.email) >= 1) setEmail(j, so.email, 'article data');
          for (const k of ['x', 'linkedin', 'facebook', 'instagram', 'website']) if (so[k] && !j[k]) j[k] = so[k];
        }
        return jKey(a, host); });
      indexTitle(art.title, keys);
    }
    if (st.seen.length > 600) st.seen = st.seen.slice(-600);
    log.people = people.size;
    // the outlet's contact / staff / masthead pages: personal addresses printed next to names, plus the newsroom address
    if (home.ok && !outOfTime()) {
      const mb = await withTimeout(outletMailbox(st, home.body, home.url || site.website, host), 90000, st.mail || null);
      if (mb) applyMailbox(host, mb);
    }
  } catch (e) { log.status = 'error ' + (e.message || e).toString().slice(0, 80); }
  finally {
    st.lastCrawled = new Date().toISOString(); st.crawls++; st.status = log.status; st.sections = log.sections;
    st.lastRead = log.read; st.lastWithAuthor = log.withAuthor;
  }
  return log;
}

/* ---------------- own coverage (option 2) ---------------- */
function bingTarget(link) {
  try { const u = new URL(link); if (!/bing\.com$/.test(u.hostname)) return ''; const t = u.searchParams.get('url'); return t && /^https?:/.test(t) ? t : ''; } catch { return ''; }
}
function prettyHost(h) { const b = h.replace(/\.(com|net|org|news|info|co|gov|edu)(\.[a-z]{2})?$|\.[a-z]{2}$/i, ''); return b.split('.').pop().replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()); }
function siteForHost(host) { return SITES.find(s => hostOf(s.website) === host); }
async function ownCoverage() {
  const items = (MENTIONS.items || []).slice().sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''));
  let fetched = 0, matched = 0;
  for (const m of items) {
    if (MA.map[m.id] || state.mentionDone[m.id]) continue;
    // a) headline match against articles the harvester has read
    const t = norm(String(m.title || '').replace(/\s[-–|]\s[^-–|]{2,60}$/, ''));
    const hk = t.length >= 25 ? h8(t) : '';
    if (hk && state.titleIndex[hk]) {
      const names = state.titleIndex[hk].map(k => state.journalists[k]).filter(Boolean);
      if (names.length) {
        MA.map[m.id] = names.map(j => j.name); matched++;
        names.forEach(j => { if (m.entity) { j.covers[m.entity] = (j.covers[m.entity] || 0) + 1; } });
        continue;
      }
    }
    // b) Bing links carry the real article address
    const target = bingTarget(m.link);
    if (!target || fetched >= MENTION_FETCHES || outOfTime()) continue;
    state.mentionDone[m.id] = 1;
    if (!(await allowed(target))) continue;
    const host = hostOf(target);
    const site = siteForHost(host);
    const src = (m.source && !/^web$/i.test(m.source)) ? m.source : '';
    const outlet = { name: site?.name || src || prettyHost(host), host, country: site?.country || '', region: site?.region || '' };
    const r = await politeFetch(target); fetched++;
    if (!r.ok) continue;
    const x = extractArticle(r.body, r.url || target, outlet);
    if (!x.authors.length) continue;
    const tp = topicsOf(x.title || m.title, x.section, r.url || target);
    const art = { url: r.url || target, title: x.title || m.title, date: x.date || m.publishedAt, topics: tp, health: tp.some(t => t !== 'sports') };
    x.authors.forEach(a => record(a, outlet, art, { authorUrl: x.authors.length === 1 ? x.authorUrl : '', entity: m.entity || CFG.topic }));
    MA.map[m.id] = x.authors; matched++;
  }
  const keepIds = new Set((MENTIONS.items || []).map(i => i.id));
  for (const id of Object.keys(state.mentionDone)) if (!keepIds.has(id)) delete state.mentionDone[id];
  for (const id of Object.keys(MA.map)) if (!keepIds.has(id)) delete MA.map[id];
  return { fetched, matched };
}

/* ---------------- run ---------------- */
async function pool(list, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < list.length && !outOfTime()) { const k = i++; out[k] = await fn(list[k]); } }));
  return out.filter(Boolean);
}
async function debugHosts(hosts) {
  for (const host of hosts) {
    const site = SITES.find(s => hostOf(s.website) === host) || { name: host, website: 'https://' + host };
    const outlet = { name: site.name, host };
    const feeds = feedsForHost(host); console.log(`\n=== DEBUG ${host} feeds: ${feeds.join(' ')}`);
    const items = await feedHealth(feeds, host, outlet).catch(() => []);
    let urls = items.map(i => i.url);
    if (!urls.length) for (const f of feeds.slice(0, 1)) { const r = await politeFetch(f, { accept: '*/*' }); if (r.ok) urls = [...r.body.matchAll(/<link>\s*(?:<!\[CDATA\[)?([^<\]]+)/gi)].map(m => m[1].trim()).filter(u => sameSite(u, host)).slice(1, 3); }
    for (const u of urls.slice(0, 2)) {
      const r = await politeFetch(u); console.log(`--- ${u} -> ${r.status} ${r.ok ? r.body.length + ' bytes' : ''}`);
      if (!r.ok) continue;
      const x = extractArticle(r.body, u, outlet); console.log('extracted:', JSON.stringify({ title: x.title, authors: x.authors, section: x.section, authorUrl: x.authorUrl }));
      console.log('ld+json types:', [...r.body.matchAll(/"@type"\s*:\s*"([^"]+)"/g)].map(m => m[1]).slice(0, 12).join(','));
      console.log('author-ish meta:', (r.body.match(/<meta[^>]*(author|creator)[^>]*>/gi) || []).slice(0, 5).join(' '));
      const plain = r.body.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
      for (const kw of ['كتب', 'كتبت', 'بقلم', 'author', 'writer', 'byline', 'editor']) {
        const i = plain.indexOf(kw); if (i >= 0) console.log(`near "${kw}":`, plain.slice(Math.max(0, i - 220), i + 260).replace(/\s+/g, ' '));
      }
    }
  }
}
// re-apply the current rules to everything already stored, so improvements also clean old records
function sanitizeState() {
  let names = 0, mails = 0;
  for (const [k, j] of Object.entries(state.journalists)) {
    const ok = cleanNames(j.name, { name: j.outlet, host: j.host });
    if (!ok.length) { delete state.journalists[k]; names++; continue; }
    if (ok[0] !== j.name) { j.name = ok[0]; names++; }
    if (state.topicsV !== 2) j.topics = null;   // one-time recount under the corrected topic rules
    if (!j.topics) { j.topics = {}; for (const sm of j.samples || []) for (const t of topicsOf(sm.title, '', sm.url)) j.topics[t] = (j.topics[t] || 0) + 1; if (!Object.keys(j.topics).length && j.health) j.topics.health = j.health; }
    if (j.newsroom && !NEWSROOM_PREF.includes(local(j.newsroom).replace(/\d+$/, ''))) j.newsroom = '';
    if (j.email && localScore(j.name, j.email) < 1) { j.email = ''; j.emailSource = ''; mails++; }
  }
  state.topicsV = 2;
  // one time: sites that never gave a writer's name are read again under the plain-text byline rule ("By …", "كتب: …")
  if (state.textBylineV !== 1) { let n = 0; for (const o of Object.values(state.outlets)) if (!o.lastWithAuthor && o.seen && o.seen.length) { o.seen = []; n++; } state.textBylineV = 1; if (n) console.log(`Plain-text bylines: ${n} outlets with no writer found so far will be read again.`); }
  for (const j of Object.values(state.journalists)) {
    if (j.phone) j.phone = normPhone(j.phone, canonCountry(j.country));
    if (j.outletPhone) j.outletPhone = normPhone(j.outletPhone, canonCountry(j.country));
  }
  for (const o of Object.values(state.outlets)) if (o.mail && o.mail.phone) o.mail.phone = normPhone(o.mail.phone, canonCountry(o.country));
  for (const o of Object.values(state.outlets)) if (o.mail && o.mail.newsroom && !NEWSROOM_PREF.includes(local(o.mail.newsroom).replace(/\d+$/, ''))) { o.mail.newsroom = ''; o.mail.checked = ''; }
  for (const [id, list] of Object.entries(MA.map)) MA.map[id] = (list || []).filter(n => cleanNames(n, { name: '', host: '' }).length);
  if (names || mails) console.log(`Clean-up: tidied or removed ${names} names, cleared ${mails} emails that do not carry the person's name.`);
}
async function run() {
  sanitizeState();
  if (process.env.BY_DEBUG_HOSTS) { await debugHosts(process.env.BY_DEBUG_HOSTS.split(',').map(x => x.trim()).filter(Boolean)); return; }
  let sites = SITES.filter(s => s.website && /^https?:/.test(s.website));
  const list = v => v.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  if (COUNTRY) { const cs = list(COUNTRY); sites = sites.filter(s => cs.includes((s.country || '').toLowerCase())); }
  else if (REGION && !WORLD) { const rs = list(REGION); sites = sites.filter(s => rs.includes((s.region || '').toLowerCase())); }
  const seenHosts = new Set();
  sites = sites.filter(s => { const h = hostOf(s.website); if (!h || seenHosts.has(h)) return false; seenHosts.add(h); return true; });
  sites.sort((a, b) => (+!!b.mine - +!!a.mine) * (+!((state.outlets[hostOf(a.website)] || {}).lastCrawled) | +!((state.outlets[hostOf(b.website)] || {}).lastCrawled)) || ((state.outlets[hostOf(a.website)] || {}).lastCrawled || '').localeCompare((state.outlets[hostOf(b.website)] || {}).lastCrawled || ''));
  const batch = sites.slice(0, MAX_OUTLETS);
  console.log(`Byline harvest: ${batch.length} of ${sites.length} outlets${COUNTRY ? ' in ' + COUNTRY : REGION ? ' in ' + REGION : ''}.`);

  const logs = await pool(batch, PARALLEL, async s => {
    const host = hostOf(s.website);
    const l = await withTimeout(crawlOutlet(s), 4 * 60000, { host, status: 'timed out', sections: [], candidates: 0, read: 0, withAuthor: 0, people: 0 });
    if (l && l.status === 'timed out' && state.outlets[host]) { state.outlets[host].status = 'timed out'; state.outlets[host].lastCrawled = new Date().toISOString(); }
    if (l) console.log(`  ${l.host}: ${l.status}; sections ${l.sections.length}; candidates ${l.candidates}; read ${l.read}; with author ${l.withAuthor}; people ${l.people}`);
    return l;
  });

  // author pages: contact details only from the journalist's own page on that outlet
  const inScope = j => { const cs = COUNTRY ? COUNTRY.split(',').map(x => x.trim().toLowerCase()) : null; const rs = REGION ? REGION.split(',').map(x => x.trim().toLowerCase()) : null;
    return cs ? cs.includes((j.country || '').toLowerCase()) : (rs && !WORLD) ? rs.includes(regionOf(j.country).toLowerCase()) : true; };
  const toEnrich = Object.values(state.journalists)
    .filter(j => j.authorUrl && (j.health >= 1 || Object.values(j.topics || {}).some(v => v > 0) || Object.keys(j.covers || {}).length) && (!j.authorPageChecked || Date.now() - Date.parse(j.authorPageChecked) > 30 * 864e5))
    .filter(inScope).sort((a, b) => b.health - a.health).slice(0, ENRICH_ONLY ? 1500 : 500);
  // outlets whose author pages follow /author/<name-slug>: try that address for journalists without one, keep it only if the page shows their name
  const slugOf = n => n.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const patterns = {};
  for (const j of Object.values(state.journalists)) {
    if (!j.authorUrl || !/^[a-z .'-]+$/i.test(j.name)) continue;
    try { const u = new URL(j.authorUrl); const sl = slugOf(j.name); if (sl.length > 4 && u.pathname.replace(/\/$/, '').endsWith('/' + sl)) patterns[j.host] = u.origin + u.pathname.replace(/\/$/, '').slice(0, -sl.length) + '{slug}' + (u.pathname.endsWith('/') ? '/' : ''); } catch {}
  }
  const guessable = Object.values(state.journalists).filter(j => !j.authorUrl && !j.authorGuessTried && patterns[j.host] && /^[a-z .'-]+$/i.test(j.name) && inScope(j)).slice(0, 150);
  await pool(guessable, PARALLEL, async j => {
    if (outOfTime()) return 1; j.authorGuessTried = 1;
    const u = patterns[j.host].replace('{slug}', slugOf(j.name));
    if (!(await allowed(u))) return 1;
    const r = await withTimeout(politeFetch(u), 30000, { ok: false });
    if (r.ok && norm(stripTags(r.body)).includes(norm(j.name))) { j.authorUrl = r.url || u; j.authorPageChecked = ''; }
    return 1;
  });
  const toEnrich2 = Object.values(state.journalists)
    .filter(j => j.authorUrl && !j.authorPageChecked && !toEnrich.includes(j) && inScope(j)).slice(0, 200);
  toEnrich.push(...toEnrich2);
  console.log(`Author pages: ${guessable.length} looked up from the outlet's address pattern; checking ${toEnrich.length} for published contact details.`);
  await pool(toEnrich, PARALLEL, async j => { if (!outOfTime()) await withTimeout(enrichAuthor(j), 60000, null); return 1; });

  {
    const routeless = new Set(Object.values(state.journalists).filter(j => inScope(j) && !j.email && !j.phone && !j.newsroom && !j.outletPhone && !j.x && !j.linkedin && !j.facebook).map(j => j.host));
    const hosts = [...routeless].filter(h => { const o = state.outlets[h]; return !o || !o.mail || o.mail.v !== 2; }).slice(0, ENRICH_ONLY ? 900 : 250);
    let gained = 0;
    await pool(hosts, PARALLEL, async h => {
      if (outOfTime()) return 1;
      const site = SITES.find(x => hostOf(x.website) === h) || { website: 'https://' + h };
      const st = state.outlets[h] || (state.outlets[h] = { name: site.name || h, country: site.country, region: site.region, seen: [], crawls: 0 });
      if (!(await allowed(site.website))) return 1;
      const home = await withTimeout(politeFetch(site.website), 30000, { ok: false });
      if (!home.ok) return 1;
      const mb = await withTimeout(outletMailbox(st, home.body, home.url || site.website, h), 90000, null);
      if (mb) { applyMailbox(h, mb); if (mb.newsroom || mb.phone) gained++; }
      return 1;
    });
    console.log(`Outlet contact pages: re-read ${hosts.length} outlets whose journalists had no contact route; ${gained} gave a published editorial address or phone.`);
  }
  const own = await withTimeout(ownCoverage(), 6 * 60000, { fetched: 0, matched: 0 });

  // write outputs
  const js = Object.values(state.journalists);
  for (const j of js) { const o = state.outlets[j.host]; if (o && o.mail) { if (!j.newsroom && o.mail.newsroom) j.newsroom = o.mail.newsroom; if (!j.outletPhone && o.mail.phone) j.outletPhone = normPhone(o.mail.phone, canonCountry(j.country)); } }
  const phoneUse = {}; for (const j of js) if (j.phone) { const k = j.host + '|' + j.phone.replace(/\D/g, ''); phoneUse[k] = (phoneUse[k] || 0) + 1; }
  for (const j of js) {
    if (j.phone) { const k = j.host + '|' + j.phone.replace(/\D/g, ''); if (phoneUse[k] > 1 || (j.outletPhone && j.outletPhone.replace(/\D/g, '') === j.phone.replace(/\D/g, ''))) { if (!j.outletPhone) j.outletPhone = normPhone(j.phone, canonCountry(j.country)); j.phone = ''; } }
    if (j.outletPhone && !normPhone(j.outletPhone, canonCountry(j.country))) j.outletPhone = '';
  }
  const pub = js.filter(j => Object.values(j.topics || {}).some(v => v > 0) || j.health >= 1 || Object.keys(j.covers).length).map(j => ({
    id: j.id, name: j.name, outlet: j.outlet, host: j.host, country: canonCountry(j.country), region: regionOf(j.country),
    health: j.health, total: j.total, firstSeen: j.firstSeen, lastSeen: j.lastSeen,
    authorUrl: j.authorUrl, email: j.email || '', emailSource: j.email ? (j.emailSource || 'author page') : '', newsroom: j.newsroom || '', outletPhone: j.outletPhone || '',
    x: j.x || '', linkedin: j.linkedin || '',
    topics: (() => { const t = j.topics || {}; const tot = TOPIC_KEYS.reduce((a, k) => a + (t[k] || 0), 0);
      return Object.fromEntries(TOPIC_KEYS.filter(k => t[k] > 0 && (k === 'invest' || tot <= 1 || t[k] >= 2 && t[k] / tot >= 0.2 || t[k] / tot >= 0.34)).map(k => [k, t[k]])); })(),
    phone: j.phone || '', website: j.website || '', facebook: j.facebook || '', instagram: j.instagram || '',
    covers: j.covers, samples: (j.samples || []).slice(0, 3)
  })).sort((a, b) => (b.health + (b.topics.sports || 0)) - (a.health + (a.topics.sports || 0)) || (b.lastSeen || '').localeCompare(a.lastSeen || ''));
  const outletsAll = Object.values(state.outlets);
  const stats = {
    outletsKnown: SITES.length, outletsCrawled: outletsAll.length,
    outletsWithAuthors: outletsAll.filter(o => o.lastWithAuthor > 0).length,
    journalists: pub.length, withEmail: pub.filter(j => j.email).length,
    lastRun: { at: new Date().toISOString(), region: REGION, country: COUNTRY, outlets: logs.length,
      read: logs.reduce((s, l) => s + l.read, 0), withAuthor: logs.reduce((s, l) => s + l.withAuthor, 0),
      blocked: logs.filter(l => /blocked|homepage/.test(l.status)).length, ownFetched: own.fetched, ownMatched: own.matched }
  };
  const byCountry = {};
  const known = {}; for (const s of SITES) { const c = canonCountry(s.country) || '—'; known[c] = (known[c] || 0) + 1; }
  for (const o of outletsAll) {
    const c = canonCountry(o.country) || '—'; const b = byCountry[c] || (byCountry[c] = { known: known[c] || 0, crawled: 0, refused: 0, withAuthors: 0, lastCrawled: '' });
    b.crawled++; if (/^(homepage (401|403|429|503)|blocked)/.test(o.status || '') && !o.lastRead) b.refused++; if (o.lastWithAuthor > 0) b.withAuthors++;
    if ((o.lastCrawled || '') > b.lastCrawled) b.lastCrawled = o.lastCrawled;
  }
  const regions = {};
  for (const s of SITES) { const r = regionOf(s.country); (regions[r] = regions[r] || new Set()).add(canonCountry(s.country)); }
  const ordered = Object.fromEntries([...REGIONS, 'Other'].filter(r => regions[r]).map(r => [r, [...regions[r]].sort()]));
  // one file per region keeps the app fast as the database grows
  const slug = r => r.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  fs.mkdirSync('data/jdb', { recursive: true });
  const shards = {};
  for (const r of Object.keys(ordered)) {
    const list = pub.filter(j => j.region === r);
    shards[r] = { file: 'data/jdb/' + slug(r) + '.json', journalists: list.length, withEmail: list.filter(j => j.email).length };
    fs.writeFileSync(shards[r].file, JSON.stringify({ updatedAt: stats.lastRun.at, region: r, journalists: list }));
  }
  const perCountry = {}; for (const j of pub) { const c = perCountry[j.country] || (perCountry[j.country] = { journalists: 0, withEmail: 0, reachable: 0 }); c.journalists++; if (j.email) c.withEmail++; if (j.email || j.phone || j.x || j.linkedin || j.facebook || j.instagram || j.newsroom || j.outletPhone) c.reachable++; }
  for (const [c, v] of Object.entries(perCountry)) Object.assign(byCountry[c] || (byCountry[c] = { known: known[c] || 0, crawled: 0, refused: 0, withAuthors: 0, lastCrawled: '' }), v);
  stats.withNewsroom = pub.filter(j => !j.email && j.newsroom).length;
  stats.reachable = pub.filter(j => j.email || j.phone || j.x || j.linkedin || j.facebook || j.instagram || j.newsroom || j.outletPhone).length;
  stats.outletsDiscovered = (readJSON('data/outlets-discovered.json', { outlets: [] }).outlets || []).length;
  fs.writeFileSync(DB_FILE, JSON.stringify({ updatedAt: stats.lastRun.at, version: 2, stats, byCountry, regions: ordered, shards }));
  MA.updatedAt = stats.lastRun.at;
  fs.writeFileSync(MA_FILE, JSON.stringify(MA));
  fs.writeFileSync(ST_FILE, JSON.stringify(state));
  console.log(`Done in ${Math.round((Date.now() - T0) / 1000)}s: outlets ${logs.length}, articles read ${stats.lastRun.read}, with author ${stats.lastRun.withAuthor}; database ${pub.length} journalists (${stats.withEmail} with published email); own coverage: ${own.fetched} fetched, ${own.matched} attributed.`);
}

run().catch(e => { console.error(e); process.exit(1); });
