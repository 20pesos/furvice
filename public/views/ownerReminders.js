import { apiFetch, esc, formatDate, formatInstant, plural, shiftDate, todayLocal } from '../api.js';
import { act, checkField, field, openForm, selectField } from '../forms.js';
import { openChangeLog } from '../history.js';
import { icon } from '../icons.js';
import { colorField } from '../labels.js';
import { redraw } from '../layers.js';
import { FINANCES, categoryIcon, loadCategoryLooks } from '../money.js';
import { BUCKETS, TYPE_NAMES, bindReminders, renderReminder } from '../reminders.js';
import { GOOGLE_MESSAGES } from './login.js';
import { hasPassword, openPasswordForm } from './passwordForm.js';
import { openTermsForm, renderTerms } from './termsForm.js';

const SECTIONS = [['reminders', 'Reminders'], ['cattery', 'Cattery'], ['terms', 'Meetup Terms'], ['display', 'Display'], ['account', 'Sign-In']];
const TYPE_HINTS = {
  health: 'Vaccinations, dewormings and checkups that are due', payments: 'Reservations not fully paid after a week', follow_ups: 'Follow-up dates you set on a reservation',
  releases: 'Agreed handovers', supplies: 'Estimated food and litter refills', planned: 'Planned payments to confirm', debts: 'Loans with a due date',
  low_balance: 'Accounts below their warning', budgets: 'Budgets that are over or close to it'
};
const infoRow = (name, value) => `<div><dt>${name}</dt><dd>${value}</dd></div>`;

