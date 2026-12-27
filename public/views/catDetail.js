import { apiFetch, esc, formatDate, formatPhp, nearDate, renderPhotoBox, todayLocal } from '../api.js';
import { dateTile } from '../calendar.js';
import { archiveCat, bringBackCat, deleteCat, openCatProfile, openHealthForm } from '../catActions.js';
import { assignColors, renderDonut } from '../charts.js';
import { openEntryPopup } from '../entryPopup.js';
import { PRESETS, putInAddress } from '../filters.js';
import { act, bindChips, renderChips } from '../forms.js';
import { bindChanges, changeSection } from '../history.js';
import { icon } from '../icons.js';
import { redraw, toast } from '../layers.js';
import { categoryColor, categoryName, signedMoney } from '../money.js';
import { renderCatCard } from './catCard.js';
import { backLink, menuButton, moreMenu } from './finances/page.js';
import { openShareCard } from './shareModal.js';

const SECTIONS = [['profile', 'Profile'], ['care', 'Care'], ['reservations', 'Reservations'], ['costs', 'Costs'], ['sharing', 'Sharing']];
const catLink = (c) => `<a href="/owner/cats/${c.id}" data-link="/owner/cats/${c.id}">${esc(c.name)}</a>${c.is_archived ? ' <span class="muted small">archived</span>' : ''}`;

