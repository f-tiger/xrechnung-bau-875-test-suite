// Exact decimal arithmetic on BigInt. No floating point is ever used for money.
// A decimal is { i: BigInt (unscaled integer), s: Number (scale = digits after the point) }.

const DEC_RE = /^([+-])?(\d+)(?:[.,](\d+))?$/;

export function parseDec(input) {
  if (typeof input === 'bigint') return { i: input, s: 0 };
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error(`Not a finite number: ${input}`);
    input = String(input);
  }
  const str = String(input ?? '').trim().replace(/\s+/g, '');
  const m = DEC_RE.exec(str);
  if (!m) throw new Error(`Invalid decimal: "${input}"`);
  const frac = m[3] ?? '';
  let i = BigInt(m[2] + frac);
  if (m[1] === '-') i = -i;
  return { i, s: frac.length };
}

function pow10(n) {
  return 10n ** BigInt(n);
}

export function rescale(d, s) {
  if (s >= d.s) return { i: d.i * pow10(s - d.s), s };
  return roundHalfUp(d, s);
}

// Commercial rounding (kaufmännisch): half away from zero.
export function roundHalfUp(d, s) {
  if (s >= d.s) return rescale(d, s);
  const div = pow10(d.s - s);
  const neg = d.i < 0n;
  const abs = neg ? -d.i : d.i;
  let q = abs / div;
  const r = abs % div;
  if (r * 2n >= div) q += 1n;
  return { i: neg ? -q : q, s };
}

export function add(a, b) {
  const s = Math.max(a.s, b.s);
  return { i: rescale(a, s).i + rescale(b, s).i, s };
}

export function sub(a, b) {
  return add(a, { i: -b.i, s: b.s });
}

export function mul(a, b) {
  return { i: a.i * b.i, s: a.s + b.s };
}

export function cmp(a, b) {
  const s = Math.max(a.s, b.s);
  const x = rescale(a, s).i;
  const y = rescale(b, s).i;
  return x === y ? 0 : x < y ? -1 : 1;
}

export function isZero(a) {
  return a.i === 0n;
}

export function zero(s = 2) {
  return { i: 0n, s };
}

// Money helpers: cents as BigInt.
export function toCents(input) {
  return roundHalfUp(parseDec(input), 2).i;
}

export function mulToCents(a, b) {
  return roundHalfUp(mul(parseDec(a), parseDec(b)), 2).i;
}

// cents * percent / 100, rounded half-up to cents. percent is a decimal string such as "19" or "5.5".
export function percentOfCents(cents, percent) {
  const p = parseDec(percent);
  // value in cents = cents * p / 100  => unscaled cents*p.i at scale (p.s + 2), rounded to whole cents
  return roundHalfUp({ i: cents * p.i, s: p.s + 2 }, 0).i;
}

export function fmtCents(cents) {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const str = abs.toString().padStart(3, '0');
  return `${neg ? '-' : ''}${str.slice(0, -2)}.${str.slice(-2)}`;
}

export function fmtDec(d, minScale = 0) {
  const s = Math.max(d.s, minScale);
  const v = rescale(d, s);
  const neg = v.i < 0n;
  const abs = neg ? -v.i : v.i;
  if (s === 0) return `${neg ? '-' : ''}${abs}`;
  const str = abs.toString().padStart(s + 1, '0');
  return `${neg ? '-' : ''}${str.slice(0, -s)}.${str.slice(-s)}`;
}

// Strip insignificant trailing zeros (keeps at least minScale digits).
export function normDec(input, minScale = 0) {
  const d = parseDec(input);
  let { i, s } = d;
  while (s > minScale && i % 10n === 0n) {
    i /= 10n;
    s -= 1;
  }
  return fmtDec({ i, s });
}

// German display: 1.234,56
export function fmtCentsDE(cents) {
  const [int, frac] = fmtCents(cents).split('.');
  const neg = int.startsWith('-');
  const digits = neg ? int.slice(1) : int;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${neg ? '-' : ''}${grouped},${frac}`;
}
