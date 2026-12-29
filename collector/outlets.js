// Universal Radar — worldwide outlet discovery (no AI).
// Reads the public Google News "Health" feed of each country edition, plus a local-language health search,
// and records the news outlets those stories come from (each RSS item names its source site).
// Output: data/outlets-discovered.json — real, currently-publishing health outlets per country.
// Runs at most once every 20 hours unless OUT_FORCE=1.
import fs from 'node:fs';
import { regionOf, countryFromHost } from './geo.js';

const OUT = 'data/outlets-discovered.json';
const FORCE = process.env.OUT_FORCE === '1';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const readJSON = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };

// [country, hl, gl, ceid, local health search terms]
const EN = 'health OR hospital OR medicine OR pharmaceutical';
const EDITIONS = [
  ['United States', 'en-US', 'US', 'US:en', EN], ['United Kingdom', 'en-GB', 'GB', 'GB:en', EN], ['Canada', 'en-CA', 'CA', 'CA:en', EN],
  ['Australia', 'en-AU', 'AU', 'AU:en', EN], ['New Zealand', 'en-NZ', 'NZ', 'NZ:en', EN], ['Ireland', 'en-IE', 'IE', 'IE:en', EN],
  ['India', 'en-IN', 'IN', 'IN:en', EN], ['Pakistan', 'en-PK', 'PK', 'PK:en', EN], ['Bangladesh', 'en-BD', 'BD', 'BD:en', EN],
  ['Singapore', 'en-SG', 'SG', 'SG:en', EN], ['Malaysia', 'en-MY', 'MY', 'MY:en', EN], ['Philippines', 'en-PH', 'PH', 'PH:en', EN],
  ['South Africa', 'en-ZA', 'ZA', 'ZA:en', EN], ['Nigeria', 'en-NG', 'NG', 'NG:en', EN], ['Kenya', 'en-KE', 'KE', 'KE:en', EN],
  ['Ghana', 'en-GH', 'GH', 'GH:en', EN], ['Uganda', 'en-UG', 'UG', 'UG:en', EN], ['Tanzania', 'en-TZ', 'TZ', 'TZ:en', EN],
  ['Zimbabwe', 'en-ZW', 'ZW', 'ZW:en', EN], ['Ethiopia', 'en-ET', 'ET', 'ET:en', EN], ['Botswana', 'en-BW', 'BW', 'BW:en', EN], ['Namibia', 'en-NA', 'NA', 'NA:en', EN],
  ['Egypt', 'ar', 'EG', 'EG:ar', 'الصحة OR دواء OR مستشفى'], ['Saudi Arabia', 'ar', 'SA', 'SA:ar', 'الصحة OR دواء OR مستشفى'],
  ['UAE', 'ar', 'AE', 'AE:ar', 'الصحة OR دواء OR مستشفى'], ['Lebanon', 'ar', 'LB', 'LB:ar', 'الصحة OR دواء OR مستشفى'],
  ['Kuwait', 'ar', 'KW', 'KW:ar', 'الصحة OR دواء OR مستشفى'], ['Qatar', 'ar', 'QA', 'QA:ar', 'الصحة OR دواء OR مستشفى'],
  ['Jordan', 'ar', 'JO', 'JO:ar', 'الصحة OR دواء OR مستشفى'], ['Iraq', 'ar', 'IQ', 'IQ:ar', 'الصحة OR دواء OR مستشفى'],
  ['Morocco', 'fr', 'MA', 'MA:fr', 'santé OR médicament OR hôpital'], ['Israel', 'he', 'IL', 'IL:he', 'בריאות OR תרופות OR בית חולים'],
  ['Turkey', 'tr', 'TR', 'TR:tr', 'sağlık OR ilaç OR hastane'],
  ['France', 'fr', 'FR', 'FR:fr', 'santé OR médicament OR hôpital'], ['Belgium', 'fr', 'BE', 'BE:fr', 'santé OR médicament OR hôpital'],
  ['Switzerland', 'de', 'CH', 'CH:de', 'Gesundheit OR Medikament OR Spital'], ['Germany', 'de', 'DE', 'DE:de', 'Gesundheit OR Arzneimittel OR Krankenhaus'],
  ['Austria', 'de', 'AT', 'AT:de', 'Gesundheit OR Medikament OR Spital'], ['Italy', 'it', 'IT', 'IT:it', 'salute OR farmaco OR ospedale'],
  ['Spain', 'es', 'ES', 'ES:es', 'salud OR medicamento OR hospital'], ['Portugal', 'pt-PT', 'PT', 'PT:pt-150', 'saúde OR medicamento OR hospital'],
  ['Netherlands', 'nl', 'NL', 'NL:nl', 'gezondheid OR geneesmiddel OR ziekenhuis'], ['Sweden', 'sv', 'SE', 'SE:sv', 'hälsa OR läkemedel OR sjukhus'],
  ['Norway', 'no', 'NO', 'NO:no', 'helse OR legemiddel OR sykehus'], ['Poland', 'pl', 'PL', 'PL:pl', 'zdrowie OR lek OR szpital'],
  ['Czechia', 'cs', 'CZ', 'CZ:cs', 'zdraví OR lék OR nemocnice'], ['Slovakia', 'sk', 'SK', 'SK:sk', 'zdravie OR liek OR nemocnica'],
  ['Hungary', 'hu', 'HU', 'HU:hu', 'egészség OR gyógyszer OR kórház'], ['Romania', 'ro', 'RO', 'RO:ro', 'sănătate OR medicament OR spital'],
  ['Bulgaria', 'bg', 'BG', 'BG:bg', 'здраве OR лекарство OR болница'], ['Greece', 'el', 'GR', 'GR:el', 'υγεία OR φάρμακο OR νοσοκομείο'],
  ['Serbia', 'sr', 'RS', 'RS:sr', 'здравље OR лек OR болница'], ['Slovenia', 'sl', 'SI', 'SI:sl', 'zdravje OR zdravilo OR bolnišnica'],
  ['Latvia', 'lv', 'LV', 'LV:lv', 'veselība OR zāles OR slimnīca'], ['Lithuania', 'lt', 'LT', 'LT:lt', 'sveikata OR vaistai OR ligoninė'],
  ['Ukraine', 'uk', 'UA', 'UA:uk', 'здоров’я OR ліки OR лікарня'], ['Russia', 'ru', 'RU', 'RU:ru', 'здоровье OR лекарство OR больница'],
  ['Mexico', 'es-419', 'MX', 'MX:es-419', 'salud OR medicamento OR hospital'], ['Argentina', 'es-419', 'AR', 'AR:es-419', 'salud OR medicamento OR hospital'],
  ['Colombia', 'es-419', 'CO', 'CO:es-419', 'salud OR medicamento OR hospital'], ['Chile', 'es-419', 'CL', 'CL:es-419', 'salud OR medicamento OR hospital'],
  ['Peru', 'es-419', 'PE', 'PE:es-419', 'salud OR medicamento OR hospital'], ['Venezuela', 'es-419', 'VE', 'VE:es-419', 'salud OR medicamento OR hospital'],
  ['Cuba', 'es-419', 'CU', 'CU:es-419', 'salud OR medicamento OR hospital'], ['Brazil', 'pt-BR', 'BR', 'BR:pt-419', 'saúde OR medicamento OR hospital'],
  ['Senegal', 'fr', 'SN', 'SN:fr', 'santé OR médicament OR hôpital'], ['Japan', 'ja', 'JP', 'JP:ja', '健康 OR 医薬品 OR 病院'],
  ['South Korea', 'ko', 'KR', 'KR:ko', '건강 OR 의약품 OR 병원'], ['China', 'zh-CN', 'CN', 'CN:zh-Hans', '健康 OR 药品 OR 医院'],
  ['Taiwan', 'zh-TW', 'TW', 'TW:zh-Hant', '健康 OR 藥品 OR 醫院'], ['Hong Kong', 'zh-HK', 'HK', 'HK:zh-Hant', '健康 OR 藥物 OR 醫院'],
  ['Indonesia', 'id', 'ID', 'ID:id', 'kesehatan OR obat OR rumah sakit'], ['Thailand', 'th', 'TH', 'TH:th', 'สุขภาพ OR ยา OR โรงพยาบาล'],
  ['Vietnam', 'vi', 'VN', 'VN:vi', 'sức khỏe OR thuốc OR bệnh viện']
];

