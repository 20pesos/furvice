import { apiFetch, esc, formatDate, formatPhp, nearDate, parseMoney } from '../api.js';
import { listTools } from '../filters.js';
import { checkField, field, moneyField, openForm, selectField } from '../forms.js';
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

/** The accounts a buyer can have paid into. */
export const accountOptions = (accounts) => accounts.filter((a) => !a.is_archived).map((a) => [a.id, a.name]);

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
        ${field('buyer_contact', 'Buyer Contact (optional)', 'type="text" maxlength="120" autocomplete="off"', '', 'Phone or Messenger. Only you see it.')}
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
          <p class="muted small">Leave this unticked to keep the payment as pending. It counts as income once you verify it.</p>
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

/** What needs doing on one reservation, in a few words. */
function notes(r) {
  if (r.status === 'Completed') return [`Went home ${formatDate(r.release_date)}`, r.remaining_balance_php > 0 ? `<span class="negative">${esc(formatPhp(r.remaining_balance_php))} was not paid</span>` : ''];
  if (r.status === 'Cancelled') return [esc(r.cancellation_reason || 'Cancelled'), r.refunded_amount_php > 0 ? `Refunded ${esc(formatPhp(r.refunded_amount_php))}` : ''];
  return [
    r.release_date ? `Goes home ${esc(nearDate(r.release_date))}${r.release_time ? ` at ${esc(r.release_time)}` : ''}` : 'No handover date yet',
    r.flags.awaiting_verification ? `<strong>${esc(formatPhp(r.pending_paid_php))} to verify</strong>` : '',
    r.flags.ready_for_handover ? '<strong class="positive">Ready for handover</strong>' : '',
    r.flags.needs_payment ? `Reserved ${r.days_since_reserved} days ago and not fully paid` : '',
    r.flags.follow_up_due ? `<strong>Follow up: ${esc(r.follow_up_note || nearDate(r.next_follow_up_date))}</strong>` : ''
  ];
}

export async function renderOwnerReservations({ root, state, navigate, isStale }) {
  const kept = (state.screens.reservations ||= { q: '' });
  const [{ reservations }, { cats }] = await Promise.all([apiFetch(RESERVATIONS), apiFetch('/api/owner/cats')]);
  if (isStale()) return;
  const newFor = Number(new URLSearchParams(window.location.search).get('new')) || null;

  root.innerHTML = `
    <div class="container reservations-page">
      <header class="page-head"><h1>Reservations</h1><button type="button" class="btn btn-primary" data-new>New Reservation</button>
        <p class="muted">Who reserved which kitten, what they paid, and when it goes home.</p></header>
      <div class="chip-group" role="group" aria-label="Show" data-presets></div>
      <div data-tools></div>
      <div data-list></div>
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
      return `<button type="button" class="chip ${preset === key ? 'active' : ''}" data-preset="${key}" aria-pressed="${preset === key}">${label} (${count})</button>`;
    }).join(''));
    presets.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
      const { preset: _old, ...rest } = tools.filters;
      tools.set({ filters: b.dataset.preset === 'active' ? rest : { ...rest, preset: b.dataset.preset } });
    }));

    redraw(list, shown.length === 0
      ? `<div class="empty-note"><p>${reservations.length === 0 ? 'Nobody has reserved a kitten yet.' : 'No reservations here.'}</p>
          ${reservations.length === 0 ? '<button type="button" class="btn btn-primary" data-first>New Reservation</button>' : tools.isFiltered() ? '<button type="button" class="btn btn-outline" data-reset>Reset Filters</button>' : ''}</div>`
      : `<ul class="ruled-list reservation-list">${shown.map((r) => `
          <li class="reservation-row">
            <div class="ruled-main"><a class="row-link" href="/owner/reservations/${r.id}" data-link="/owner/reservations/${r.id}"><strong>${esc(r.cat_name)}</strong> for ${esc(r.buyer_name)}</a>
              <span class="ruled-note">${r.status === 'Confirmed' ? '' : `<b class="status-word">${esc(r.status)}</b> `}${notes(r).filter(Boolean).join('. ')}</span></div>
            <dl class="reservation-money">
              <div><dt>Agreed price</dt><dd class="tabular">${esc(formatPhp(r.agreed_price_php))}</dd></div>
              <div><dt>Verified</dt><dd class="tabular">${esc(formatPhp(r.verified_paid_php))}</dd></div>
              ${r.status === 'Cancelled' ? '' : `<div><dt>Left to pay</dt><dd class="tabular">${r.paid_in_full ? 'Paid in full' : esc(formatPhp(r.remaining_balance_php))}</dd></div>`}
            </dl>
          </li>`).join('')}</ul>`);
    list.querySelector('[data-first]')?.addEventListener('click', () => create());
    list.querySelector('[data-reset]')?.addEventListener('click', tools.reset);
  }

  const create = (catId = null) => openNewReservation({ catId, onSaved: (r) => navigate(`/owner/reservations/${r.id}`) });
  root.querySelector('[data-new]').addEventListener('click', () => create());
  draw();
  if (newFor) {
    tools.set();
    create(newFor);
  }
}
