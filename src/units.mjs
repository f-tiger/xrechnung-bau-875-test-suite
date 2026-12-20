// GAEB quantity units (QU) -> UN/ECE Recommendation 20 unit codes (BT-130).
// Only unambiguous mappings are listed. Unknown units are reported, never guessed.

const MAP = new Map(
  Object.entries({
    m: 'MTR',
    lfm: 'MTR',
    lfdm: 'MTR',
    'lfd.m': 'MTR',
    'lfd. m': 'MTR',
    m2: 'MTK',
    'm²': 'MTK',
    qm: 'MTK',
    m3: 'MTQ',
    'm³': 'MTQ',
    cbm: 'MTQ',
    mm: 'MMT',
    cm: 'CMT',
    km: 'KMT',
    st: 'H87',
    stk: 'H87',
    'stk.': 'H87',
    'st.': 'H87',
    stck: 'H87',
    stück: 'H87',
    t: 'TNE',
    kg: 'KGM',
    g: 'GRM',
    l: 'LTR',
    ltr: 'LTR',
    h: 'HUR',
    std: 'HUR',
    'std.': 'HUR',
    stunde: 'HUR',
    min: 'MIN',
    d: 'DAY',
    tag: 'DAY',
    tage: 'DAY',
    at: 'DAY',
    wo: 'WEE',
    woche: 'WEE',
    mon: 'MON',
    monat: 'MON',
    psch: 'LS',
    'psch.': 'LS',
    pschl: 'LS',
    pauschal: 'LS',
    pausch: 'LS',
    'pausch.': 'LS',
    ls: 'LS',
    kwh: 'KWH',
    kw: 'KWT',
    satz: 'SET',
    set: 'SET',
  }),
);

export function mapUnit(qu, overrides = {}) {
  const raw = String(qu ?? '').trim();
  if (Object.prototype.hasOwnProperty.call(overrides, raw)) return overrides[raw];
  const key = raw.toLowerCase();
  return MAP.get(key) ?? null;
}
