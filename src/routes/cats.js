import { sendDownload, sendJson } from '../http.js';
import * as cats from '../services/cats.js';
import { catCosts } from '../services/reports.js';
import { costDates } from './groups.js';
import { ownerRoutes } from './ownerRoutes.js';

function escapeHtml(str) {
  return String(str || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

const sheetPage = (sheet) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(sheet.name)} — ${escapeHtml(sheet.cattery_name)} Record Sheet</title>
<style>
  body { font-family: system-ui, sans-serif; color: #141413; background: #FAF9F6; margin: 40px auto; max-width: 720px; padding: 0 24px; line-height: 1.6; }
  h1 { font-family: Georgia, serif; margin-bottom: 4px; }
  .meta { color: #57534E; font-size: 14px; margin-bottom: 24px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
  th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid #E7E5E4; vertical-align: top; }
  th { width: 34%; color: #57534E; font-weight: 600; }
  @media print { body { background: #FFFFFF; margin: 20px; } }
</style>
</head>
<body>
  <h1>${escapeHtml(sheet.name)}</h1>
  <p class="meta">${escapeHtml(sheet.cattery_name)} — Managed by ${escapeHtml(sheet.owner)} | Exported ${escapeHtml(sheet.exported_on)} (Prices Excluded)</p>
  <table>
    <tr><th>Breed</th><td>${escapeHtml(sheet.breed || '—')}</td></tr>
    <tr><th>Color / Sex</th><td>${escapeHtml(sheet.color || '—')} / ${escapeHtml(sheet.sex || '—')}</td></tr>
    <tr><th>Birth Date / Age</th><td>${escapeHtml(sheet.birth_date)} (${escapeHtml(sheet.age_label)})</td></tr>
    <tr><th>Parents</th><td>Dam: ${escapeHtml(sheet.mother)} | Sire: ${escapeHtml(sheet.father)}</td></tr>
    <tr><th>Pedigree</th><td>${escapeHtml(sheet.pedigree_info || '—')}</td></tr>
    <tr><th>Personality</th><td>${escapeHtml(sheet.personality || '—')}</td></tr>
    <tr><th>Diet</th><td>${escapeHtml(sheet.diet || '—')}</td></tr>
    <tr><th>Vaccination</th><td>${escapeHtml(sheet.vaccination_summary || '—')}</td></tr>
    <tr><th>Deworming</th><td>${escapeHtml(sheet.deworming_summary || '—')}</td></tr>
    <tr><th>Registration Papers</th><td>${escapeHtml(sheet.registration_papers || '—')}</td></tr>
  </table>
  <h2>Vaccination &amp; Deworming History</h2>
  <table>
    <tr><th>Type</th><th>Treatment</th><th>Date</th><th>Next Due</th></tr>
    ${sheet.health_schedule.map((h) => `<tr><td>${escapeHtml(h.log_type)}</td><td>${escapeHtml(h.title)}</td><td>${escapeHtml(h.administered_date)}</td><td>${escapeHtml(h.next_due_date || '—')}</td></tr>`).join('') || '<tr><td colspan="4">No logged entries yet.</td></tr>'}
  </table>
</body>
</html>`;

export function registerCatRoutes(router) {
  const route = ownerRoutes(router, '/api/owner/cats', { keyRequired: false });
  const ok = { status: 200 };

  route('GET', '', ({ db, user, today }) => ({ cats: cats.listCats(db, user, today), as_of_date: today }));
  route('POST', '', ({ db, user, body, today }) => cats.createCat(db, user, body, today));
  route('GET', '/:id', ({ db, user, id, today }) => cats.catDetail(db, user, id, today));
  route('PATCH', '/:id', ({ db, user, id, body, today }) => cats.updateCat(db, user, id, body, today));
  route('DELETE', '/:id', cats.deleteCat);
  route('POST', '/:id/archive', ({ db, user, id, body, today }) => cats.setArchived(db, user, id, body, true, today), ok);
  route('POST', '/:id/unarchive', ({ db, user, id, body, today }) => cats.setArchived(db, user, id, body, false, today), ok);

  route('POST', '/:id/photo', cats.savePhoto, { status: 200, maxBytes: 8 * 1024 * 1024, prepare: cats.preparePhoto, limit: 'upload' });
  route('DELETE', '/:id/photo', cats.deletePhoto);

  route('GET', '/:id/health', ({ db, owner, id }) => ({ logs: cats.listHealth(db, owner, id) }));
  route('POST', '/:id/health', ({ db, owner, id, body, today }) => cats.addHealth(db, owner, id, body, today));
  route('PATCH', '/:id/health/:logId', ({ db, owner, id, params, body, today }) => cats.updateHealth(db, owner, id, params.logId, body, today));
  route('DELETE', '/:id/health/:logId', ({ db, owner, id, params, body }) => cats.deleteHealth(db, owner, id, params.logId, body));

  // Saved cost shares and buyer payments of this one cat
  route('GET', '/:id/costs', ({ db, owner, id, query, today }) => {
    cats.findCat(db, owner, id);
    return catCosts(db, owner, [id], costDates(db, owner, query, today));
  });

  route('POST', '/:id/share', ({ db, owner, id, body }) => cats.shareCat(db, owner, id, body), ok);
  route('DELETE', '/:id/share', ({ db, owner, id }) => cats.unshareCat(db, owner, id));
  route('GET', '/:id/card-preview', ({ db, owner, id, today }) => cats.previewCard(db, owner, id, today));

  route('GET', '/:id/export', ({ db, owner, id, today }) => cats.exportCat(db, owner, id, today), {
    respond: (ctx, sheet) => {
      if (ctx.query.get('format') !== 'html') return sendJson(ctx.res, 200, { export: sheet });
      // This page carries its own small stylesheet and nothing else
      const headers = { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" };
      return sendDownload(ctx.res, { body: sheetPage(sheet), type: 'text/html; charset=utf-8', headers });
    }
  });
}