export async function renderCatDetail({ root, navigate, isStale }, id) {
  const wanted = new URLSearchParams(window.location.search).get('section');
  let section = SECTIONS.some(([key]) => key === wanted) ? wanted : 'profile';
  let preset = 'all';
  let data;
  const url = `/api/owner/cats/${id}`;

  // ---------- The sections ----------

  const DRAW = {
    profile(box) {
      const { cat: c, mother, father, children } = data;
      const value = (column, key) => (key && c.unknown_fields.includes(key) ? 'Unknown' : esc(c[column] || ''));
      const parent = (row, label) => (row ? catLink(row) : esc(label || 'Unknown'));
      const facts = [
        ['Breed', value('breed_name', 'breed')], ['Color', value('color', 'color')], ['Sex', value('sex')],
        ['Birth date', `${formatDate(c.birth_date)}, ${esc(c.age_label)}`],
        ['Mother', parent(mother, c.mother_label)], ['Father', parent(father, c.father_label)],
        ...(children.length > 0 ? [['Kittens', children.map(catLink).join(', ')]] : []),
        ['Vaccination', value('vaccination_summary', 'vaccination')], ['Deworming', value('deworming_summary', 'deworming')], ['Diet', value('diet', 'diet')],
        ['Pedigree', value('pedigree_info', 'pedigree')], ['Papers', value('registration_papers', 'papers')],
        ['Going home', c.release_ready ? 'Old enough' : 'Too young']
      ];
      const own = [
        ['Price', c.price_php === null ? 'Not set' : `<span class="tabular">${esc(formatPhp(c.price_php))}</span>`],
        ['Medical notes', esc(c.medical_notes || 'None')],
        ['Groups', data.groups.filter((g) => c.group_ids.includes(g.id)).map((g) => esc(g.group_name)).join(', ') || 'None']
      ];
      const missing = facts.filter(([, text]) => !text).map(([name]) => name.toLowerCase());
      const list = (rows) => `<dl class="info-list">${rows.map(([name, text]) => `<div><dt>${name}</dt><dd>${text}</dd></div>`).join('')}</dl>`;
      box.innerHTML = `
        <div class="cat-profile">
          <div>${renderPhotoBox(c)}</div>
          <div>
            ${c.personality ? `<p>${esc(c.personality)}</p>` : ''}
            ${list(facts.filter(([, text]) => text))}
            ${missing.length > 0 ? `<p class="muted">Not filled in: ${missing.join(', ')}</p>` : ''}
            <h2>Only You See This</h2>
            ${list(own)}
          </div>
        </div>
        <div class="record-actions">
          <button type="button" class="btn btn-primary btn-sm" data-edit>Edit Profile</button>
          ${c.is_archived ? '<button type="button" class="btn btn-outline btn-sm" data-unarchive>Bring Back</button>' : ''}
          ${moreMenu(esc(c.name), `
            <a class="btn btn-quiet btn-sm" href="${url}/export?format=html" target="_blank" rel="noopener">Export Sheet</a>
            ${c.is_archived || c.active_reservation_id ? '' : '<button type="button" class="btn btn-quiet btn-sm" data-archive>Archive Cat</button>'}
            ${data.delete_blockers.length === 0 ? '<button type="button" class="btn btn-danger btn-sm" data-delete>Delete Cat</button>'
              : `<small class="menu-note">Cannot be deleted: has ${esc(data.delete_blockers.join(', ').replace(/, ([^,]*)$/, ' and $1'))}</small>`}`)}
        </div>
        ${changeSection('cat', c.id)}`;
      bindChanges(box);
      const on = (name, handler) => box.querySelector(`[data-${name}]`)?.addEventListener('click', handler);
      on('edit', () => openCatProfile({ cat: c, cats: data.cats, groups: data.groups, onSaved: load }));
      on('archive', () => archiveCat(c, load));
      on('unarchive', () => bringBackCat(c, load));
      on('delete', () => deleteCat(c, (result) => (result ? navigate('/owner/cats') : load())));
    },

    care(box) {
      const { cat, health } = data;
      const today = todayLocal();
      // Only the latest log of the same treatment says what is due next, as in Reminders
      const isLater = (a, b) => a.administered_date > b.administered_date || (a.administered_date === b.administered_date && a.id > b.id);
      const isCurrent = (log) => !health.some((l) => l.log_type === log.log_type && l.title.toLowerCase() === log.title.toLowerCase() && isLater(l, log));
      box.innerHTML = `
        <div class="section-row"><h2>Care History</h2><button type="button" class="btn btn-primary btn-sm" data-add>Add Health Log</button></div>
        ${health.length === 0 ? '<p class="empty-note">No vaccination, deworming or checkup is recorded yet.</p>' : `
          <ul class="ruled-list">${health.map((l) => `
            <li class="ruled-row">${dateTile(l.administered_date)}<div class="ruled-main"><strong>${esc(l.title)}</strong>
              <span class="ruled-note">${esc(l.log_type)}</span>
              ${l.next_due_date ? `<span class="ruled-note ${isCurrent(l) && l.next_due_date < today ? 'negative' : ''}">${isCurrent(l) ? (l.next_due_date < today ? 'Overdue since' : 'Next due') : 'Was next due'} ${esc(isCurrent(l) ? nearDate(l.next_due_date) : formatDate(l.next_due_date))}</span>` : ''}
              ${l.notes ? `<span class="ruled-note">${esc(l.notes)}</span>` : ''}</div>
              ${moreMenu(`${esc(l.title)}, ${formatDate(l.administered_date)}`, `${menuButton('edit', l.id, 'Edit')}${menuButton('delete', l.id, 'Delete', 'btn-danger')}`)}</li>`).join('')}</ul>`}`;
      const find = (raw) => health.find((l) => l.id === Number(raw));
      box.querySelector('[data-add]').addEventListener('click', () => openHealthForm({ cat, reload: load }));
      box.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => openHealthForm({ cat, log: find(b.dataset.edit), reload: load })));
      box.querySelectorAll('[data-delete]').forEach((b) => b.addEventListener('click', () => {
        const log = find(b.dataset.delete);
        act({
          url: `${url}/health/${log.id}`, method: 'DELETE', record: log, message: 'Health log deleted.', done: load,
          confirm: { title: 'Delete this health log?', message: `${log.title}, ${formatDate(log.administered_date)}. It is removed for good, and its reminder with it.`, confirmLabel: 'Delete Log', danger: true }
        });
      }));
    },

    reservations(box) {
      const { cat, reservations } = data;
      const create = `/owner/reservations?new=${cat.id}`;
      box.innerHTML = `
        <div class="section-row"><h2>Reservations</h2>${cat.status === 'Available' && !cat.is_archived ? `<a class="btn btn-primary btn-sm" href="${create}" data-link="${create}">New Reservation</a>` : ''}</div>
        ${reservations.length === 0 ? '<p class="empty-note">Nobody has reserved this cat.</p>' : `
          <ul class="ruled-list">${reservations.map((r) => `
            <li class="ruled-row">${dateTile(r.release_date)}<div class="ruled-main"><a class="row-link" href="/owner/reservations/${r.id}" data-link="/owner/reservations/${r.id}"><strong>${esc(r.buyer_name)}</strong></a>
              <span class="ruled-note">Reserved ${formatDate(r.reserved_at)}</span></div><span class="status-word">${esc(r.status)}</span></li>`).join('')}</ul>`}`;
    },

    async costs(box) {
      const { cat } = data;
      box.innerHTML = `
        <div class="section-row"><h2>Costs</h2><button type="button" class="btn btn-primary btn-sm" data-expense>Record Expense</button></div>
        <div class="chip-group">${renderChips('preset', PRESETS.filter(([key]) => ['all', 'month', 'last30', 'year'].includes(key)).map(([value, label]) => ({ value, label })), [preset])}</div>
        <div data-costs><p class="muted" role="status">Loading...</p></div>`;
      bindChips(box, 'preset', { onChange: ([value]) => { preset = value; draw(); } });
      box.querySelector('[data-expense]').addEventListener('click', () => openEntryPopup({
        context: { cat },
        onSaved: (message) => {
          if (message) toast(message);
          return load();
        }
      }));
      const target = box.querySelector('[data-costs]');
      const chosen = preset;
      let costs;
      try {
        costs = await apiFetch(`${url}/costs?preset=${chosen}`);
      } catch (err) {
        target.innerHTML = `<p class="notice notice-error" role="alert">${esc(err.message)}</p>`;
        return;
      }
      if (!target.isConnected || chosen !== preset) return;
      const history = `/owner/finances/ledger?cat=${cat.id}${chosen === 'all' ? '' : `&preset=${chosen}`}`;
      const items = costs.by_category.map((c) => ({ label: categoryName(c.category), key: c.category, color: categoryColor(c.category), total_php: c.total_php }));
      target.innerHTML = `
        <dl class="profits report-figures">
          <div><dt>Expenses</dt><dd class="tabular">${esc(formatPhp(costs.spent_php))}</dd></div>
          <div><dt>Reservation Income</dt><dd class="tabular">${esc(formatPhp(costs.income_php))}</dd></div>
          ${costs.refunded_php > 0 ? `<div><dt>Refunded</dt><dd class="tabular">${esc(formatPhp(costs.refunded_php))}</dd></div>` : ''}
          <div><dt>Cash Margin</dt><dd class="tabular">${signedMoney(costs.cash_margin_php)}</dd></div>
        </dl>
        <div data-donut></div>
        ${costs.by_month.length === 0 ? '' : `
          <h3>By Month</h3>
          <ul class="ruled-list">${costs.by_month.map((m) => `<li class="ruled-row"><span class="ruled-main">${formatDate(m.month)}</span><span class="tabular">${esc(formatPhp(m.total_php))}</span></li>`).join('')}</ul>`}
        <p><a class="btn btn-outline btn-sm" href="${history}" data-link="${history}">${icon('history')} Transaction History</a></p>
        <details class="about"><summary>About these figures</summary><p>Only the shares saved for ${esc(cat.name)} are counted. Unassigned costs are left out, so this is the full profit only if every cost was recorded and shared.</p></details>`;
      renderDonut(target.querySelector('[data-donut]'), { items, total: costs.spent_php, colors: assignColors(items), emptyText: 'No expense was shared with this cat in this period.' });
    },

    async sharing(box) {
      const { cat } = data;
      box.innerHTML = '<p class="muted" role="status">Loading...</p>';
      let preview;
      try {
        preview = await apiFetch(`${url}/card-preview`);
      } catch (err) {
        box.innerHTML = `<p class="notice notice-error" role="alert">${esc(err.message)}</p>`;
        return;
      }
      if (section !== 'sharing' || !box.isConnected) return;
      box.innerHTML = `
        <div class="section-row"><h2>Shared Card</h2>${cat.is_archived ? '' : `<button type="button" class="btn btn-primary btn-sm" data-share>${cat.share_enabled ? 'Manage Link' : 'Share Card'}</button>`}</div>
        <p><strong>${cat.share_enabled ? 'Shared.' : 'Not shared.'}</strong> ${cat.is_archived ? 'An archived cat has no link.' : cat.share_enabled ? 'Anyone with the link sees this card.' : 'This is how the card would look.'}</p>
        <details class="about"><summary>What is never on it</summary><p>The price, your medical notes, costs, receipts and buyers. Anything marked Unknown is left off too.</p></details>
        <div class="card-preview" role="group" aria-label="Preview of the shared card">${renderCatCard(preview.card, { heading: 'h3' })}</div>`;
      box.querySelector('[data-share]')?.addEventListener('click', () => openShareCard({
        cat, onUpdated: (patch) => { Object.assign(cat, patch); }, onClose: load
      }));
    }
  };

  // ---------- The page ----------

  function draw() {
    root.querySelectorAll('[data-section]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.section === section)));
    DRAW[section](root.querySelector('[data-section-body]'));
  }

  async function load() {
    const [detail, { cats }, { groups }] = await Promise.all([apiFetch(url), apiFetch('/api/owner/cats'), apiFetch('/api/owner/groups')]);
    if (isStale()) return;
    data = { ...detail, cats, groups };
    const { cat } = data;
    const active = cat.active_reservation_id;
    redraw(root, `
      <div class="container cat-page">
        ${backLink('/owner/cats', 'Cats')}
        <header class="page-head"><h1>${esc(cat.name)}</h1>
          <span class="tx-actions">
            <button type="button" class="btn btn-outline btn-sm" data-quick-expense>${icon('plus')} Expense</button>
            <button type="button" class="btn btn-outline btn-sm" data-quick-log>${icon('plus')} Health Log</button>
            ${active ? `<a class="btn btn-outline btn-sm" href="/owner/reservations/${active}" data-link="/owner/reservations/${active}">View Reservation</a>` : ''}
          </span>
          <p class="muted"><span class="status-label status-${esc(cat.status.toLowerCase())}">${esc(cat.status)}</span>${cat.is_archived ? ', archived' : ''}, ${esc([cat.breed_name, cat.age_label].filter(Boolean).join(', '))}</p></header>
        <div class="tab-row" role="group" aria-label="Sections">${SECTIONS.map(([key, label]) => `<button type="button" data-section="${key}">${label}</button>`).join('')}</div>
        <section data-section-body></section>
      </div>`);
    root.querySelectorAll('[data-section]').forEach((b) => b.addEventListener('click', () => {
      ({ section } = b.dataset);
      putInAddress(section === 'profile' ? '' : `section=${section}`);
      draw();
    }));
    root.querySelector('[data-quick-expense]').addEventListener('click', () => openEntryPopup({
      context: { cat },
      onSaved: (message) => {
        if (message) toast(message);
        return load();
      }
    }));
    root.querySelector('[data-quick-log]').addEventListener('click', () => openHealthForm({ cat, reload: load }));
    draw();
  }
  await load();
}
