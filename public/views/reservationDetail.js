import { apiFetch, esc, exactPhp, formatDate, formatInstant, formatPhp, nearDate, parseMoney, plural, todayLocal } from '../api.js';
import { act, checkField, field, moneyField, openForm, saver, selectField, textField } from '../forms.js';
import { bindChanges, changeSection } from '../history.js';
import { icon } from '../icons.js';
import { clearLayerError, openLayer, redraw, showLayerError, showProblem, toast } from '../layers.js';
import { categoryName, plainAmount } from '../money.js';
import { backLink } from './finances/page.js';
import { RESERVATIONS, accountOptions } from './ownerReservations.js';

const KINDS = ['Reservation Fee', 'Installment', 'Full Balance'].map((k) => [k, k]);

const row = (name, value) => `<div><dt>${name}</dt><dd>${value}</dd></div>`;
const amount = (value) => `<span class="tabular">${esc(formatPhp(value))}</span>`;

/** A message the owner can send through their own chat. Furvice never sends anything. */
function followUpText(r, cattery) {
  const lines = [`Hi ${r.buyer_name}, this is ${cattery} about ${r.cat_name}.`];
  if (r.remaining_balance_php > 0) lines.push(`The remaining balance is ${exactPhp(r.remaining_balance_php)}${r.verified_paid_php > 0 ? `, after the ${exactPhp(r.verified_paid_php)} we received` : ''}.`);
  else lines.push('Your payment is complete, thank you.');
  if (r.pending_paid_php > 0) lines.push(`We are still checking your payment of ${exactPhp(r.pending_paid_php)}.`);
  if (r.release_date) lines.push(`The agreed handover is on ${formatDate(r.release_date)}${r.release_time ? ` at ${r.release_time}` : ''}${r.meetup_location ? `, ${r.meetup_location}` : ''}.`);
  lines.push('Please let us know if you have any questions.');
  return lines.join(' ');
}

const openFollowUpText = (r, cattery) => {
  const layer = openLayer({
    title: 'Follow-Up Text',
    body: `<p class="muted">Change it if you like, then copy it and send it yourself. Furvice does not send messages.</p>
      <div class="field"><label for="follow-up-text">Message</label><textarea id="follow-up-text" rows="8">${esc(followUpText(r, cattery))}</textarea></div>
      <div class="layer-buttons"><button type="button" class="btn btn-primary" data-copy>Copy Text</button><span role="status" data-copied></span></div>`
  });
  layer.body.querySelector('[data-copy]').addEventListener('click', async () => {
    const input = layer.body.querySelector('textarea');
    const note = layer.body.querySelector('[data-copied]');
    try {
      await navigator.clipboard.writeText(input.value);
      note.textContent = 'Copied.';
    } catch {
      input.select();
      note.textContent = 'Text selected. Copy it with Ctrl+C.';
    }
  });
};

/**
 * Picks income that is already in the Ledger for a buyer payment. `payment` is a pending one; without
 * it the owner first says how much arrived, and where.
 */
