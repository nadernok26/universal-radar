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
