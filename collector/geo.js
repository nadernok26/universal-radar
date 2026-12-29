// Universal Radar — shared geography: country -> region, and country-code top-level domains.
export const REGIONS = [
  'Middle East & North Africa', 'Europe', 'Sub-Saharan Africa', 'North America',
  'Latin America & Caribbean', 'South Asia', 'East Asia & Pacific', 'Central Asia', 'Oceania'
];

const R = {
  'Middle East & North Africa': ['Egypt', 'Saudi Arabia', 'UAE', 'Kuwait', 'Qatar', 'Bahrain', 'Oman', 'Jordan', 'Lebanon', 'Iraq', 'Syria', 'Palestine', 'Yemen', 'Israel', 'Iran', 'Turkey', 'Libya', 'Tunisia', 'Algeria', 'Morocco', 'Sudan', 'Mauritania'],
  'Europe': ['United Kingdom', 'Ireland', 'France', 'Germany', 'Italy', 'Spain', 'Portugal', 'Netherlands', 'Belgium', 'Luxembourg', 'Switzerland', 'Austria', 'Sweden', 'Norway', 'Denmark', 'Finland', 'Iceland', 'Poland', 'Czechia', 'Slovakia', 'Hungary', 'Romania', 'Bulgaria', 'Greece', 'Cyprus', 'Malta', 'Croatia', 'Slovenia', 'Serbia', 'Bosnia and Herzegovina', 'Montenegro', 'North Macedonia', 'Albania', 'Kosovo', 'Estonia', 'Latvia', 'Lithuania', 'Belarus', 'Ukraine', 'Moldova', 'Russia', 'Andorra', 'Monaco', 'San Marino', 'Liechtenstein'],
  'Sub-Saharan Africa': ['Nigeria', 'Kenya', 'South Africa', 'Ghana', 'Ethiopia', 'Tanzania', 'Uganda', 'Rwanda', 'Senegal', "Côte d'Ivoire", 'Cameroon', 'Zambia', 'Zimbabwe', 'Angola', 'Mozambique', 'Botswana', 'Namibia', 'Benin', 'Burkina Faso', 'Burundi', 'Cabo Verde', 'Central African Republic', 'Chad', 'Comoros', 'DR Congo', 'Republic of the Congo', 'Djibouti', 'Equatorial Guinea', 'Eritrea', 'Eswatini', 'Gabon', 'Gambia', 'Guinea', 'Guinea-Bissau', 'Lesotho', 'Liberia', 'Madagascar', 'Malawi', 'Mali', 'Mauritius', 'Niger', 'Sao Tome and Principe', 'Seychelles', 'Sierra Leone', 'Somalia', 'South Sudan', 'Togo'],
  'North America': ['United States', 'Canada'],
  'Latin America & Caribbean': ['Mexico', 'Brazil', 'Argentina', 'Chile', 'Colombia', 'Peru', 'Venezuela', 'Ecuador', 'Bolivia', 'Paraguay', 'Uruguay', 'Cuba', 'Dominican Republic', 'Puerto Rico', 'Guatemala', 'Costa Rica', 'Panama', 'Honduras', 'El Salvador', 'Nicaragua', 'Jamaica', 'Trinidad and Tobago'],
  'South Asia': ['India', 'Pakistan', 'Bangladesh', 'Sri Lanka', 'Nepal', 'Afghanistan', 'Maldives', 'Bhutan'],
  'East Asia & Pacific': ['China', 'Hong Kong', 'Macau', 'Taiwan', 'Japan', 'South Korea', 'Singapore', 'Malaysia', 'Indonesia', 'Philippines', 'Thailand', 'Vietnam', 'Cambodia', 'Myanmar', 'Laos', 'Mongolia', 'Brunei'],
  'Central Asia': ['Kazakhstan', 'Uzbekistan', 'Kyrgyzstan', 'Tajikistan', 'Turkmenistan', 'Azerbaijan', 'Georgia', 'Armenia'],
  'Oceania': ['Australia', 'New Zealand', 'Fiji', 'Papua New Guinea']
};
const ALIAS = { 'united arab emirates': 'UAE', 'uk': 'United Kingdom', 'great britain': 'United Kingdom', 'usa': 'United States', 'us': 'United States', 'czech republic': 'Czechia', 'ivory coast': "Côte d'Ivoire", 'korea': 'South Korea', 'republic of korea': 'South Korea', 'turkiye': 'Turkey', 'türkiye': 'Turkey' };
export const COUNTRY_REGION = Object.fromEntries(Object.entries(R).flatMap(([r, cs]) => cs.map(c => [c, r])));
export function canonCountry(c) { const s = String(c || '').trim(); return ALIAS[s.toLowerCase()] || s; }
export function regionOf(country) { return COUNTRY_REGION[canonCountry(country)] || 'Other'; }

