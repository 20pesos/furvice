// Spreadsheet programs run cells that start with these characters as formulas
const FORMULA_START = /^[=+\-@\t\r]/;

export const CSV_COLUMNS = [
  ['Date', 'tx_date'], ['Time', 'tx_time'], ['Type', 'tx_type'], ['Category', 'category'], ['Amount', 'amount_php'],
  ['Account', 'account'], ['Payee', 'payee'], ['Place', 'place'], ['Description', 'description'],
  ['Labels', 'labels'], ['Cats', 'cats']
];
const REQUIRED = ['Date', 'Type', 'Category', 'Amount', 'Account'];

function cell(value) {
  let text = String(value ?? '');
  if (typeof value === 'string' && FORMULA_START.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(rows) {
  return [CSV_COLUMNS.map(([title]) => title), ...rows.map((r) => CSV_COLUMNS.map(([, key]) => r[key]))]
    .map((line) => line.map(cell).join(',')).join('\r\n');
}

function splitCsv(text) {
  const rows = [[]];
  let value = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') value += ch;
      else if (text[i + 1] === '"') { value += '"'; i++; } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { rows.at(-1).push(value); value = ''; } else if (ch === '\n') {
      rows.at(-1).push(value);
      value = '';
      rows.push([]);
    } else if (ch !== '\r') value += ch;
  }
  rows.at(-1).push(value);
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

/** Reads a file with the same columns as an export. Throws a readable message when it cannot. */
export function fromCsv(text) {
  const [head = [], ...lines] = splitCsv(text.replace(/^\uFEFF/, ''));
  const titles = head.map((t) => t.trim().toLowerCase());
  const missing = REQUIRED.filter((t) => !titles.includes(t.toLowerCase()));
  if (missing.length > 0) throw new Error(`The file needs these columns: ${missing.join(', ')}.`);
  return lines.map((line) => {
    const row = {};
    for (const [title, key] of CSV_COLUMNS) {
      const at = titles.indexOf(title.toLowerCase());
      if (at !== -1) row[key] = (line[at] || '').trim().replace(/^'(?=[=+\-@])/, '');
    }
    row.amount_php = Number(row.amount_php.replace(/[₱,\s]/g, ''));
    return row;
  });
}
