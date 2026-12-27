import { nowFor } from '../clock.js';
import { fail, positiveId } from '../errors.js';
import { sendDownload, sendError, sendStaticFile } from '../http.js';
import { cleanText, isValidIsoDate } from '../validators.js';
import { attachmentFile, deleteAttachment, prepareAttachment, receiptsDir, saveAttachment } from '../services/attachments.js';
import {
  applyBulk, createEntry, entryDetail, findEntry, loadTransactionExtras, parseEntry, previewBulk, restoreEntry, sharePreview, splitEntry, undoSplit,
  updateEntry, voidEntry
} from '../services/entries.js';
import { entriesCsv, statementCsv } from '../services/exports.js';
import { parseFilters, resolveDates } from '../services/filters.js';
import { MAX_IMPORT_BYTES, commitImport, listImports, readImport, reviseImport, stageImport, undoImport } from '../services/imports.js';
import { ledgerQuery, listLedger } from '../services/ledger.js';
import { expenseStructure, outlook, overview, report } from '../services/reports.js';
import { findOwned } from '../services/operations.js';
import { entryLinks } from '../services/sources.js';
import { ownerRoutes } from './ownerRoutes.js';

const REPORT_FILTERS = ['preset', 'from', 'to', 'account', 'label', 'category', 'cat', 'group', 'grouping', 'kind', 'source'];

/** Report filters are the ledger's own, so a total and the list it opens always agree. */
function reportFilters(db, owner, query) {
  const raw = {};
  for (const key of REPORT_FILTERS) if (query.get(key)) raw[key] = query.get(key);
  // Names used before the ledger existed
  if (query.get('account_id')) raw.account = query.get('account_id');
  if (query.get('label_id')) raw.label = query.get('label_id');
  return parseFilters(db, owner, 'ledger', raw);
}

const DOUBLE_SAVE_MS = 10000;

/** Two saves with different keys but the same content seconds apart are usually a double tap. */
function looksLikeDoubleSave(db, owner, v) {
  const cutoff = new Date(nowFor(db).getTime() - DOUBLE_SAVE_MS).toISOString();
  return db.prepare(`
    SELECT id FROM transactions
    WHERE owner_id = ? AND is_void = 0 AND tx_type = ? AND amount_php = ? AND category = ? AND account_id = ? AND tx_date = ? AND description = ? AND created_at >= ?
  `).get(owner, v.tx_type, v.amount_php, v.category, v.account_id, v.tx_date, v.description, cutoff);
}

const sendCsv = (ctx, { text, file }) => sendDownload(ctx.res, { body: text, type: 'text/csv; charset=utf-8', name: file });

