import { apiFetch, esc, formatDate, formatInstant, formatPhp, plural } from '../../api.js';
import { act, openForm, saver, selectField } from '../../forms.js';
import { askConfirm, redraw, showProblem, toast } from '../../layers.js';
import { EXPENSE_CATEGORIES, FINANCES, INCOME_CATEGORIES, categoryName, categoryOptions, renderFinanceTabs, showCurrentTab } from '../../money.js';
import { backLink } from './page.js';

const MAX_BYTES = 5 * 1024 * 1024;
const PAGE = 100;
const COLUMNS = [
  ['tx_date', 'Date', true], ['tx_type', 'Type', true], ['category', 'Category', true], ['amount_php', 'Amount', true], ['account', 'Account', true],
  ['tx_time', 'Time'], ['payee', 'Payee'], ['place', 'Place'], ['description', 'Description'], ['labels', 'Labels'], ['cats', 'Cats (shown only)'], ['status', 'Status']
];
const DUPLICATE_WORDS = { exact: 'Same entry', similar: 'Same amount, account and date', reservation: 'Same amount as a reservation payment', file: 'Same as an earlier row' };
const SHOW = [['all', 'All Rows'], ['problem', 'With Problems'], ['duplicate', 'Possible Duplicates'], ['import', 'To Import'], ['skip', 'Skipped']];

