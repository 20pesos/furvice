// One place for reading and writing CSV, so what is exported can be imported again unchanged.

// Spreadsheet programs run cells that start with these characters as formulas. Such text gets an
// apostrophe in front, and so does text that already looks like that, so reading it back is exact.
const RISKY = /^'*[=+\-@\t\r]/;
const ESCAPED = /^'(?='*[=+\-@\t\r])/;

export const protectText = (text) => (RISKY.test(text) ? `'${text}` : text);
export const unprotectText = (text) => text.replace(ESCAPED, '');

/** Numbers stay numbers, negative ones included. Only text can be a formula. */
function cell(value) {
  const text = typeof value === 'number' ? value.toFixed(2) : protectText(String(value ?? ''));
  return /[",\n\r]/.test(text) || text !== text.trim() ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Rows of values to CSV text, with the mark that makes spreadsheet programs read it as UTF-8. */
export const toCsv = (rows) => `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;

/** CSV text to rows of cells, following quotes, doubled quotes and line breaks inside quotes. */
export function parseCsv(text) {
  const source = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  let wasQuoted = false;
  const endCell = () => {
    row.push(wasQuoted ? value : value.trim());
    value = '';
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    if (row.some((v) => v.trim() !== '')) rows.push(row);
    row = [];
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch !== '"') value += ch;
      else if (source[i + 1] === '"') {
        value += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"' && value.trim() === '') {
      quoted = true;
      wasQuoted = true;
      value = '';
    } else if (ch === ',') endCell();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      endRow();
    } else value += ch;
  }
  if (quoted) throw new Error('The file ends inside a quoted value. Export it again, or check for a missing quote.');
  endRow();
  return rows;
}