export function registerFinanceRoutes(router) {
  const route = ownerRoutes(router, '/api/owner/finances');

  // Overview and reports
  // `account` limits a page of figures to one account
  const oneAccount = (db, owner, query) => (query.get('account') ? findOwned(db, 'accounts', owner, positiveId(query.get('account')), 'account').id : null);
  route('GET', '/summary', ({ db, owner, today, query }) => overview(db, owner, today, oneAccount(db, owner, query)));
  route('GET', '/breakdown', ({ db, owner, query }) => {
    const month = cleanText(query.get('month'), 7);
    if (!isValidIsoDate(`${month}-01`)) fail('Month must look like 2026-05.');
    const account = oneAccount(db, owner, query);
    return { month, ...expenseStructure(db, owner, account ? { account: [account] } : {}, { from: `${month}-01`, to: `${month}-31` }) };
  });
  route('GET', '/report', ({ db, owner, today, query }) => {
    const filters = reportFilters(db, owner, query);
    return {
      ...report(db, owner, { filters, dates: resolveDates(filters, today), today }),
      filters,
      outlook: outlook(db, owner, today, filters.account || null)
    };
  });

  // Ledger
  route('GET', '/ledger', ({ db, owner, today, query }) => listLedger(db, owner, { ...ledgerQuery(db, owner, query), today }));

  // Entries. The whole-list form is kept for existing clients; screens use the paged ledger.
  route('GET', '/transactions', ({ db, owner, query }) => {
    const rows = db.prepare(`
      SELECT t.*, g.group_name, acc.name AS account_name
      FROM transactions t LEFT JOIN cat_groups g ON g.id = t.group_id LEFT JOIN accounts acc ON acc.id = t.account_id
      WHERE t.owner_id = ? ${query.get('include_void') === '1' ? '' : 'AND t.is_void = 0'}
      ORDER BY t.tx_date DESC, t.tx_time DESC, t.id DESC
    `).all(owner);
    return {
      transactions: rows.map((r) => {
        const links = entryLinks(db, r.id);
        return {
          ...r, source: links.source, linked_payment_id: links.payment_id, is_reservation_linked: Boolean(links.payment_id || links.refund_id),
          ...loadTransactionExtras(db, r.id, r.split_parent_id ?? r.id)
        };
      })
    };
  });
  route('POST', '/transactions', ({ db, owner, today, body }) => {
    const parsed = parseEntry(db, owner, body, { today });
    if (!body.allow_duplicate && looksLikeDoubleSave(db, owner, parsed.value)) {
      fail('The same entry was recorded less than 10 seconds ago.', 409, 'LIKELY_DUPLICATE');
    }
    return { transaction: entryDetail(db, owner, createEntry(db, owner, parsed)) };
  });
  route('GET', '/share-preview', ({ db, owner, today, query }) => sharePreview(db, owner, Object.fromEntries(query), today));

  // Named paths come before the ones with an id
  route('POST', '/transactions/bulk/preview', ({ db, owner, body }) => {
    if (!['void', 'label'].includes(body.action)) fail('Choose what to do with the selected entries.');
    return previewBulk(db, owner, body.action, body.items);
  }, { status: 200, keyRequired: false });
  route('POST', '/transactions/bulk/void', ({ db, owner, body }) => applyBulk(db, owner, 'void', body), { status: 200 });
  route('POST', '/transactions/bulk/label', ({ db, owner, body }) => applyBulk(db, owner, 'label', body), { status: 200 });

  route('GET', '/transactions/:id', ({ db, owner, id }) => ({ transaction: entryDetail(db, owner, id) }));
  route('PATCH', '/transactions/:id', ({ db, owner, id, body, today }) => ({ transaction: updateEntry(db, owner, id, body, today) }));
  route('DELETE', '/transactions/:id', ({ db, owner, id, body }) => {
    voidEntry(db, owner, id, body);
    return { ok: true, row_version: findEntry(db, owner, id).row_version };
  });
  route('POST', '/transactions/:id/restore', ({ db, owner, id, body }) => ({ transaction: restoreEntry(db, owner, id, body) }), { status: 200 });
  route('POST', '/transactions/:id/split', ({ db, owner, id, body, today }) => splitEntry(db, owner, id, body, today));
  route('POST', '/transactions/:id/undo-split', ({ db, owner, id, body }) => ({ transaction: undoSplit(db, owner, id, body) }), { status: 200 });

  // Receipts and photos, one image per request
  route('POST', '/transactions/:id/attachments', saveAttachment, { maxBytes: 15 * 1024 * 1024, prepare: prepareAttachment, limit: 'upload' });
  route('GET', '/attachments/:id', ({ db, owner, id, query }) => attachmentFile(db, owner, id, query.get('original') === '1'), {
    respond: (ctx, file) => {
      const headers = { 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline' };
      if (!sendStaticFile(ctx.res, receiptsDir(ctx.uploadsDir), file.name, headers)) sendError(ctx.res, 404, 'The file of this attachment is missing.');
    }
  });
  route('DELETE', '/attachments/:id', deleteAttachment, { keyRequired: false });

  // Exports
  route('GET', '/export/entries', ({ db, owner, today, query }) => {
    const { history, ids, format: _f, ...raw } = Object.fromEntries(query);
    const chosen = ids ? ids.split(',').map((id) => positiveId(id) || fail('The selection is not valid.')) : null;
    if (chosen && chosen.length > 200) fail('Choose up to 200 entries at a time.');
    const filters = parseFilters(db, owner, 'ledger', raw, { allowText: true });
    return { ...entriesCsv(db, owner, { filters, today, history: history === '1', ids: chosen }), file: `furvice-entries-${today}.csv` };
  }, { limit: 'export', respond: sendCsv });
  route('GET', '/export/statement', ({ db, owner, today, query }) => {
    const filters = parseFilters(db, owner, 'ledger', { account: query.get('account'), preset: query.get('preset'), from: query.get('from'), to: query.get('to') });
    if (filters.account?.length !== 1) fail('Choose one account for the statement.');
    const { account, text } = statementCsv(db, owner, { accountId: filters.account[0], ...resolveDates(filters, today), today });
    return { text, file: `furvice-statement-${account.name}-${today}.csv` };
  }, { limit: 'export', respond: sendCsv });

  // Imports: read and checked first, recorded only after the owner confirms
  route('GET', '/imports', ({ db, owner }) => listImports(db, owner));
  route('POST', '/imports/preview', ({ db, owner, body, today }) => stageImport(db, owner, body, today), { maxBytes: MAX_IMPORT_BYTES, limit: 'import' });
  route('GET', '/imports/:id', ({ db, owner, id }) => readImport(db, owner, id));
  route('PATCH', '/imports/:id', ({ db, owner, id, body, today }) => reviseImport(db, owner, id, body, today));
  route('POST', '/imports/:id/commit', ({ db, owner, id, body, key, today }) => commitImport(db, owner, id, body, key, today));
  route('POST', '/imports/:id/undo', ({ db, owner, id, body }) => undoImport(db, owner, id, body), { status: 200 });
  route('POST', '/import', () => fail('Imports are now checked before anything is saved. Reload the page and import again.', 410, 'GONE'), { maxBytes: MAX_IMPORT_BYTES, keyRequired: false });

  // What was changed, newest first
  route('GET', '/audit', ({ db, owner, query }) => {
    const where = ['owner_id = ?'];
    const args = [owner];
    if (query.get('entity_type')) {
      where.push('entity_type = ?');
      args.push(cleanText(query.get('entity_type'), 40));
    }
    for (const [name, sql] of [['entity_id', 'entity_id = ?'], ['before', 'id < ?']]) {
      if (!query.get(name)) continue;
      where.push(sql);
      args.push(positiveId(query.get(name)) || fail('That record was not found.', 404));
    }
    const logs = db.prepare(`SELECT * FROM audit_logs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 100`).all(...args);
    // Cat codes are internal, so strip them from entries logged before they were hidden
    const clean = (json) => {
      const value = json ? JSON.parse(json) : null;
      if (!value || typeof value !== 'object') return value;
      const { cat_code: _hidden, ...rest } = value;
      return rest;
    };
    return { audit_logs: logs.map(({ before_json: before, after_json: after, ...log }) => ({ ...log, before: clean(before), after: clean(after) })) };
  });
}