// not news outlets with bylined journalists, or aggregators
const SKIP_HOST = /(^|\.)(google\.|news\.google|youtube\.com|facebook\.com|x\.com|twitter\.com|instagram\.com|linkedin\.com|tiktok\.com|msn\.com|yahoo\.com|aol\.com|flipboard\.com|newsbreak\.com|ground\.news|apple\.com|bing\.com|prnewswire\.|businesswire\.|globenewswire\.|einpresswire\.|newswire\.|accessnewswire|openpr\.com|zawya\.com\/en\/press-release|wikipedia\.org|reddit\.com|medium\.com)/i;
const SKIP_TLD = /\.(gov|gov\.[a-z]{2}|edu|edu\.[a-z]{2}|ac\.[a-z]{2}|int|mil|nhs\.uk)$/i;

function hostOf(u) { try { return new URL(u).hostname.replace(/^www\d?\./, '').toLowerCase(); } catch { return ''; } }
const decode = s => String(s || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

async function get(url) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 20000);
  try { const r = await fetch(url, { signal: ac.signal, headers: { 'User-Agent': UA, 'Accept': 'application/rss+xml,application/xml,text/xml,*/*' } }); return r.ok ? await r.text() : ''; }
  catch { return ''; } finally { clearTimeout(t); }
}
function sources(xml) {
  const out = [];
  for (const m of xml.matchAll(/<source\s+url="([^"]+)"[^>]*>([\s\S]*?)<\/source>/gi)) out.push({ url: decode(m[1]), name: decode(m[2]) });
  return out;
}