export async function renderOwnerReminders({ root, state, refreshAuth, navigate, isStale }) {
  const query = new URLSearchParams(window.location.search);
  let notice = null;
  if (query.get('linked') === 'google') notice = { ok: true, msg: 'Google account linked. You can now sign in with it.' };
  else if (GOOGLE_MESSAGES[query.get('error')]) notice = { ok: false, msg: GOOGLE_MESSAGES[query.get('error')] };
  let section = notice ? 'account' : SECTIONS.some(([key]) => key === query.get('section')) ? query.get('section') : 'reminders';
  let later = false;

  const address = () => window.history.replaceState(window.history.state, '', `${window.location.pathname}${section === 'reminders' ? '' : `?section=${section}`}`);
  if (notice) address();

  root.innerHTML = `
    <div class="container settings-page">
      <header class="page-head"><h1>Reminders &amp; Settings</h1></header>
      <div class="tab-row" role="group" aria-label="Sections">${SECTIONS.map(([key, label]) => `<button type="button" data-section="${key}">${label}</button>`).join('')}</div>
      ${notice ? `<p class="notice ${notice.ok ? 'notice-success' : 'notice-error'}" role="status">${esc(notice.msg)}</p>` : ''}
      <section data-body></section>
    </div>`;
  const box = root.querySelector('[data-body]');
  const on = (name, handler) => box.querySelectorAll(`[data-${name}]`).forEach((el) => el.addEventListener('click', () => handler(el.getAttribute(`data-${name}`), el)));

  /** Draws `html` when `wanted` is still the section on screen. */
  const show = (wanted, html) => {
    if (isStale() || section !== wanted) return false;
    redraw(box, html);
    return true;
  };

  const DRAW = {
    async reminders() {
      const feed = await apiFetch(`/api/owner/reminders${later ? '?later=1' : ''}`);
      const key = (i) => encodeURIComponent(i.key);
      const extra = (i) => `
        <details class="row-menu"><summary aria-label="More for ${esc(i.title)}">${icon('more')}</summary><span class="menu-list">
          <button type="button" class="btn btn-quiet btn-sm" data-snooze="${esc(i.key)}">Snooze</button>
          <button type="button" class="btn btn-quiet btn-sm" data-read="${esc(i.key)}">${i.is_read ? 'Mark as Unread' : 'Mark as Read'}</button></span></details>`;
      const groups = BUCKETS.map(([bucket, label]) => [label, feed.items.filter((i) => i.bucket === bucket)]).filter(([, list]) => list.length > 0);
      const attention = feed.needs_attention;
      const attentionLink = { transaction: (id) => `/owner/finances/ledger/entry/${id}`, reservation: (id) => `/owner/reservations/${id}`, cat: (id) => `/owner/cats/${id}` };
      const drawn = show('reminders', `
        ${attention.length === 0 ? '' : `
          <section class="finance-section"><h2>Needs Attention</h2>
            <p class="muted">These cannot go on without you. They are shown whatever you hide.</p>
            <ul class="ruled-list">${attention.map((a) => {
              const link = a.link || attentionLink[a.entity_type]?.(a.entity_id);
              return `<li class="reminder-row is-critical"><div class="ruled-main"><strong>${esc(a.title)}</strong><span class="ruled-note">${esc(a.message)}</span></div>
                <span class="tx-actions">${link ? `<a class="btn btn-outline btn-sm" href="${link}" data-link="${link}">${a.kind === 'plan' ? 'Open Planned' : 'Open Record'}</a>` : ''}
                  ${a.kind === 'review' ? `<button type="button" class="btn btn-quiet btn-sm" data-review="${a.id}">Mark as Checked</button>` : ''}</span></li>`;
            }).join('')}</ul></section>`}
        ${groups.length === 0 ? '<p class="empty-note">Nothing needs you in the next 7 days.</p>' : groups.map(([label, list]) => `
          <h2 class="bucket-title">${label} <span class="muted">(${list.length})</span></h2>
          <ul class="ruled-list">${list.map((i) => renderReminder(i, { extra: extra(i) })).join('')}</ul>`).join('')}
        ${later || feed.later_count === 0 ? '' : `<p><button type="button" class="btn btn-outline" data-later>Show the Next 30 Days (${feed.later_count} More)</button></p>`}
        ${feed.snoozed.length === 0 ? '' : `
          <details class="changes" id="snoozed"><summary>Snoozed (${feed.snoozed.length})</summary>
            <ul class="ruled-list">${feed.snoozed.map((i) => `<li class="reminder-row"><div class="ruled-main"><strong>${esc(i.title)}</strong><span class="ruled-note">Back on ${formatDate(i.snoozed_until)}</span></div>
              <button type="button" class="btn btn-quiet btn-sm" data-wake="${esc(i.key)}">Show Again</button></li>`).join('')}</ul></details>`}
        <section class="finance-section">
          <div class="section-row"><h2>What You Are Reminded Of</h2><button type="button" class="btn btn-outline btn-sm" data-types>Choose</button></div>
          <p class="muted">${feed.hidden_types.length === 0 ? 'Everything.' : `Hidden: ${esc(feed.hidden_types.map((t) => TYPE_NAMES[t]).join(', '))}.`} The number in the menu counts what is due within 7 days and not snoozed. Refill reminders are estimates from your last purchase, not a count of what is left.</p>
        </section>`);
      if (!drawn) return;
      const find = (raw) => [...feed.items, ...feed.snoozed].find((i) => i.key === raw);
      bindReminders(box, feed.items, draw);
      on('later', () => {
        later = true;
        draw();
      });
      on('snooze', (raw) => {
        const item = find(raw);
        const today = todayLocal();
        openForm({
          title: 'Snooze Reminder', submitLabel: 'Snooze', reload: draw,
          fields: `<p>${esc(item.title)}</p>${field('until', 'Show Again On', `type="date" required min="${shiftDate(today, 1)}" max="${shiftDate(today, 366)}"`, shiftDate(today, 3), 'Only the reminder waits. The due date and your records stay as they are.')}`,
          onSubmit: async (data, { save }) => {
            await save(`/api/owner/reminders/${key(item)}/snooze`, { body: { until: data.get('until') } });
            return `Snoozed until ${formatDate(data.get('until'))}.`;
          }
        });
      });
      on('wake', (raw) => act({ url: `/api/owner/reminders/${key(find(raw))}/snooze`, body: { until: null }, message: 'The reminder is back.', done: draw }));
      on('read', (raw) => act({ url: `/api/owner/reminders/${key(find(raw))}/read`, body: { read: !find(raw).is_read }, done: draw }));
      on('review', (raw) => act({
        url: `/api/owner/reminders/review/${raw}`, record: attention.find((a) => a.id === Number(raw)), message: 'Marked as checked.', done: draw,
        confirm: { title: 'Did you check this record?', message: 'The note leaves this list. The record itself is not changed.', confirmLabel: 'Mark as Checked' }
      }));
      on('types', async () => {
        const { preferences } = await apiFetch('/api/owner/preferences');
        openForm({
          title: 'What You Are Reminded Of', submitLabel: 'Save Choices', record: preferences, reload: draw,
          fields: `<fieldset class="field"><legend>Show Reminders About</legend>${Object.entries(TYPE_NAMES).map(([type, name]) => checkField(type, `${name}<small>${TYPE_HINTS[type]}</small>`, preferences.reminders[type])).join('')}</fieldset>
            <p class="muted small">A planned payment that could not be recorded is always listed under Needs Attention.</p>`,
          onSubmit: async (data, { save }) => {
            await save('/api/owner/preferences', { method: 'PATCH', body: { reminders: Object.fromEntries(Object.keys(TYPE_NAMES).map((t) => [t, data.has(t)])) } });
            return 'Choices saved.';
          }
        });
      });
    },

    async cattery() {
      const { settings: s } = await apiFetch('/api/owner/settings');
      if (!show('cattery', `
        <div class="section-row"><h2>Your Cattery</h2><button type="button" class="btn btn-outline btn-sm" data-edit>Edit</button></div>
        <dl class="info-list">
          ${infoRow('Cattery name', esc(s.cattery_name))}${infoRow('Your name', esc(s.display_name))}
          ${infoRow('Pickup area', esc(s.pickup_area_note || 'Not filled in'))}${infoRow('Messenger', esc(s.contact_messenger || 'Not filled in'))}${infoRow('Phone', esc(s.contact_phone || 'Not filled in'))}
          ${infoRow('Minimum age to go home', `${s.rehoming_min_days} days, ${s.strict_rehoming_age ? 'handovers before that are blocked' : 'earlier handovers only show a warning'}`)}
          ${infoRow('Refill estimates', `Food every ${s.food_refill_days} days, potty litter every ${s.litter_refill_days} days`)}
        </dl>
        <p class="muted small">The names, pickup area and contact details are printed on the cards you share.</p>`)) return;
      on('edit', () => openForm({
        title: 'Your Cattery', submitLabel: 'Save Cattery', record: s,
        reload: async () => {
          await refreshAuth();
          navigate(`${window.location.pathname}${window.location.search}`);
        },
        fields: `<div class="form-grid">
          ${field('cattery_name', 'Cattery Name', 'type="text" required maxlength="100"', s.cattery_name)}
          ${field('display_name', 'Your Name', 'type="text" required maxlength="100"', s.display_name)}
          ${field('pickup_area_note', 'Pickup Area', 'type="text" maxlength="160"', s.pickup_area_note, 'Shown on shared cards.')}
          ${field('contact_messenger', 'Messenger', 'type="text" maxlength="160"', s.contact_messenger, 'Shown on shared cards.')}
          ${field('contact_phone', 'Phone', 'type="tel" maxlength="64"', s.contact_phone, 'Shown on shared cards.')}
          ${field('rehoming_min_days', 'Minimum Age to Go Home, in Days', 'type="number" inputmode="numeric" min="30" max="365" required', s.rehoming_min_days)}
          ${field('food_refill_days', 'Days Between Food Refills', 'type="number" inputmode="numeric" min="1" max="180" required', s.food_refill_days)}
          ${field('litter_refill_days', 'Days Between Litter Refills', 'type="number" inputmode="numeric" min="1" max="180" required', s.litter_refill_days)}
          </div>${checkField('strict_rehoming_age', 'Block handovers before the minimum age', s.strict_rehoming_age === 1 || s.strict_rehoming_age === true)}`,
        onSubmit: async (data, { save }) => {
          const body = Object.fromEntries([...data].map(([k, v]) => [k, v.trim()]));
          for (const k of ['rehoming_min_days', 'food_refill_days', 'litter_refill_days']) body[k] = Number(body[k]);
          await save('/api/owner/settings', { method: 'PATCH', body: { ...body, strict_rehoming_age: data.has('strict_rehoming_age') } });
          return 'Cattery saved.';
        }
      }));
    },

    async terms() {
      const { terms } = await apiFetch('/api/public/terms');
      if (!show('terms', `
        <div class="section-row"><h2>Meetup &amp; Delivery Terms</h2><button type="button" class="btn btn-outline btn-sm" data-edit>Edit</button></div>${renderTerms(terms)}
        ${terms.updated_at ? `<p class="muted small">Last changed ${esc(formatInstant(terms.updated_at))}</p>` : ''}`)) return;
      on('edit', () => openTermsForm({ terms, title: 'Meetup & Delivery Terms', reload: draw }));
    },

    async display() {
      const [{ preferences: p }, { categories, icons, colors }] = await Promise.all([apiFetch('/api/owner/preferences'), apiFetch(`${FINANCES}/categories`)]);
      const list = (type) => categories.filter((c) => c.tx_type === type).map((c) => `
        <li class="ruled-row">${categoryIcon(c.key)}<div class="ruled-main"><strong>${esc(c.name)}</strong>${c.name === c.key ? '' : `<span class="ruled-note">Kept in records as ${esc(c.key)}</span>`}</div>
          ${c.color ? `<span class="color-key" style="background:${esc(c.color)}"></span>` : ''}
          <button type="button" class="btn btn-quiet btn-sm" data-look="${esc(c.key)}" aria-label="Change ${esc(c.name)}">Change</button></li>`).join('');
      if (!show('display', `
        <div class="section-row"><h2>Dates</h2><button type="button" class="btn btn-outline btn-sm" data-zone>Change</button></div>
        <dl class="info-list">${infoRow('Time zone', esc(p.timezone.replaceAll('_', ' ')))}${infoRow('Today is', formatDate(todayLocal()))}</dl>
        <h2>Amounts</h2>
        <p>Amounts are ${p.hide_amounts ? 'hidden' : 'shown'}. Use Hide Amounts at the top of the page, for example when someone is looking along. It only covers the screen; anyone signed in here can switch it off.</p>
        <h2>Categories</h2>
        <p class="muted">Give a category another name, icon or color on your screens. Records, exports and reminders keep the original.</p>
        <h3>Expenses</h3><ul class="ruled-list">${list('Expense')}</ul>
        <h3>Income</h3><ul class="ruled-list">${list('Income')}</ul>`)) return;
      on('zone', () => {
        const zones = Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : ['Asia/Manila'];
        openForm({
          title: 'Time Zone', submitLabel: 'Save Time Zone', record: p,
          reload: async () => {
            await refreshAuth();
            draw();
          },
          fields: selectField('timezone', 'Time Zone', [...new Set([p.timezone, ...zones])].map((z) => [z, z.replaceAll('_', ' ')]), p.timezone, { hint: 'Decides when a day begins, for due dates and reports. Dates already recorded stay the same.' }),
          onSubmit: async (data, { save }) => {
            await save('/api/owner/preferences', { method: 'PATCH', body: { timezone: data.get('timezone') } });
            return 'Time zone saved.';
          }
        });
      });
      on('look', (key) => {
        const c = categories.find((x) => x.key === key);
        const reload = async () => {
          await loadCategoryLooks();
          draw();
        };
        openForm({
          title: `Change ${c.name}`, submitLabel: 'Save Category', record: c, reload,
          fields: `
            ${field('name', 'Name on Your Screens', 'type="text" required maxlength="40"', c.name, `Kept in records as ${esc(c.key)}.`)}
            <fieldset class="field"><legend>Icon</legend><div class="icon-choices">${icons.map((name) => `<label><input type="radio" name="icon" value="${esc(name)}" ${name === c.icon ? 'checked' : ''} /><span>${icon(name)}</span><span class="visually-hidden">${esc(name)}</span></label>`).join('')}</div></fieldset>
            ${colorField(colors, c.color, { none: true })}
            ${c.is_changed ? '<button type="button" class="btn btn-quiet btn-sm" data-original>Use the Original</button>' : ''}`,
          onReady: (form, layer) => form.querySelector('[data-original]')?.addEventListener('click', () => act({
            url: `${FINANCES}/categories`, method: 'PATCH', record: c, body: { key, reset: true }, message: 'Back to the original.',
            done: () => {
              layer.close();
              return reload();
            }
          })),
          onSubmit: async (data, { save }) => {
            await save(`${FINANCES}/categories`, { method: 'PATCH', body: { key, name: data.get('name').trim(), icon: data.get('icon'), color: data.get('color') || null } });
            return 'Category saved.';
          }
        });
      });
    },

    async account() {
      const [{ sessions }, { settings: s }, { google }] = await Promise.all([apiFetch('/api/auth/sessions'), apiFetch('/api/owner/settings'), apiFetch('/api/auth/providers')]);
      const others = sessions.filter((x) => !x.is_current).length;
      if (!show('account', `
        <h2>Google Sign-In</h2>
        ${s.google_email ? `<p>Linked to ${esc(s.google_email)}. You can sign in with that account.</p>`
          : google ? '<p>Link your Google account to sign in without a password.</p><a class="btn btn-outline btn-sm" href="/api/auth/google/start?intent=link">Link Google Account</a>'
            : '<p class="muted">Google sign-in is not set up on this server.</p>'}
        ${hasPassword(state.user) ? '<h2>Password</h2><button type="button" class="btn btn-outline btn-sm" data-password>Change Password</button>' : ''}
        <h2>Where You Are Signed In</h2>
        <ul class="ruled-list">${sessions.map((x) => `<li class="ruled-row"><div class="ruled-main"><strong>${esc(x.device || 'Unknown device')}</strong><span class="ruled-note">Last used ${esc(formatInstant(x.last_seen_at))}, signed in ${esc(formatInstant(x.created_at))}</span></div>${x.is_current ? '<span class="status-word">This device</span>' : ''}</li>`).join('')}</ul>
        ${others > 0 ? `<p><button type="button" class="btn btn-outline btn-sm" data-out>Sign Out ${plural(others, 'Other Device')}</button></p>` : ''}
        <h2>Change Log</h2>
        <p>Who changed what in your records, newest first. ${esc(state.user.display_name)} is the only one who can see it.</p>
        <button type="button" class="btn btn-outline btn-sm" data-log>Open Change Log</button>`)) return;
      on('out', () => act({
        url: '/api/auth/sessions/sign-out-others', message: (r) => `${plural(r.signed_out, 'device')} signed out.`, done: draw,
        confirm: { title: 'Sign out everywhere else?', message: 'Every other browser and device has to sign in again.', confirmLabel: 'Sign Out Others' }
      }));
      on('password', () => openPasswordForm({ user: state.user, reload: draw }));
      on('log', openChangeLog);
    }
  };

  async function draw() {
    root.querySelectorAll('[data-section]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.section === section)));
    const wanted = section;
    try {
      await DRAW[wanted]();
    } catch (err) {
      show(wanted, `<p class="notice notice-error" role="alert">${esc(err.message)}</p>`);
    }
  }
  root.querySelectorAll('[data-section]').forEach((b) => b.addEventListener('click', () => {
    ({ section } = b.dataset);
    root.querySelector('.settings-page > .notice')?.remove();
    address();
    box.innerHTML = '<p class="muted" role="status">Loading...</p>';
    draw();
  }));
  await draw();
}