function openMatch({ reservation: r, payment = null, accounts, reload }) {
  const layer = openLayer({ title: 'Match Existing Income', className: 'layer-wide' });
  let ask = payment ? { payment_id: payment.id } : null;
  let days = 3;
  let found = null;

  /** Shows the next step. Focus goes back to the pop-up, because the button that led here is gone. */
  function step(html) {
    layer.body.innerHTML = html;
    if (!layer.root.contains(document.activeElement)) layer.root.querySelector('.layer-panel').focus();
  }

  function drawAmount() {
    step(`
      <p>For money you already recorded as income. It is linked to this buyer, and no second income is added.</p>
      <form novalidate><div class="form-grid">
        ${moneyField('amount_php', 'Amount Received', '', { required: true })}
        ${selectField('account_id', 'Received In', accountOptions(accounts))}
        ${field('paid_date', 'Around This Date', `type="date" required max="${todayLocal()}"`, todayLocal())}
      </div><div class="layer-buttons"><button type="submit" class="btn btn-primary">Find Income</button></div></form>`);
    layer.body.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const data = new FormData(e.target);
      const value = parseMoney(data.get('amount_php'));
      if (!(value > 0)) {
        showLayerError(layer, 'Enter the amount the buyer paid.');
        return;
      }
      ask = { amount_php: value, account_id: data.get('account_id'), paid_date: data.get('paid_date') };
      load();
    });
  }

  async function load() {
    clearLayerError(layer);
    try {
      found = await apiFetch(`${RESERVATIONS}/${r.id}/match-candidates?${new URLSearchParams({ ...ask, days })}`);
      if (layer.isOpen) drawList();
    } catch (err) {
      showLayerError(layer, err.message);
    }
  }

  function drawList() {
    const { candidates, target } = found;
    step(`
      <p>Income of <strong class="tabular">${esc(exactPhp(target.amount_php))}</strong> into ${esc(accounts.find((a) => a.id === target.account_id)?.name || 'the same account')}, within ${plural(days, 'day')} of ${formatDate(target.paid_date)}.</p>
      ${candidates.length === 0 ? '<p class="empty-note">No recorded income fits. The amount and account must be the same, and it must not belong to another cat, buyer, split or planned payment.</p>' : `
        <ul class="ruled-list">${candidates.map((c) => `
          <li class="ruled-row"><div class="ruled-main"><strong>${formatDate(c.tx_date)}${c.days_apart === 0 ? '' : `, ${plural(Math.abs(c.days_apart), 'day')} ${c.days_apart > 0 ? 'later' : 'earlier'}`}</strong>
            <span class="ruled-note">${esc([categoryName(c.category), c.payee, c.description, c.cats.join(', ') || 'Unassigned', c.source].filter(Boolean).join(', '))}</span></div>
            <button type="button" class="btn btn-outline btn-sm" data-compare="${c.id}">Compare</button></li>`).join('')}</ul>`}
      <div class="layer-buttons">
        ${days < 366 ? `<button type="button" class="btn btn-quiet btn-sm" data-wider>Look Further Back and Ahead</button>` : ''}
        ${payment ? '' : '<button type="button" class="btn btn-quiet btn-sm" data-again>Change Amount</button>'}
      </div>`);
    layer.body.querySelector('[data-wider]')?.addEventListener('click', () => {
      days = days < 14 ? 14 : days < 60 ? 60 : 366;
      load();
    });
    layer.body.querySelector('[data-again]')?.addEventListener('click', drawAmount);
    layer.body.querySelectorAll('[data-compare]').forEach((b) => b.addEventListener('click', () => drawCompare(candidates.find((c) => c.id === Number(b.dataset.compare)))));
  }

  function drawCompare(c) {
    const { target } = found;
    const suggested = payment?.payment_kind || KINDS.map(([k]) => k).find((k) => k === c.category || (k === 'Full Balance' && c.category === 'Full Payment')) || 'Installment';
    const line = (name, a, b) => `<tr><th scope="row">${name}</th><td>${a}</td><td>${b}</td></tr>`;
    step(`
      <div class="table-wrap"><table class="compare-table">
        <thead><tr><td></td><th scope="col">Recorded Income</th><th scope="col">This Reservation</th></tr></thead><tbody>
          ${line('Amount', esc(exactPhp(c.amount_php)), esc(exactPhp(target.amount_php)))}
          ${line('Account', esc(c.account_name), esc(accounts.find((a) => a.id === target.account_id)?.name || ''))}
          ${line('Date', formatDate(c.tx_date), formatDate(target.paid_date))}
          ${line('From', esc(c.payee || 'Not filled in'), esc(r.buyer_name))}
          ${line('Cat', esc(c.cats.join(', ') || 'Unassigned'), esc(r.cat_name))}
          ${line('Category', esc(categoryName(c.category)), 'Set by the kind of payment below')}
          ${line('Source', esc(c.source), 'Reservation')}
        </tbody></table></div>
      <form novalidate>
        ${selectField('payment_kind', 'Kind of Payment', KINDS, suggested)}
        <p>The income keeps its amount, account and date of ${formatDate(c.tx_date)}. It is assigned to ${esc(r.cat_name)} and counted as verified. After this it can only be changed here.</p>
        <div class="layer-buttons"><button type="submit" class="btn btn-primary">Confirm Match</button><button type="button" class="btn btn-quiet" data-back-list>Back</button><span class="save-state" role="status"></span></div>
      </form>`);
    const form = layer.body.querySelector('form');
    const status = form.querySelector('.save-state');
    const { save } = saver({ record: r, onChecking: () => { status.textContent = 'Checking save status...'; } });
    form.querySelector('[data-back-list]').addEventListener('click', drawList);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = form.querySelector('[type="submit"]');
      button.disabled = true;
      clearLayerError(layer);
      try {
        await save(`${RESERVATIONS}/${r.id}/${payment ? `payments/${payment.id}/` : ''}match`, {
          body: {
            transaction_id: c.id, expected_transaction_version: c.row_version, payment_kind: form.elements.payment_kind.value,
            ...(payment ? { expected_payment_version: payment.row_version } : { amount_php: target.amount_php, account_id: target.account_id })
          }
        });
        layer.close();
        toast('Income matched. Nothing was recorded twice.');
        reload();
      } catch (err) {
        button.disabled = false;
        showLayerError(layer, err.message, err.status === 409 ? [{ label: 'Reload Latest', onClick: () => { layer.close(); reload(); } }] : []);
      }
    });
  }

  if (payment) load();
  else drawAmount();
}

