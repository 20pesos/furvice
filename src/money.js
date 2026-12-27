// All money arithmetic happens in whole centavos. Older tables keep their amounts in PHP
// (REAL columns ending in _php); values are converted here on the way in and on the way out.
// New tables store *_centavos INTEGER columns instead.

const MAX_CENTAVOS = 1e14; // just under one trillion pesos, well inside Number.isSafeInteger
const DECIMAL_TEXT = /^-?\d{1,13}(\.\d{1,2})?$/;

/**
 * Reads an amount typed by a person or sent by a client. Returns whole centavos, or NaN.
 *  - Text must be a plain decimal such as "1250" or "1250.50": no exponents, currency signs,
 *    thousands separators or third decimal.
 *  - Numbers stay supported for existing API clients. They are matched to the nearest centavo,
 *    and refused when they really have more than two decimals (1.005 is refused, 0.1 + 0.2 is not).
 */
export function parseCentavos(raw) {
  let cents = NaN;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!DECIMAL_TEXT.test(text)) return NaN;
    const negative = text.startsWith('-');
    const [whole, fraction = ''] = text.replace('-', '').split('.');
    cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (negative) cents = -cents;
  } else if (typeof raw === 'number' && Number.isFinite(raw)) {
    const scaled = raw * 100;
    const nearest = Math.round(scaled);
    if (Math.abs(scaled - nearest) > Math.max(1e-6, Math.abs(scaled) * 1e-12)) return NaN;
    cents = nearest;
  }
  if (!Number.isSafeInteger(cents) || Math.abs(cents) >= MAX_CENTAVOS) return NaN;
  return cents === 0 ? 0 : cents; // never -0
}

/** Centavos of an amount already stored in a _php column. */
export const toCentavos = (php) => Math.round(Number(php || 0) * 100);

/** Centavos back to the PHP number used by _php columns and API fields. */
export const toPhp = (centavos) => (centavos === null || centavos === undefined ? null : centavos / 100);

/** SQL that reads a _php column as whole centavos, so SUM() adds integers and never drifts. */
export const sqlCentavos = (column) => `CAST(ROUND(${column} * 100) AS INTEGER)`;

export const sum = (list, pick = (x) => x) => list.reduce((total, item) => total + pick(item), 0);

/** One final round-half-up, for averages and projections only. */
export const roundHalfUp = (value) => Math.floor(value + 0.5);

/**
 * Splits an amount between `count` shares that add up to it exactly. The first shares get the
 * leftover centavos, so 100.00 between three is 33.34, 33.33, 33.33.
 */
export function splitCentavos(total, count) {
  if (!Number.isInteger(count) || count <= 0) throw new Error('Count must be a positive integer');
  if (!Number.isSafeInteger(total) || total < 0) throw new Error('Only a positive amount can be split');
  const base = Math.floor(total / count);
  const extra = total - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

/** For messages: 123450 -> "₱1,234.50" */
export function formatCentavos(centavos) {
  const text = (Math.abs(centavos) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${centavos < 0 ? '-' : ''}₱${text}`;
}