async function run() {
  const prev = readJSON(OUT, { updatedAt: null, outlets: [] });
  if (!FORCE && prev.updatedAt && Date.now() - Date.parse(prev.updatedAt) < 20 * 3600e3) { console.log('Outlet discovery ran recently; skipping.'); return; }
  const byHost = new Map(prev.outlets.map(o => [o.host, o]));
  const known = new Set(readJSON('data/sites.json', []).map(s => hostOf(s.website)));
  let editionsOk = 0, newOnes = 0;
  for (const [country, hl, gl, ceid, terms] of EDITIONS) {
    const q = `hl=${encodeURIComponent(hl)}&gl=${gl}&ceid=${encodeURIComponent(ceid)}`;
    const lang = hl.slice(0, 2);
    const PHARMA = { ar: 'أدوية OR "صناعة الدواء" OR "شركة أدوية" OR لقاحات', fr: 'pharmaceutique OR médicaments OR laboratoire', de: 'Pharma OR Arzneimittel OR Pharmaindustrie', es: 'farmacéutica OR medicamentos OR laboratorio', pt: 'farmacêutica OR medicamentos', it: 'farmaceutica OR farmaci', nl: 'farmaceutisch OR geneesmiddelen', tr: 'ilaç OR farmasötik', ru: 'фармацевтика OR лекарства', ja: '製薬 OR 医薬品', ko: '제약 OR 의약품', zh: '制药 OR 医药', id: 'farmasi OR obat', pl: 'farmaceutyczny OR leki' }[lang] || 'pharmaceutical OR pharma OR drugmaker OR vaccine';
    const urls = [
      `https://news.google.com/rss/headlines/section/topic/HEALTH?${q}`,
      `https://news.google.com/rss/search?q=${encodeURIComponent(terms + ' when:30d')}&${q}`,
      `https://news.google.com/rss/search?q=${encodeURIComponent('(' + PHARMA + ') when:30d')}&${q}`,
      `https://news.google.com/rss/headlines/section/topic/SPORTS?${q}`,
      `https://news.google.com/rss/headlines/section/topic/BUSINESS?${q}`
    ];
    const found = new Map();
    for (const u of urls) {
      let xml = await get(u); await sleep(1500);
      if (!sources(xml).length) { await sleep(6000); xml = await get(u.replace('hl=' + encodeURIComponent(hl), 'hl=' + encodeURIComponent(hl.includes('-') ? hl : hl + '-' + gl))); await sleep(1500); }
      for (const s of sources(xml)) {
        const host = hostOf(s.url); if (!host || SKIP_HOST.test(host) || SKIP_TLD.test(host)) continue;
        const f = found.get(host) || { name: s.name, url: new URL(s.url).origin, hits: 0 }; f.hits++; found.set(host, f);
      }
    }
    if (found.size) editionsOk++;
    for (const [host, f] of found) {
      const ccCountry = countryFromHost(host);
      const c = ccCountry || country;                     // a .fr site seen in the Belgian edition stays French
      const o = byHost.get(host) || { host, name: f.name, website: f.url, country: c, region: regionOf(c), hits: {}, firstSeen: new Date().toISOString() };
      o.hits[country] = (o.hits[country] || 0) + f.hits;
      if (!ccCountry) { const top = Object.entries(o.hits).sort((a, b) => b[1] - a[1])[0][0]; o.country = top; o.region = regionOf(top); }
      o.lastSeen = new Date().toISOString();
      if (!byHost.has(host)) { byHost.set(host, o); if (!known.has(host)) newOnes++; }
    }
    console.log(`${country}: ${found.size} outlets`);
  }
  const outlets = [...byHost.values()].sort((a, b) => a.country.localeCompare(b.country) || a.name.localeCompare(b.name));
  fs.writeFileSync(OUT, JSON.stringify({ updatedAt: new Date().toISOString(), editions: EDITIONS.length, editionsOk, outlets }, null, 0));
  console.log(`Outlet discovery: ${editionsOk}/${EDITIONS.length} editions answered; ${outlets.length} outlets known from Google News health coverage (${newOnes} not in the original list).`);
}
run().catch(e => { console.error(e); process.exit(0); });
