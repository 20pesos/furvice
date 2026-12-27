import { currentAccountId } from '../accountSwitch.js';
import { mountAgenda } from '../agenda.js';
import { apiFetch, esc, formatPhp, parseMoney, plural, todayLocal } from '../api.js';
import { dateTile } from '../calendar.js';
import { listTools } from '../filters.js';
import { checkField, field, moneyField, openForm, selectField } from '../forms.js';
import { icon } from '../icons.js';
import { redraw, showProblem } from '../layers.js';
import { plainAmount } from '../money.js';

export const RESERVATIONS = '/api/owner/reservations';
const DEFAULT_FEE = 3000;

const PRESETS = [
  ['active', 'Active'], ['needs_payment', 'Needs Payment Follow-Up'], ['awaiting_verification', 'Awaiting Verification'], ['ready_for_handover', 'Ready for Handover'],
  ['release_next_7', 'Release Next 7 Days'], ['follow_up_due', 'Follow-Up Due'], ['completed', 'Completed'], ['cancelled', 'Cancelled'], ['all', 'All']
];
const inPreset = (r, preset) => ({ all: true, active: r.status === 'Confirmed', completed: r.status === 'Completed', cancelled: r.status === 'Cancelled' }[preset] ?? r.flags[preset]);
const SORTS = [['newest:desc', 'Newest First'], ['release:asc', 'Handover Date'], ['balance:desc', 'Most Left to Pay']];
const COMPARE = {
  newest: (a, b) => a.id - b.id,
  release: (a, b) => (a.release_date || '9999').localeCompare(b.release_date || '9999'),
  balance: (a, b) => a.remaining_balance_php - b.remaining_balance_php
};

/** The accounts a buyer can have paid into, beginning with the one the owner is looking at. */
export const accountOptions = (accounts) => accounts.filter((a) => !a.is_archived).sort((a, b) => (b.id === currentAccountId()) - (a.id === currentAccountId())).map((a) => [a.id, a.name]);

/** Records a new reservation. `catId` is chosen beforehand when the owner came from a cat. */
export async function openNewReservation({ catId = null, onSaved }) {
  let cats;
  let accounts;
  try {
    [{ cats }, { accounts }] = await Promise.all([apiFetch('/api/owner/cats'), apiFetch('/api/owner/finances/accounts')]);
  } catch (err) {
    await showProblem({ title: 'Could Not Open', message: err.message });
    return;
  }
  const available = cats.filter((c) => c.status === 'Available' && !c.is_archived);
  if (available.length === 0) {
    await showProblem({ title: 'No Kitten to Reserve', message: 'None of your cats is Available. Add a kitten, or set its status to Available, under Cats & Litters.' });
    return;
  }
  let made = null;
  const first = available.find((c) => c.id === catId) || available[0];
  const feeFor = (price) => (price === null ? DEFAULT_FEE : Math.min(DEFAULT_FEE, price));
  openForm({
    title: 'New Reservation',
    submitLabel: 'Confirm Reservation',
    className: 'layer-wide',
    reload: () => onSaved(made),
    fields: `
      <div class="form-grid">
        ${selectField('cat_id', 'Kitten', available.map((c) => [c.id, [c.name, c.breed_name, c.price_php === null ? 'no price yet' : formatPhp(c.price_php)].filter(Boolean).join(', ')]), first.id)}
        ${field('buyer_name', 'Buyer Name', 'type="text" required maxlength="100" autocomplete="off"')}
        ${field('buyer_contact', 'Buyer Contact (optional)', 'type="text" maxlength="120" autocomplete="off"', '', 'Only you see it.')}
        ${selectField('payment_plan', 'Payment Plan', [['Installment', 'Installment'], ['Full', 'Full Payment']])}
        ${moneyField('agreed_price_php', 'Agreed Price', plainAmount(first.price_php), { required: true })}
        ${moneyField('reservation_fee_php', 'Expected Reservation Fee', plainAmount(feeFor(first.price_php)), { required: true })}
        ${field('release_date', 'Handover Date (optional)', 'type="date"')}
        ${field('release_time', 'Time (optional)', 'type="text" maxlength="40"', '', 'For example 1:30 PM.')}
        ${field('meetup_location', 'Meetup or Delivery Place (optional)', 'type="text" maxlength="160"', '', '', true)}
      </div>
      <fieldset class="field"><legend>Reservation Fee</legend>
        ${checkField('log_initial_fee_paid', 'The buyer has already paid it')}
        <div data-fee hidden>
          ${selectField('account_id', 'Paid Into', accountOptions(accounts))}
          ${checkField('verify_initial_fee', 'I have checked that the money arrived. Record it as income now.')}
        </div>
      </fieldset>`,
    onReady: (form) => {
      form.elements.cat_id.addEventListener('change', () => {
        const cat = available.find((c) => c.id === Number(form.elements.cat_id.value));
        form.elements.agreed_price_php.value = plainAmount(cat.price_php);
        form.elements.reservation_fee_php.value = plainAmount(feeFor(cat.price_php));
      });
      form.elements.log_initial_fee_paid.addEventListener('change', (e) => { form.querySelector('[data-fee]').hidden = !e.target.checked; });
    },
    onSubmit: async (data, { save }) => {
      const paid = data.has('log_initial_fee_paid');
      const text = (name) => data.get(name).trim();
      ({ reservation: made } = await save(RESERVATIONS, {
        body: {
          cat_id: Number(data.get('cat_id')), buyer_name: text('buyer_name'), buyer_contact: text('buyer_contact'), payment_plan: data.get('payment_plan'),
          agreed_price_php: parseMoney(data.get('agreed_price_php')), reservation_fee_php: parseMoney(data.get('reservation_fee_php')),
          release_date: data.get('release_date') || null, release_time: text('release_time'), meetup_location: text('meetup_location'),
          log_initial_fee_paid: paid, verify_initial_fee: paid && data.has('verify_initial_fee'), ...(paid ? { account_id: Number(data.get('account_id')) } : {})
        }
      }));
      return 'Reservation confirmed.';
    }
  });
}