/** Reads a CSV, shows what would be recorded, and records it only after the owner confirms. */
export async function renderImports({ root, isStale }) {
  let batch = null;
  let show = 'all';
  let shown = PAGE;
  let lookups = null;

  const frame = (html) => redraw(root, `
    <div class="container finances money-page">
      ${renderFinanceTabs()}
      ${backLink('/owner/finances/ledger', 'Ledger')}
      <header class="page-head"><h1>Import Entries</h1><p class="muted">From a CSV file, up to 2,000 rows and 5 MB. Nothing is recorded until you confirm.</p></header>
      ${html}
    </div>`);
  const $ = (selector) => root.querySelector(selector);

  // ---------- Choosing a file, and earlier imports ----------

  async function drawStart() {
    const { imports } = await apiFetch(`${FINANCES}/imports`);
    if (isStale()) return;
    const waiting = imports.filter((i) => i.status === 'Staged');
    const done = imports.filter((i) => i.status !== 'Staged');
    frame(`
      <form data-upload>
        <div class="field"><label for="csv-file">CSV File</label>
          <span class="field-hint" id="csv-hint">With a heading row. It needs a date, type, category, amount and account. This brings in entries only; it is not a way to restore a backup.</span>
          <input type="file" id="csv-file" accept=".csv,text/csv" required aria-describedby="csv-hint" /></div>
        <button type="submit" class="btn btn-primary">Check File</button>
      </form>
      ${waiting.length === 0 ? '' : `<section class="finance-section"><h2>Not Finished</h2><ul class="ruled-list">${waiting.map((i) => `
        <li class="ruled-row"><div class="ruled-main"><strong>${esc(i.file_name || 'File')}</strong><span class="ruled-note">Checked ${esc(formatInstant(i.created_at))}. Kept for 7 days.</span></div><button type="button" class="btn btn-outline btn-sm" data-continue="${i.id}">Continue</button></li>`).join('')}</ul></section>`}
      ${done.length === 0 ? '' : `<section class="finance-section"><h2>Earlier Imports</h2><ul class="ruled-list">${done.map((i) => `
        <li class="ruled-row"><div class="ruled-main"><strong>${esc(i.file_name || 'File')}</strong><span class="ruled-note">${plural(i.imported, 'entry', 'entries')} recorded ${esc(formatInstant(i.committed_at))}${i.undone_at ? `. Undone ${esc(formatInstant(i.undone_at))}` : ''}</span></div>
          ${i.status === 'Committed' ? `<button type="button" class="btn btn-quiet btn-sm" data-undo="${i.id}">Undo Import</button>` : ''}</li>`).join('')}</ul></section>`}`);
    showCurrentTab(root);

    $('[data-upload]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const [file] = $('#csv-file').files;
      const button = $('[data-upload] button');
      if (!file) return;
      if (file.size > MAX_BYTES) {
        await showProblem({ title: 'File Too Large', message: `${file.name} is larger than 5 MB. Split it into smaller files.` });
        return;
      }
      button.disabled = true;
      button.textContent = 'Checking...';
      try {
        ({ batch } = await apiFetch(`${FINANCES}/imports/preview`, { method: 'POST', body: { csv: await file.text(), file_name: file.name } }));
        await drawBatch();
      } catch (err) {
        button.disabled = false;
        button.textContent = 'Check File';
        await showProblem({ title: 'File Not Read', message: err.message });
      }
    });
    root.querySelectorAll('[data-continue]').forEach((b) => b.addEventListener('click', () => open(b.dataset.continue)));
    root.querySelectorAll('[data-undo]').forEach((b) => b.addEventListener('click', () => {
      const item = imports.find((i) => i.id === Number(b.dataset.undo));
      act({
        url: `${FINANCES}/imports/${item.id}/undo`, record: item, message: (r) => `${plural(r.voided, 'entry', 'entries')} voided.`, done: drawStart,
        confirm: { title: 'Undo this import?', message: `The ${plural(item.imported, 'entry', 'entries')} it recorded become void. If any was edited, split or matched since, nothing is changed.`, confirmLabel: 'Undo Import', danger: true }
      });
    }));
  }

  async function open(id) {
    try {
      ({ batch } = await apiFetch(`${FINANCES}/imports/${id}`));
      await drawBatch();
    } catch (err) {
      await showProblem({ title: 'Could Not Open', message: err.message });
    }
  }

  // ---------- The preview ----------

  /** Sends changed choices. The server checks every row again and answers with the new preview. */
  async function revise(body) {
    root.querySelectorAll('button, select, input').forEach((el) => { el.disabled = true; });
    try {
      ({ batch } = await saver({ record: batch }).save(`${FINANCES}/imports/${batch.id}`, { method: 'PATCH', body }));
    } catch (err) {
      await showProblem({ title: 'Not Changed', message: err.message });
      if (err.code === 'STALE_RECORD') ({ batch } = await apiFetch(`${FINANCES}/imports/${batch.id}`));
    }
    await drawBatch();
  }

  const matches = {
    all: () => true, problem: (r) => r.state === 'Invalid' && r.decision === 'Import', duplicate: (r) => r.duplicates.length > 0,
    import: (r) => r.decision === 'Import' && r.state === 'Valid', skip: (r) => r.decision === 'Skip'
  };

  const mappingRow = (kind, text, options) => `
    <li class="ruled-row"><label class="ruled-main" for="m-${kind}-${esc(text)}">"${esc(text || 'empty')}"</label>
      <select id="m-${kind}-${esc(text)}" data-map="${kind}" data-text="${esc(text)}"><option value="">Choose</option>${options.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('')}</select></li>`;

  function assignmentText(a) {
    if (!a || a.grouping_mode === 'Unassigned') return 'Unassigned';
    if (a.grouping_mode === 'One Cat') return lookups.cats.find((c) => c.id === a.cat_id)?.name || 'One cat';
    if (a.grouping_mode === 'Group of Cats') return lookups.groups.find((g) => g.id === a.group_id)?.group_name || 'Group';
    return 'All cats at home';
  }

  const rowHtml = (r) => {
    const e = r.entry;
    const isExpense = e?.tx_type === 'Expense';
    const raw = Object.values(r.raw).filter(Boolean).join(' | ');
    const duplicates = r.duplicates.map((d) => (d.kind === 'file' ? `${DUPLICATE_WORDS.file} (${d.row_index})`
      : `${DUPLICATE_WORDS[d.kind]}: <a href="/owner/finances/ledger/entry/${d.transaction_id}" target="_blank" rel="noopener">${esc(categoryName(d.category))}, ${formatDate(d.tx_date)}</a>${d.reservation_id ? ` <a href="/owner/reservations/${d.reservation_id}" target="_blank" rel="noopener">Open reservation</a>` : ''}`));
    return `
      <li class="import-row ${r.decision === 'Skip' ? 'is-quiet' : ''}">
        <span class="import-number muted tabular">Row ${r.row_index}</span>
        <div class="ruled-main">
          ${e ? `<strong>${esc(categoryName(e.category))}</strong><span class="ruled-note">${formatDate(e.tx_date)}, ${esc(lookups.accounts.find((a) => a.id === e.account_id)?.name || '')}${e.description ? `, ${esc(e.description)}` : ''}${e.payee ? `, ${esc(e.payee)}` : ''}${isExpense ? `. Shared: ${esc(assignmentText(r.assignment))}` : ''}</span>`
            : `<span class="import-raw">${esc(raw)}</span>`}
          ${r.errors.map((m) => `<span class="negative small">${esc(m)}</span>`).join('')}
          ${duplicates.length > 0 ? `<span class="import-duplicate small">Possible duplicate. ${duplicates.join('; ')}</span>` : ''}
          ${r.warnings.map((m) => `<span class="muted small">${esc(m)}</span>`).join('')}
          ${r.reason && r.decision === 'Import' ? `<span class="muted small">Imported anyway: ${esc(r.reason)}</span>` : ''}
        </div>
        <strong class="tabular">${e ? `${e.tx_type === 'Income' ? '+' : '-'}${esc(formatPhp(e.amount_php))}` : ''}</strong>
        <span class="tx-actions">
          <span class="status-word">${r.decision === 'Skip' ? 'Skip' : r.state === 'Invalid' ? 'Problem' : 'Import'}</span>
          <button type="button" class="btn btn-quiet btn-sm" data-flip="${r.row_index}">${r.decision === 'Skip' ? (r.duplicates.length > 0 ? 'Import Anyway' : 'Import') : 'Skip'}</button>
          ${isExpense ? `<button type="button" class="btn btn-quiet btn-sm" data-assign="${r.row_index}">Choose Cats</button>` : ''}
        </span>
      </li>`;
  };

  async function drawBatch() {
    if (!lookups) {
      const [{ accounts }, { cats }, { groups }] = await Promise.all([apiFetch(`${FINANCES}/accounts`), apiFetch('/api/owner/cats'), apiFetch('/api/owner/groups')]);
      lookups = { accounts, cats, groups };
    }
    if (isStale()) return;
    const { summary: s, needs, mapping } = batch;
    const needOptions = {
      types: [['Income', 'Income'], ['Expense', 'Expense']],
      categories: categoryOptions([...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES]),
      accounts: lookups.accounts.filter((a) => !a.is_archived).map((a) => [a.id, a.name]),
      labels: [['create', 'Create this label'], ['ignore', 'Leave it out']]
    };
    const missing = Object.entries(needs).filter(([, list]) => list.length > 0);
    const rows = batch.rows.filter(matches[show]);
    const missingColumns = COLUMNS.filter(([key, , required]) => required && !mapping.columns[key]);
    const headings = { types: 'Income or Expense?', categories: 'Categories', accounts: 'Accounts', labels: 'New Labels' };

    frame(`
      <h2>${esc(batch.file_name || 'File')}</h2>
      <details class="import-columns" id="import-columns" ${missingColumns.length > 0 ? 'open' : ''}>
        <summary>Columns and Date Format${missingColumns.length > 0 ? `: choose ${esc(missingColumns.map(([, label]) => label).join(', '))}` : ''}</summary>
        <form data-columns>
          <div class="form-grid">
            ${COLUMNS.map(([key, label, required]) => selectField(key, `${label}${required ? '' : ' (optional)'}`, [['', required ? 'Choose a column' : 'Not in the file'], ...batch.headers.map((h) => [h, h])], mapping.columns[key] || '')).join('')}
            ${selectField('date_format', 'Dates Are Written As', batch.date_formats.map((f) => [f, f]), mapping.date_format)}
          </div>
          <button type="submit" class="btn btn-outline btn-sm">Use These Columns</button>
        </form>
      </details>
      ${missing.length === 0 ? '' : `
        <form class="import-needs" data-needs><h3>Match What Is in the File</h3>
          <p class="muted">Furvice does not guess. Each answer counts for every row with the same text.</p>
          ${missing.map(([kind, list]) => `<h4>${headings[kind]}</h4><ul class="ruled-list">${list.map((text) => mappingRow(kind, text, needOptions[kind])).join('')}</ul>`).join('')}
          <button type="submit" class="btn btn-primary btn-sm">Apply</button>
        </form>`}
      <p class="import-summary" role="status"><strong>${plural(s.to_import, 'row')} to import</strong>: ${esc(formatPhp(s.income_php))} income, ${esc(formatPhp(s.expense_php))} expenses.
        ${s.skipped > 0 ? `${s.skipped} skipped. ` : ''}${s.duplicates > 0 ? `${plural(s.duplicates, 'possible duplicate')}. ` : ''}${s.invalid > 0 ? `<span class="negative">${s.invalid} with problems.</span>` : ''}</p>
      <div class="chip-group" role="group" aria-label="Rows shown">${SHOW.map(([key, label]) => `<button type="button" class="chip ${show === key ? 'active' : ''}" data-show="${key}" aria-pressed="${show === key}">${label} (${batch.rows.filter(matches[key]).length})</button>`).join('')}</div>
      <ul class="ruled-list import-rows">${rows.slice(0, shown).map(rowHtml).join('') || '<li class="muted">No rows here.</li>'}</ul>
      ${rows.length > shown ? `<div class="more-row"><button type="button" class="btn btn-outline" data-more-rows>Show More</button><span class="muted small">${shown} of ${rows.length} shown</span></div>` : ''}
      <div class="layer-buttons sticky-save">
        <button type="button" class="btn btn-primary" data-commit ${s.to_import === 0 || s.invalid > 0 ? 'disabled' : ''}>Import ${plural(s.to_import, 'Entry', 'Entries')}</button>
        ${s.invalid > 0 ? '<button type="button" class="btn btn-outline" data-skip-invalid>Skip Rows With Problems</button>' : ''}
        <button type="button" class="btn btn-quiet" data-leave>Back</button>
      </div>`);
    showCurrentTab(root);

    $('[data-columns]').addEventListener('submit', (e) => {
      e.preventDefault();
      const data = new FormData(e.target);
      revise({ mapping: { ...mapping, date_format: data.get('date_format'), columns: Object.fromEntries(COLUMNS.map(([key]) => [key, data.get(key)])) } });
    });
    $('[data-needs]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const next = { ...mapping };
      e.target.querySelectorAll('[data-map]').forEach((select) => {
        if (select.value) next[select.dataset.map] = [...next[select.dataset.map].filter(([text]) => text !== select.dataset.text.toLowerCase()), [select.dataset.text, select.value]];
      });
      revise({ mapping: next });
    });
    root.querySelectorAll('[data-show]').forEach((b) => b.addEventListener('click', () => {
      show = b.dataset.show;
      shown = PAGE;
      drawBatch();
    }));
    $('[data-more-rows]')?.addEventListener('click', () => {
      shown += PAGE;
      drawBatch();
    });
    const rowOf = (el, name) => batch.rows.find((r) => r.row_index === Number(el.getAttribute(`data-${name}`)));
    root.querySelectorAll('[data-flip]').forEach((b) => b.addEventListener('click', async () => {
      const row = rowOf(b, 'flip');
      if (row.decision === 'Import') revise({ rows: [{ row_index: row.row_index, decision: 'Skip' }] });
      else {
        const reason = row.duplicates.length === 0 ? 'yes' : await askConfirm({
          title: 'Import it anyway?', message: 'It may already be recorded. Two equal purchases can both be real, so say why this one is.', confirmLabel: 'Import Anyway', input: { label: 'Reason', required: true }
        });
        if (reason) revise({ rows: [{ row_index: row.row_index, decision: 'Import', reason: row.duplicates.length === 0 ? '' : reason }] });
      }
    }));
    root.querySelectorAll('[data-assign]').forEach((b) => b.addEventListener('click', () => chooseCats(rowOf(b, 'assign'))));
    $('[data-skip-invalid]')?.addEventListener('click', () => revise({ rows: batch.rows.filter(matches.problem).map((r) => ({ row_index: r.row_index, decision: 'Skip' })) }));
    $('[data-leave]').addEventListener('click', () => {
      batch = null;
      drawStart();
    });
    $('[data-commit]').addEventListener('click', commit);
  }

  function chooseCats(row) {
    const a = row.assignment;
    const value = !a ? 'Unassigned' : a.grouping_mode === 'One Cat' ? `cat:${a.cat_id}` : a.grouping_mode === 'Group of Cats' ? `group:${a.group_id}` : a.grouping_mode;
    openForm({
      title: `Cats for Row ${row.row_index}`,
      submitLabel: 'Use for This Row',
      fields: `
        ${row.raw[batch.mapping.columns.cats] ? `<p>The file says: ${esc(row.raw[batch.mapping.columns.cats])}</p>` : ''}
        ${selectField('sharing', 'Shared Between', [['Unassigned', 'Unassigned'], ['All Cats', 'All cats at home'],
          ...lookups.groups.filter((g) => g.cats.length > 0).map((g) => [`group:${g.id}`, `Group: ${g.group_name}`]), ...lookups.cats.filter((c) => !c.is_archived).map((c) => [`cat:${c.id}`, `Cat: ${c.name}`])], value)}`,
      onSubmit: async (data) => {
        const [kind, id] = data.get('sharing').split(':');
        const assignment = kind === 'cat' ? { grouping_mode: 'One Cat', cat_id: Number(id) } : kind === 'group' ? { grouping_mode: 'Group of Cats', group_id: Number(id) } : { grouping_mode: kind };
        revise({ rows: [{ row_index: row.row_index, assignment }] });
      }
    });
  }

  async function commit() {
    const { summary: s } = batch;
    const ok = await askConfirm({
      title: `Import ${plural(s.to_import, 'entry', 'entries')}?`,
      message: `${formatPhp(s.income_php)} income and ${formatPhp(s.expense_php)} expenses are recorded together, or not at all. ${s.skipped > 0 ? `${plural(s.skipped, 'row')} will be left out. ` : ''}You can undo the import later, as long as its entries are unchanged.`,
      confirmLabel: 'Import'
    });
    if (!ok) return;
    try {
      const result = await saver({ record: batch, onChecking: () => toast('Checking save status...') }).save(`${FINANCES}/imports/${batch.id}/commit`);
      batch = null;
      toast(`${plural(result.imported, 'entry', 'entries')} imported.`);
      await drawStart();
    } catch (err) {
      await showProblem({ title: 'Nothing Was Imported', message: err.message });
      if (err.status === 409) revise({});
    }
  }

  await drawStart();
}