export async function renderReservationDetail({ root, state, isStale }, id) {
  const url = `${RESERVATIONS}/${id}`;
  let r;
  let accounts;

  // ---------- Forms ----------

  const paymentForm = () => openForm({
    title: 'Record a Payment',
    submitLabel: 'Record Payment',
    record: r,
    reload: load,
    fields: `
      <div class="form-grid">
        ${selectField('payment_kind', 'Kind', KINDS, r.payments.some((p) => !p.is_void) ? 'Installment' : 'Reservation Fee')}
        ${moneyField('amount_php', 'Amount Received', '', { required: true, hint: `Up to ${esc(exactPhp(r.unallocated_php))} is not covered by a payment yet.` })}
        ${selectField('account_id', 'Received In', accountOptions(accounts))}
        ${field('paid_date', 'Date Received', `type="date" required max="${todayLocal()}"`, todayLocal())}
        ${field('notes', 'Note (optional)', 'type="text" maxlength="240"', '', '', true)}
      </div>
      ${checkField('verify_now', 'I have checked that the money arrived. Record it as income now.')}
      <p class="muted small">Without this it stays pending, and does not count as income or as paid. If you already recorded this money in Finances, use Match Existing Income instead.</p>`,
    onSubmit: async (data, { save }) => {
      const verify = data.has('verify_now');
      await save(`${url}/payments`, {
        body: {
          payment_kind: data.get('payment_kind'), amount_php: parseMoney(data.get('amount_php')), account_id: Number(data.get('account_id')),
          paid_date: data.get('paid_date'), notes: data.get('notes').trim(), verify_now: verify
        }
      });
      return verify ? 'Payment verified and recorded as income.' : 'Payment recorded as pending.';
    }
  });

  const detailsForm = () => openForm({
    title: 'Edit Reservation',
    submitLabel: 'Save Reservation',
    record: r,
    reload: load,
    fields: `
      <div class="form-grid">
        ${field('buyer_name', 'Buyer Name', 'type="text" required maxlength="100" autocomplete="off"', r.buyer_name)}
        ${field('buyer_contact', 'Buyer Contact (optional)', 'type="text" maxlength="120" autocomplete="off"', r.buyer_contact)}
        ${moneyField('agreed_price_php', 'Agreed Price', plainAmount(r.agreed_price_php), { required: true })}
        ${moneyField('reservation_fee_php', 'Expected Reservation Fee', plainAmount(r.reservation_fee_php), { required: true })}
        ${selectField('payment_plan', 'Payment Plan', [['Installment', 'Installment'], ['Full', 'Full Payment']], r.payment_plan)}
        ${r.status === 'Completed' ? field('release_date', 'Handover Date', `type="date" required max="${todayLocal()}"`, r.release_date) : ''}
      </div>`,
    onSubmit: async (data, { save }) => {
      const body = Object.fromEntries([...data].map(([k, v]) => [k, v.trim()]));
      await save(url, { method: 'PATCH', body: { ...body, agreed_price_php: parseMoney(body.agreed_price_php), reservation_fee_php: parseMoney(body.reservation_fee_php) } });
      return 'Reservation saved.';
    }
  });

  const scheduleForm = () => openForm({
    title: 'Handover Details',
    submitLabel: 'Save Handover Details',
    record: r,
    reload: load,
    fields: `
      <div class="form-grid">
        ${field('release_date', 'Date', 'type="date" required', r.release_date)}
        ${field('release_time', 'Time', 'type="text" maxlength="40"', r.release_time, 'For example 1:30 PM.')}
        ${field('meetup_location', 'Meetup or Delivery Place', 'type="text" maxlength="160"', r.meetup_location, '', true)}
        ${textField('meetup_notes', 'Notes (optional)', r.meetup_notes, { max: 400 })}
      </div>`,
    onSubmit: async (data, { save }) => {
      await save(`${url}/schedule`, { method: 'PATCH', body: Object.fromEntries([...data].map(([k, v]) => [k, v.trim()])) });
      return 'Handover details saved.';
    }
  });

  const followUpForm = () => openForm({
    title: 'Next Follow-Up',
    submitLabel: 'Save Follow-Up',
    record: r,
    reload: load,
    fields: `
      ${field('next_follow_up_date', 'Remind Me On', 'type="date"', r.next_follow_up_date, 'Leave empty for no reminder.')}
      ${textField('follow_up_note', 'What About (optional)', r.follow_up_note, { max: 240, hint: 'Only you see this.' })}`,
    onSubmit: async (data, { save }) => {
      await save(url, { method: 'PATCH', body: { next_follow_up_date: data.get('next_follow_up_date') || null, follow_up_note: data.get('follow_up_note').trim() } });
      return data.get('next_follow_up_date') ? 'Follow-up saved.' : 'No follow-up is set.';
    }
  });

  const completeForm = () => {
    const unpaid = r.remaining_balance_php > 0;
    const young = r.checklist.age.state !== 'Ready';
    const today = todayLocal();
    openForm({
      title: 'Complete Handover',
      submitLabel: unpaid ? 'Complete Unpaid Handover' : 'Complete Handover',
      record: r,
      reload: load,
      fields: `
        ${unpaid ? `<p class="notice notice-warn"><strong>${esc(formatPhp(r.remaining_balance_php))} is not paid yet.</strong> ${r.pending_paid_php > 0 ? `${esc(formatPhp(r.pending_paid_php))} is waiting to be verified. ` : ''}You can still record that ${esc(r.cat_name)} went home. The unpaid amount stays visible here.</p>` : ''}
        ${young ? `<p class="notice notice-warn">${r.checklist.age.state === 'Unknown' ? 'The age is not known.' : `${esc(r.cat_name)} is ${r.cat_age_days} days old. Your minimum is ${r.checklist.age.min_days} days.`}</p>` : ''}
        <p>${esc(r.cat_name)} becomes Rehomed. You can undo this later.</p>
        ${field('release_date', 'Date of Handover', `type="date" required max="${today}"`, r.release_date && r.release_date <= today ? r.release_date : today, 'The day it really happened.')}`,
      onSubmit: async (data, { save }) => {
        await save(`${url}/complete`, { body: { release_date: data.get('release_date') } });
        return `${r.cat_name} went home.`;
      }
    });
  };

  const cancelForm = () => {
    const refund = r.verified_paid_php > 0;
    openForm({
      title: refund ? 'Refund and Cancel' : 'Cancel Reservation',
      submitLabel: refund ? `Refund ${formatPhp(r.verified_paid_php)} and Cancel` : 'Cancel Reservation',
      record: r,
      reload: load,
      fields: `
        <dl class="info-list">
          ${row('Verified payments, refunded in full', amount(r.verified_paid_php))}
          ${r.pending_paid_php > 0 ? row('Pending payments, not refunded', amount(r.pending_paid_php)) : ''}
          ${row(`${esc(r.cat_name)} becomes`, 'Available')}
        </dl>
        ${refund ? `<p>This records one Refund expense. Send the money yourself; Furvice does not transfer it.</p>
          <div class="form-grid">${selectField('account_id', 'Refund From', accountOptions(accounts), r.payments.find((p) => !p.is_void && p.verified)?.account_id)}
            ${field('refund_date', 'Refund Date', `type="date" required max="${todayLocal()}"`, todayLocal())}</div>` : ''}
        ${field('reason', 'Reason', 'type="text" required maxlength="240"')}`,
      onSubmit: async (data, { save }) => {
        await save(`${url}/refund-cancel`, { body: { reason: data.get('reason').trim(), ...(refund ? { account_id: Number(data.get('account_id')), refund_date: data.get('refund_date') } : {}) } });
        return refund ? 'Reservation cancelled and refund recorded.' : 'Reservation cancelled.';
      }
    });
  };

  // ---------- Drawing ----------

  const open = () => r.status === 'Confirmed';

  const paymentRow = (p) => {
    const entry = `/owner/finances/ledger/entry/${p.linked_transaction_id}`;
    const status = p.is_void ? `Void${p.void_reason ? `: ${esc(p.void_reason)}` : ''}` : p.verified ? 'Verified' : 'Pending, not checked yet';
    return `
      <li class="ruled-row ${p.is_void ? 'is-void' : ''}"><div class="ruled-main"><strong>${esc(p.payment_kind)}</strong>
        <span class="ruled-note">${formatDate(p.paid_date)}, ${esc(p.account_name || p.payment_method)}${p.notes ? `, ${esc(p.notes)}` : ''}</span>
        <span class="ruled-note"><b class="status-word ${p.verified && !p.is_void ? 'positive' : ''}">${status}</b>${p.was_imported ? ', matched to imported income' : ''}${p.linked_transaction_id ? `. <a href="${entry}" data-link="${entry}">View income</a>` : ''}</span></div>
        <strong class="tabular">${esc(formatPhp(p.amount_php))}</strong>
        ${open() && !p.is_void ? `<span class="tx-actions">
          ${p.verified ? '' : `<button type="button" class="btn btn-primary btn-sm" data-verify="${p.id}">Verify Payment</button><button type="button" class="btn btn-outline btn-sm" data-match="${p.id}">Match Existing Income</button>`}
          <button type="button" class="btn btn-danger btn-sm" data-void="${p.id}">Void</button></span>` : ''}</li>`;
  };

  function checklist() {
    const c = r.checklist;
    const mark = (done) => `<span class="check-mark" aria-hidden="true">${done ? icon('check') : ''}</span><span class="visually-hidden">${done ? 'Done:' : ''}</span>`;
    const computed = (done, title, note) => `<li class="${done ? 'is-done' : ''}">${mark(done)}<span><strong>${title}</strong>${done ? '' : ' <span class="muted small">not yet</span>'}<span class="ruled-note">${note}</span></span></li>`;
    const own = (key, title) => `<li class="${c[key].done ? 'is-done' : ''}"><label class="check-label"><input type="checkbox" data-tick="${key}" ${c[key].done ? 'checked' : ''} /><span><strong>${title}</strong>
      <small>${c[key].done ? `Confirmed ${esc(formatInstant(c[key].confirmed_at))}` : 'Tick this yourself once it is done.'}</small></span></label></li>`;
    const age = { Ready: 'Old enough by your minimum age', Unknown: 'Birth date is not known' }[c.age.state] || `${c.age.age_days} days old, your minimum is ${c.age.min_days}${c.age.strict ? '. The handover is blocked until then' : ''}`;
    return `
      <ul class="checklist">
        ${computed(c.paid.done, 'Fully paid', c.paid.done ? 'By verified payments' : `${esc(formatPhp(c.paid.remaining_php))} left${c.paid.pending_php > 0 ? `, of which ${esc(formatPhp(c.paid.pending_php))} is waiting to be verified` : ''}`)}
        ${computed(c.age.done, 'Age', `${age}. This is not a medical check.`)}
        ${computed(c.release.done, 'Date, time and place agreed', c.release.done ? `${formatDate(r.release_date)}, ${esc(r.release_time)}, ${esc(r.meetup_location)}` : 'Fill these in under Handover Details')}
        ${own('records_reviewed', 'Care and health record sheet reviewed')}
        ${own('instructions_prepared', 'Diet, supplies and papers prepared')}
      </ul>`;
  }

  function draw() {
    const catUrl = `/owner/cats/${r.cat_id}`;
    redraw(root, `
      <div class="container reservation-page">
        ${backLink('/owner/reservations', 'Reservations')}
        <header class="page-head"><h1>${esc(r.cat_name)} for ${esc(r.buyer_name)}</h1>
          ${open() ? '<button type="button" class="btn btn-primary" data-complete>Complete Handover</button>' : r.status === 'Completed' ? '<button type="button" class="btn btn-outline" data-reopen>Undo Handover</button>' : ''}
          <p class="muted"><b class="status-word">${esc(r.status)}</b>, reserved ${formatDate(r.reserved_at)}${r.status === 'Completed' ? `, went home ${formatDate(r.release_date)}` : ''}${r.flags.ready_for_handover ? '. <strong class="positive">Ready for handover</strong>' : ''}</p></header>
        ${r.status === 'Completed' && r.remaining_balance_php > 0 ? `<p class="notice notice-warn">${esc(formatPhp(r.remaining_balance_php))} was still unpaid at the handover. Undo the handover to record a payment.</p>` : ''}
        ${r.status === 'Cancelled' ? `<p class="notice notice-info">Cancelled ${esc(formatInstant(r.cancelled_at))}. ${r.cancellation_reason ? `Reason: ${esc(r.cancellation_reason.replace(/\.$/, ''))}.` : ''}${r.refund ? ` Refunded ${esc(formatPhp(r.refund.amount_php))} from ${esc(r.refund.account_name)} on ${formatDate(r.refund.refund_date)}. <a href="/owner/finances/ledger/entry/${r.refund.linked_transaction_id}" data-link="/owner/finances/ledger/entry/${r.refund.linked_transaction_id}">View refund</a>` : ''}</p>` : ''}

        <dl class="profits report-figures">
          <div><dt>Agreed Price</dt><dd class="tabular">${esc(formatPhp(r.agreed_price_php))}</dd></div>
          <div><dt>Verified Payments</dt><dd class="tabular">${esc(formatPhp(r.verified_paid_php))}</dd></div>
          <div><dt>Pending Payments</dt><dd class="tabular">${esc(formatPhp(r.pending_paid_php))}</dd></div>
          ${r.status === 'Cancelled' ? `<div><dt>Refunded</dt><dd class="tabular">${esc(formatPhp(r.refunded_amount_php))}</dd></div>` : `<div><dt>Left to Pay</dt><dd class="tabular">${esc(formatPhp(r.remaining_balance_php))}</dd></div>`}
        </dl>

        <div class="reservation-columns">
          <div>
            <section class="finance-section">
              <div class="section-row"><h2>Payments</h2>${open() && r.unallocated_php > 0 ? '<button type="button" class="btn btn-outline btn-sm" data-pay>Record Payment</button>' : ''}</div>
              ${r.payments.length === 0 ? '<p class="empty-note">No payment is recorded yet.</p>' : `<ul class="ruled-list">${r.payments.map(paymentRow).join('')}</ul>`}
              ${open() && r.unallocated_php > 0 ? '<button type="button" class="text-link" data-match-new>Already recorded as income? Match it here</button>' : ''}
            </section>
            ${open() ? `<section class="finance-section"><h2>Handover Checklist</h2>${checklist()}</section>` : ''}
          </div>
          <div>
            <section class="finance-section">
              <div class="section-row"><h2>Handover Details</h2>${open() ? '<button type="button" class="btn btn-outline btn-sm" data-schedule>Edit</button>' : ''}</div>
              <dl class="info-list">
                ${row('Date', r.release_date ? formatDate(r.release_date) : 'Not agreed yet')}${row('Time', esc(r.release_time || 'Not agreed yet'))}
                ${row('Place', esc(r.meetup_location || 'Not agreed yet'))}${r.meetup_notes ? row('Notes', esc(r.meetup_notes)) : ''}
              </dl>
            </section>
            ${open() ? `<section class="finance-section">
              <div class="section-row"><h2>Follow-Up</h2><button type="button" class="btn btn-outline btn-sm" data-follow>Edit</button></div>
              <p>${r.next_follow_up_date ? `<strong class="${r.flags.follow_up_due ? 'negative' : ''}">${esc(nearDate(r.next_follow_up_date))}</strong>${r.follow_up_note ? `: ${esc(r.follow_up_note)}` : ''}` : 'No follow-up is set.'}</p>
              <button type="button" class="btn btn-quiet btn-sm" data-text>${icon('copy')} Follow-Up Text</button>
            </section>` : ''}
            <section class="finance-section">
              <div class="section-row"><h2>Buyer and Terms</h2>${r.status === 'Cancelled' ? '' : '<button type="button" class="btn btn-outline btn-sm" data-details>Edit</button>'}</div>
              <dl class="info-list">
                ${row('Buyer', esc(r.buyer_name))}${row('Contact', esc(r.buyer_contact || 'Not filled in'))}
                ${row('Expected reservation fee', amount(r.reservation_fee_php))}${row('Payment plan', r.payment_plan === 'Full' ? 'Full Payment' : esc(r.payment_plan))}
                ${row('Cat', `<a href="${catUrl}" data-link="${catUrl}">${esc(r.cat_name)}</a>, ${esc(r.cat_status)}${r.cat_archived ? ', archived' : ''}`)}
              </dl>
            </section>
          </div>
        </div>
        ${open() ? `<div class="record-actions"><button type="button" class="btn btn-danger btn-sm" data-cancel-reservation>${r.verified_paid_php > 0 ? 'Refund and Cancel' : 'Cancel Reservation'}</button></div>` : ''}
        ${changeSection('reservation', r.id)}
      </div>`);

    const on = (name, handler) => root.querySelectorAll(`[data-${name}]`).forEach((el) => el.addEventListener('click', () => handler(r.payments.find((p) => p.id === Number(el.getAttribute(`data-${name}`))))));
    on('complete', completeForm);
    on('reopen', () => act({
      url: `${url}/reopen`, record: r, message: 'Handover undone.', done: load,
      confirm: { title: 'Undo the handover?', message: `The reservation is active again and ${r.cat_name} becomes Reserved. Payments stay as they are.`, confirmLabel: 'Undo Handover' }
    }));
    on('pay', paymentForm);
    on('match-new', () => openMatch({ reservation: r, accounts, reload: load }));
    on('match', (payment) => openMatch({ reservation: r, payment, accounts, reload: load }));
    on('verify', (payment) => act({
      url: `${url}/payments/${payment.id}/verify`, record: r, body: { expected_payment_version: payment.row_version }, message: 'Payment verified and recorded as income.', done: load,
      confirm: {
        title: 'Verify this payment?', confirmLabel: 'Verify Payment',
        message: `Check first that ${formatPhp(payment.amount_php)} arrived in ${payment.account_name}. It is then recorded as income on ${formatDate(payment.paid_date)}. If you already recorded it in Finances, match it instead.`
      }
    }));
    on('void', (payment) => act({
      url: `${url}/payments/${payment.id}`, method: 'DELETE', record: r, body: { expected_payment_version: payment.row_version }, message: 'Payment voided.', done: load,
      confirm: {
        title: 'Void this payment?', confirmLabel: 'Void Payment', danger: true, input: { label: 'Reason', required: true },
        message: payment.verified ? 'Its income entry becomes void too, and the amount counts as unpaid again. This cannot be restored from the Ledger.' : 'It no longer counts as pending.'
      }
    }));
    on('schedule', scheduleForm);
    on('follow', followUpForm);
    on('text', () => openFollowUpText(r, state.user.cattery_name));
    on('details', detailsForm);
    on('cancel-reservation', cancelForm);
    root.querySelectorAll('[data-tick]').forEach((box) => box.addEventListener('change', () => act({
      url: `${url}/checklist`, method: 'PATCH', record: r, body: { checklist: { [box.dataset.tick]: box.checked } }, done: load
    }).then((result) => { if (!result) box.checked = !box.checked; })));
    bindChanges(root);
  }

  async function load() {
    try {
      const [detail, accountsRes] = await Promise.all([apiFetch(url), apiFetch('/api/owner/finances/accounts')]);
      if (isStale()) return;
      r = detail.reservation;
      ({ accounts } = accountsRes);
    } catch (err) {
      if (!r) throw err;
      await showProblem({ title: 'Could Not Reload', message: err.message });
      return;
    }
    draw();
  }
  await load();
}