/** What needs doing on one reservation, in a few words. The most pressing thing first. */
function note(r) {
  if (r.status === 'Completed') return r.remaining_balance_php > 0 ? `<span class="negative">${esc(formatPhp(r.remaining_balance_php))} was not paid</span>` : 'Went home';
  if (r.status === 'Cancelled') return ['Cancelled', r.refunded_amount_php > 0 ? `refunded ${esc(formatPhp(r.refunded_amount_php))}` : ''].filter(Boolean).join(', ');
  if (r.flags.awaiting_verification) return `<strong>${esc(formatPhp(r.pending_paid_php))} to verify</strong>`;
  if (r.flags.follow_up_due) return `<strong>${esc(r.follow_up_note || 'Follow up today')}</strong>`;
  if (r.flags.ready_for_handover) return '<strong class="positive">Ready for handover</strong>';
  if (r.flags.needs_payment) return `Not fully paid after ${plural(r.days_since_reserved, 'day')}`;
  return r.release_date ? '' : 'No handover date yet';
}

/** How much of the price has arrived, as a bar: checked payments, then the ones still to check. */
export function paidMeter(r) {
  const part = (value) => `${Math.min(100, r.agreed_price_php > 0 ? (value / r.agreed_price_php) * 100 : 0).toFixed(1)}%`;
  return `<span class="meter paid-meter" aria-hidden="true"><span style="width:${part(r.verified_paid_php)}"></span><span class="is-pending" style="width:${part(r.pending_paid_php)}"></span></span>`;
}

const reservationRow = (r) => {
  const url = `/owner/reservations/${r.id}`;
  const text = note(r);
  return `
    <li><a class="dated-row reservation-row" href="${url}" data-link="${url}">
      ${dateTile(r.release_date, { tone: r.status === 'Confirmed' && r.release_date && r.release_date < todayLocal() ? 'is-late' : '' })}
      <span class="dated-main">
        <span class="goal-head"><strong>${esc(r.cat_name)} <span class="muted">for ${esc(r.buyer_name)}</span></strong>
          <span class="tabular">${r.status === 'Cancelled' ? esc(formatPhp(r.agreed_price_php)) : r.paid_in_full ? '<span class="positive">Paid in full</span>' : `<strong>${esc(formatPhp(r.remaining_balance_php))}</strong> <span class="muted">left of ${esc(formatPhp(r.agreed_price_php))}</span>`}</span></span>
        ${r.status === 'Cancelled' ? '' : paidMeter(r)}
        ${text ? `<span class="ruled-note">${text}</span>` : ''}
      </span></a></li>`;
};