// country-code TLDs -> country (used to place outlets found in another country's news edition)
export const CCTLD = {
  eg: 'Egypt', sa: 'Saudi Arabia', ae: 'UAE', kw: 'Kuwait', qa: 'Qatar', bh: 'Bahrain', om: 'Oman', jo: 'Jordan', lb: 'Lebanon', iq: 'Iraq', sy: 'Syria', ps: 'Palestine', ye: 'Yemen', il: 'Israel', ir: 'Iran', tr: 'Turkey', ly: 'Libya', tn: 'Tunisia', dz: 'Algeria', ma: 'Morocco', sd: 'Sudan',
  uk: 'United Kingdom', ie: 'Ireland', fr: 'France', de: 'Germany', it: 'Italy', es: 'Spain', pt: 'Portugal', nl: 'Netherlands', be: 'Belgium', lu: 'Luxembourg', ch: 'Switzerland', at: 'Austria', se: 'Sweden', no: 'Norway', dk: 'Denmark', fi: 'Finland', is: 'Iceland', pl: 'Poland', cz: 'Czechia', sk: 'Slovakia', hu: 'Hungary', ro: 'Romania', bg: 'Bulgaria', gr: 'Greece', cy: 'Cyprus', mt: 'Malta', hr: 'Croatia', si: 'Slovenia', rs: 'Serbia', ba: 'Bosnia and Herzegovina', ee: 'Estonia', lv: 'Latvia', lt: 'Lithuania', ua: 'Ukraine', ru: 'Russia',
  ng: 'Nigeria', ke: 'Kenya', za: 'South Africa', gh: 'Ghana', et: 'Ethiopia', tz: 'Tanzania', ug: 'Uganda', rw: 'Rwanda', sn: 'Senegal', ci: "Côte d'Ivoire", cm: 'Cameroon', zm: 'Zambia', zw: 'Zimbabwe', bw: 'Botswana', na: 'Namibia', mu: 'Mauritius',
  ca: 'Canada', mx: 'Mexico', br: 'Brazil', ar: 'Argentina', cl: 'Chile', co: 'Colombia', pe: 'Peru', ve: 'Venezuela', ec: 'Ecuador', uy: 'Uruguay', py: 'Paraguay', bo: 'Bolivia', cr: 'Costa Rica', pa: 'Panama', gt: 'Guatemala', do: 'Dominican Republic', cu: 'Cuba', pr: 'Puerto Rico', jm: 'Jamaica',
  in: 'India', pk: 'Pakistan', bd: 'Bangladesh', lk: 'Sri Lanka', np: 'Nepal',
  cn: 'China', hk: 'Hong Kong', mo: 'Macau', tw: 'Taiwan', jp: 'Japan', kr: 'South Korea', sg: 'Singapore', my: 'Malaysia', id: 'Indonesia', ph: 'Philippines', th: 'Thailand', vn: 'Vietnam', kh: 'Cambodia', mn: 'Mongolia',
  kz: 'Kazakhstan', uz: 'Uzbekistan', az: 'Azerbaijan', ge: 'Georgia', am: 'Armenia',
  au: 'Australia', nz: 'New Zealand', fj: 'Fiji'
};
export function countryFromHost(host) {
  const parts = String(host || '').toLowerCase().split('.');
  const tld = parts[parts.length - 1];
  return CCTLD[tld] || '';
}