export async function renderOwnerReservations({ root, state, navigate, isStale }) {
  const kept = (state.screens.reservations ||= { q: '' });
  const [{ reservations }, { cats }] = await Promise.all([apiFetch(RESERVATIONS), apiFetch('/api/owner/cats')]);
  if (isStale()) return;
  const newFor = Number(new URLSearchParams(window.location.search).get('new')) || null;

  root.innerHTML = `
    <div class="container reservations-page">
      <header class="page-head"><h1>Reservations</h1><button type="button" class="btn btn-primary" data-new>${icon('plus')} New</button></header>
      <div class="segments" role="group" aria-label="Layout"><button type="button" data-layout="list">${icon('list')} List</button><button type="button" data-layout="calendar">${icon('calendar')} Calendar</button></div>
      <div data-list-view>
        <div data-tools></div>
        <div class="chip-group" role="group" aria-label="Show" data-presets></div>
        <div data-list></div>
      </div>
      <div data-calendar-view hidden></div>
    </div>`;
  const list = root.querySelector('[data-list]');
  const presets = root.querySelector('[data-presets]');
  const reservedCats = cats.filter((c) => reservations.some((r) => r.cat_id === c.id));
  const tools = listTools({
    box: root.querySelector('[data-tools]'), screen: 'reservations', title: 'Reservation Filters', placeholder: 'Buyer, contact or cat', kept, sorts: SORTS, onChange: () => draw(),
    spec: [{ key: 'preset', label: 'Show', any: 'Active', options: PRESETS.slice(1) }, { key: 'cat', label: 'Cat', many: true, options: reservedCats.map((c) => [c.id, c.name]) }]
  });

  function draw() {
    const { preset = 'active', cat } = tools.filters;
    const catIds = cat?.split(',').map(Number);
    const q = tools.q();
    const others = reservations.filter((r) => (!catIds || catIds.includes(r.cat_id)) && (!q || [r.buyer_name, r.buyer_contact, r.cat_name].some((v) => (v || '').toLowerCase().includes(q))));
    const shown = others.filter((r) => inPreset(r, preset)).sort((a, b) => (tools.sort.dir === 'asc' ? 1 : -1) * COMPARE[tools.sort.by](a, b) || b.id - a.id);

    redraw(presets, PRESETS.map(([key, label]) => {
      const count = others.filter((r) => inPreset(r, key)).length;
      if (count === 0 && key !== preset && key !== 'active') return '';
      return `<button type="button" class="chip ${preset === key ? 'active' : ''}" data-preset="${key}" aria-pressed="${preset === key}">${label} <b class="tabular">${count}</b></button>`;
    }).join(''));
    presets.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
      const { preset: _old, ...rest } = tools.filters;
      tools.set({ filters: b.dataset.preset === 'active' ? rest : { ...rest, preset: b.dataset.preset } });
    }));

    redraw(list, shown.length === 0
      ? `<div class="empty-note"><p>${reservations.length === 0 ? 'Nobody has reserved a kitten yet.' : 'No reservations here.'}</p>
          ${reservations.length === 0 ? '<button type="button" class="btn btn-primary" data-first>New Reservation</button>' : tools.isFiltered() ? '<button type="button" class="btn btn-outline" data-reset>Reset Filters</button>' : ''}</div>`
      : `<ul class="ruled-list">${shown.map(reservationRow).join('')}</ul>`);
    list.querySelector('[data-first]')?.addEventListener('click', () => create());
    list.querySelector('[data-reset]')?.addEventListener('click', tools.reset);
  }

  const create = (catId = null) => openNewReservation({ catId, onSaved: (r) => navigate(`/owner/reservations/${r.id}`) });
  root.querySelector('[data-new]').addEventListener('click', () => create());
  draw();

  // ---------- The same reservations on a calendar ----------

  let agenda = null;
  function showLayout(layout) {
    kept.layout = layout;
    root.querySelectorAll('[data-layout]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.layout === layout)));
    root.querySelector('[data-list-view]').hidden = layout !== 'list';
    const box = root.querySelector('[data-calendar-view]');
    box.hidden = layout !== 'calendar';
    if (layout === 'calendar' && !agenda) agenda = mountAgenda(box, { types: ['releases', 'follow_ups'], account: null, label: 'Handovers and follow-ups', isStale });
  }
  root.querySelectorAll('[data-layout]').forEach((b) => b.addEventListener('click', () => showLayout(b.dataset.layout)));
  showLayout(kept.layout || 'list');
  if (newFor) {
    tools.set();
    create(newFor);
  }
}