// international calling codes (used to check that a published phone number belongs to the outlet's country)
export const CALLING = {
  'Egypt': '20', 'Saudi Arabia': '966', 'UAE': '971', 'Kuwait': '965', 'Qatar': '974', 'Bahrain': '973', 'Oman': '968', 'Jordan': '962', 'Lebanon': '961', 'Iraq': '964', 'Syria': '963', 'Palestine': '970', 'Yemen': '967', 'Israel': '972', 'Iran': '98', 'Turkey': '90', 'Libya': '218', 'Tunisia': '216', 'Algeria': '213', 'Morocco': '212', 'Sudan': '249', 'Mauritania': '222',
  'United Kingdom': '44', 'Ireland': '353', 'France': '33', 'Germany': '49', 'Italy': '39', 'Spain': '34', 'Portugal': '351', 'Netherlands': '31', 'Belgium': '32', 'Luxembourg': '352', 'Switzerland': '41', 'Austria': '43', 'Sweden': '46', 'Norway': '47', 'Denmark': '45', 'Finland': '358', 'Iceland': '354', 'Poland': '48', 'Czechia': '420', 'Slovakia': '421', 'Hungary': '36', 'Romania': '40', 'Bulgaria': '359', 'Greece': '30', 'Cyprus': '357', 'Malta': '356', 'Croatia': '385', 'Slovenia': '386', 'Serbia': '381', 'Bosnia and Herzegovina': '387', 'Montenegro': '382', 'North Macedonia': '389', 'Albania': '355', 'Estonia': '372', 'Latvia': '371', 'Lithuania': '370', 'Belarus': '375', 'Ukraine': '380', 'Moldova': '373', 'Russia': '7',
  'Nigeria': '234', 'Kenya': '254', 'South Africa': '27', 'Ghana': '233', 'Ethiopia': '251', 'Tanzania': '255', 'Uganda': '256', 'Rwanda': '250', 'Senegal': '221', "Côte d'Ivoire": '225', 'Cameroon': '237', 'Zambia': '260', 'Zimbabwe': '263', 'Angola': '244', 'Mozambique': '258', 'Botswana': '267', 'Namibia': '264', 'Benin': '229', 'Burkina Faso': '226', 'Gabon': '241', 'Mali': '223', 'Mauritius': '230', 'Malawi': '265', 'Madagascar': '261', 'Niger': '227', 'Togo': '228', 'Sierra Leone': '232', 'Liberia': '231', 'Gambia': '220', 'Guinea': '224', 'Somalia': '252', 'Djibouti': '253', 'DR Congo': '243', 'Republic of the Congo': '242', 'South Sudan': '211', 'Eritrea': '291', 'Lesotho': '266', 'Eswatini': '268', 'Seychelles': '248', 'Cabo Verde': '238', 'Chad': '235', 'Burundi': '257',
  'United States': '1', 'Canada': '1', 'Puerto Rico': '1', 'Dominican Republic': '1', 'Jamaica': '1', 'Trinidad and Tobago': '1',
  'Mexico': '52', 'Brazil': '55', 'Argentina': '54', 'Chile': '56', 'Colombia': '57', 'Peru': '51', 'Venezuela': '58', 'Ecuador': '593', 'Bolivia': '591', 'Paraguay': '595', 'Uruguay': '598', 'Cuba': '53', 'Guatemala': '502', 'Costa Rica': '506', 'Panama': '507', 'Honduras': '504', 'El Salvador': '503', 'Nicaragua': '505',
  'India': '91', 'Pakistan': '92', 'Bangladesh': '880', 'Sri Lanka': '94', 'Nepal': '977', 'Afghanistan': '93', 'Maldives': '960', 'Bhutan': '975',
  'China': '86', 'Hong Kong': '852', 'Macau': '853', 'Taiwan': '886', 'Japan': '81', 'South Korea': '82', 'Singapore': '65', 'Malaysia': '60', 'Indonesia': '62', 'Philippines': '63', 'Thailand': '66', 'Vietnam': '84', 'Cambodia': '855', 'Myanmar': '95', 'Laos': '856', 'Mongolia': '976', 'Brunei': '673',
  'Kazakhstan': '7', 'Uzbekistan': '998', 'Kyrgyzstan': '996', 'Tajikistan': '992', 'Turkmenistan': '993', 'Azerbaijan': '994', 'Georgia': '995', 'Armenia': '374',
  'Australia': '61', 'New Zealand': '64', 'Fiji': '679', 'Papua New Guinea': '675'
};
// a published number -> "+<code> <digits>" when it plausibly belongs to that country; '' when it does not
export function normPhone(raw, country) {
  const wa = /whatsapp/i.test(raw);
  let s = String(raw || '').replace(/\(whatsapp\)/i, '').replace(/\(0\)/g, '').trim();
  let d = s.replace(/\D/g, '');
  if (d.length < 7 || d.length > 15) return '';
  if (/^(\d)\1{5,}$/.test(d) || /1234567|2345678|3456789|0123456|9876543|5555555/.test(d)) return '';   // placeholders
  const cc = CALLING[country] || '';
  let intl = '';
  if (s.startsWith('+')) intl = d; else if (d.startsWith('00')) intl = d.slice(2);
  if (intl) {
    if (!cc) return '';                                  // unknown country: cannot check, do not show
    if (!intl.startsWith(cc)) return '';                 // a foreign number on this outlet's page
    const rest = intl.slice(cc.length).replace(/^0/, '');
    if (rest.length < 6) return '';
    return '+' + cc + ' ' + rest + (wa ? ' (WhatsApp)' : '');
  }
  if (!cc) return '';
  if (cc === '1') { if (d.length === 11 && d.startsWith('1')) d = d.slice(1); return d.length === 10 ? '+1 ' + d + (wa ? ' (WhatsApp)' : '') : ''; }
  if (d.startsWith(cc) && d.length >= cc.length + 7) return '+' + cc + ' ' + d.slice(cc.length).replace(/^0/, '') + (wa ? ' (WhatsApp)' : '');
  const nat = d.replace(/^0/, '');
  if (nat.length < 6 || nat.length > 12) return '';
  return '+' + cc + ' ' + nat + (wa ? ' (WhatsApp)' : '');
}
