import { mountAgenda, renderDayItem } from '../../agenda.js';
import { apiFetch, esc, formatDate, formatInstant, formatPhp, nearDate, plural, todayLocal } from '../../api.js';
import { longDate, dateTile } from '../../calendar.js';
import { describeSchedule, openEntryPopup } from '../../entryPopup.js';
import { act } from '../../forms.js';
import { bindChanges, changeSection } from '../../history.js';
import { openLayer, showLayerError, toast } from '../../layers.js';
import { FINANCES, categoryIcon, categoryName } from '../../money.js';
import { postponeOccurrence, recordOccurrence, skipOccurrence } from './occurrence.js';
import { groupsOf, page } from './page.js';

const PLANNED = '/owner/finances/planned';
const amountOf = (p) => `${p.entry.tx_type === 'Income' ? '+' : ''}${formatPhp(p.entry.amount_php)}`;

/** The first date something can be done about: one that went wrong, otherwise the next one. */
const actionable = (p) => p.pending.find((o) => o.needs_attention) || p.next_occurrence;

function dueText(o) {
  const moved = o.postponed ? `, first due ${formatDate(o.original_due_date)}` : '';
  return `${nearDate(o.effective_due_date)}${moved}`;
}

const occurrenceButtons = (o, plan, primary) => (o.paused ? '<span class="muted small">Paused</span>' : `
  <button type="button" class="btn ${primary ? 'btn-primary' : 'btn-quiet'} btn-sm" data-record="${o.id}" data-plan="${plan.id}">${o.effective_due_date > todayLocal() ? 'Record Early' : o.needs_attention ? 'Try Again' : 'Record'}</button>
  <button type="button" class="btn btn-quiet btn-sm" data-postpone="${o.id}" data-plan="${plan.id}">Postpone</button>
  <button type="button" class="btn btn-quiet btn-sm" data-skip="${o.id}" data-plan="${plan.id}">Skip</button>`);

function bindOccurrences(root, planOf, reload) {
  const run = { record: recordOccurrence, postpone: postponeOccurrence, skip: skipOccurrence };
  for (const [name, open] of Object.entries(run)) {
    root.querySelectorAll(`[data-${name}]`).forEach((btn) => btn.addEventListener('click', () => {
      const plan = planOf(Number(btn.dataset.plan));
      open({ plan, occurrence: plan.pending.find((o) => o.id === Number(btn.getAttribute(`data-${name}`))) || plan.next_occurrence, reload });
    }));
  }
}

const EVENTS = { Reactivated: 'Schedule set again', Superseded: 'Replaced by a new schedule', Failed: 'Could not be recorded', Replaced: 'Replacement recorded', Upgraded: 'Taken over from the earlier version' };
function eventText(e) {
  const d = e.detail || {};
  const extra = d.note || d.reason || d.error || (d.from ? `${formatDate(d.from)} to ${formatDate(d.to)}` : d.paid_date ? `paid ${formatDate(d.paid_date)}` : '');
  return `${EVENTS[e.event] || e.event}${extra ? `: ${extra}` : ''}`;
}

/** Everything about one plan: its dates, what happened to them, and how to change it. */
async function openPlan(id, reload) {
  const layer = openLayer({ title: 'Planned Payment', className: 'layer-wide', body: '<p class="muted">Loading...</p>' });

  async function load() {
    let p;
    try {
      ({ plan: p } = await apiFetch(`${FINANCES}/planned/${id}`));
    } catch (err) {
      showLayerError(layer, err.message);
      return;
    }
    if (!layer.isOpen) return;
    const changed = () => { load(); reload(); };
    layer.setTitle(p.name);
    const state = (o) => (o.is_legacy ? 'Handled in legacy version' : o.state === 'Recorded' && o.transaction_voided ? 'Recorded, then the entry was voided' : o.state);
    layer.body.innerHTML = `
      <p class="record-amount tabular ${p.entry.tx_type === 'Income' ? 'positive' : ''}">${esc(amountOf(p))}</p>
      <p class="muted">${esc(categoryName(p.entry.category))}, ${esc(p.account_name)}. ${p.next_date ? esc(describeSchedule({ ...p, start_date: p.next_date })) : 'No dates left'}.
        ${p.is_automatic ? 'Recorded automatically.' : 'Asks you first.'}${p.end_date ? ` Ends ${formatDate(p.end_date)}.` : p.end_count ? ` ${plural(Math.max(0, p.end_count - p.done_count), 'payment')} left.` : ''}</p>
      ${p.is_paused ? `<p class="notice notice-info">Paused. ${p.pending_count > 0 ? `The ${plural(p.pending_count, 'waiting date')} below ${p.pending_count === 1 ? 'is' : 'are'} paused too. ` : ''}Nothing new is recorded until you resume it.</p>` : ''}
      ${p.retired_at ? `<p class="notice notice-info">Removed on ${esc(formatInstant(p.retired_at))}. What it recorded stays.</p>` : ''}
      ${p.problem ? `<p class="notice notice-error"><strong>Needs attention.</strong> ${esc(p.problem.message)}</p>` : ''}
      ${p.pending.length === 0 ? '' : `
        <h3>Waiting</h3>
        <ul class="ruled-list">${p.pending.map((o, i) => `
          <li class="ruled-row plan-date"><div class="ruled-main"><strong class="${o.effective_due_date < todayLocal() ? 'negative' : ''}">${dueText(o)}</strong>
            ${o.needs_attention ? `<span class="negative small">Could not be recorded: ${esc(o.last_error)}</span>` : ''}</div>
            <span class="tx-actions">${occurrenceButtons(o, p, i === 0 && o.effective_due_date <= todayLocal())}</span></li>`).join('')}</ul>
        ${p.pending_count > p.pending.length ? `<p class="muted small">And ${p.pending_count - p.pending.length} more.</p>` : ''}`}
      ${p.history.length === 0 ? '' : `
        <h3>Earlier Dates</h3>
        <ul class="ruled-list">${p.history.map((o) => `
          <li class="ruled-row"><div class="ruled-main">${formatDate(o.original_due_date)}<span class="ruled-note">${state(o)}</span></div>
            <span class="tx-actions">${o.transaction_id ? `<a class="text-link" href="/owner/finances/ledger/entry/${o.transaction_id}" data-link="/owner/finances/ledger/entry/${o.transaction_id}">Entry</a>` : ''}
              ${o.transaction_voided && !p.retired_at ? `<button type="button" class="btn btn-quiet btn-sm" data-replace="${o.id}">Record a Replacement</button>` : ''}</span></li>`).join('')}</ul>`}
      ${p.retired_at ? '' : `
        <div class="record-actions">
          <button type="button" class="btn btn-outline btn-sm" data-edit>Edit Plan</button>
          <button type="button" class="btn btn-quiet btn-sm" data-pause>${p.is_paused ? 'Resume Plan' : 'Pause Plan'}</button>
          <button type="button" class="btn btn-danger btn-sm" data-retire>Remove Plan</button>
        </div>`}
      ${p.events.length === 0 ? '' : `<details><summary>What happened</summary><ul class="audit-list">${p.events.map((e) => `<li><span class="muted small tabular">${esc(formatInstant(e.created_at))}</span><span>${esc(eventText(e))}</span></li>`).join('')}</ul></details>`}
      ${changeSection('planned payment', p.id)}`;
    bindChanges(layer.body);
    bindOccurrences(layer.body, () => p, changed);
    layer.body.querySelectorAll('[data-replace]').forEach((btn) => btn.addEventListener('click', () => recordOccurrence({
      plan: p, occurrence: p.history.find((o) => o.id === Number(btn.dataset.replace)), replace: true, reload: changed
    })));
    const on = (name, handler) => layer.body.querySelector(`[data-${name}]`)?.addEventListener('click', handler);
    on('edit', () => editPlan(p, changed));
    on('pause', () => togglePause(p, changed));
    on('retire', () => retirePlan(p, () => { layer.close(); reload(); }));
  }
  await load();
}

function editPlan(plan, reload) {
  openEntryPopup({
    plan,
    onSaved: (message) => {
      if (message) toast(`${message} Dates already recorded or skipped stay as they are.`);
      reload();
    }
  });
}

function togglePause(plan, done) {
  const url = `${FINANCES}/planned/${plan.id}`;
  if (!plan.is_paused) {
    act({
      url: `${url}/pause`, record: plan, message: 'Paused.', done,
      confirm: { title: `Pause ${plan.name}?`, message: `Nothing is recorded or counted as coming up until you resume it.${plan.pending_count > 0 ? ` ${plural(plan.pending_count, 'waiting date')} will be paused too.` : ''} What was recorded stays.`, confirmLabel: 'Pause Plan' }
    });
    return;
  }
  const missed = plan.pending.filter((o) => o.effective_due_date < todayLocal()).length;
  if (missed === 0) act({ url: `${url}/resume`, record: plan, message: 'Resumed.', done });
  else {
    const layer = openLayer({
      title: `Resume ${plan.name}`, className: 'layer-narrow',
      body: `<p>${plural(missed, 'date')} passed while it was paused. What should happen with ${missed === 1 ? 'it' : 'them'}?</p>
        <div class="layer-buttons"><button type="button" class="btn btn-primary" data-keep>Keep ${missed === 1 ? 'It' : 'Them'} as Overdue</button><button type="button" class="btn btn-outline" data-skip-missed>Skip ${missed === 1 ? 'It' : 'Them'}</button></div>`
    });
    const resume = (body) => { layer.close(); act({ url: `${url}/resume`, record: plan, body, message: 'Resumed.', done }); };
    layer.body.querySelector('[data-keep]').addEventListener('click', () => resume({}));
    layer.body.querySelector('[data-skip-missed]').addEventListener('click', () => resume({ missed: 'skip' }));
  }
}

const retirePlan = (plan, done) => act({
  url: `${FINANCES}/planned/${plan.id}`, method: 'DELETE', record: plan, message: 'Planned payment removed.', done,
  confirm: { title: `Remove "${plan.name}"?`, message: `${plan.pending_count > 0 ? `${plural(plan.pending_count, 'waiting date')} will be cancelled. ` : ''}Payments already recorded stay in the history.`, confirmLabel: 'Remove Plan', danger: true }
});

function planRow(p) {
  const o = actionable(p);
  const wrong = p.needs_attention ? o?.last_error || p.problem?.message : p.overdue_count > 1 ? `${p.overdue_count} dates overdue` : '';
  const schedule = p.next_date ? describeSchedule({ ...p, start_date: p.next_date }).split(/ (?:from|on) /)[0] : 'All dates handled';
  return `
    <li class="dated-row">
      ${dateTile(o?.effective_due_date || p.next_date, { tone: o && o.effective_due_date < todayLocal() ? 'is-late' : '' })}
      <button type="button" class="plan-open" data-open="${p.id}">${categoryIcon(p.entry.category)}
        <span class="tx-text"><strong>${esc(p.name)}</strong><small>${esc(schedule)}${p.is_automatic ? ', automatic' : ''}</small>${wrong ? `<small class="negative">${esc(wrong)}</small>` : ''}</span></button>
      <strong class="tabular ${p.entry.tx_type === 'Income' ? 'positive' : ''}">${esc(amountOf(p))}</strong>
      ${p.needs_attention && !p.is_paused ? `<button type="button" class="btn btn-primary btn-sm" data-fix="${p.id}">Fix</button>` : p.is_paused ? `<button type="button" class="btn btn-outline btn-sm" data-resume="${p.id}">Resume</button>` : ''}
    </li>`;
}

export const renderPlanned = page({
  title: 'Planned',
  button: 'New Plan',
  fetch: () => apiFetch(`${FINANCES}/planned`),
  draw: ({ planned }, { state }) => {
    const left = state.settled?.remaining > 0 ? `
      <div class="notice notice-warn"><p>${plural(state.settled.remaining, 'automatic date')} still ${state.settled.remaining === 1 ? 'waits' : 'wait'} to be recorded.</p>
        <button type="button" class="btn btn-outline btn-sm" data-settle>Record the Next Batch</button></div>` : '';
    if (planned.length === 0) return `${left}<p class="empty-note">Nothing planned yet. Add a bill or an income you know is coming.</p>`;
    const active = planned.filter((p) => !p.is_paused && !p.retired_at);
    const calm = active.filter((p) => !p.needs_attention);
    const byDate = (a, b) => (actionable(a)?.effective_due_date || '9').localeCompare(actionable(b)?.effective_due_date || '9');
    return `${left}
      <div data-calendar></div>
      ${groupsOf([
        ['Needs Attention', active.filter((p) => p.needs_attention)],
        ['Running', calm.filter((p) => p.next_date).sort(byDate)],
        ['Paused', planned.filter((p) => p.is_paused && !p.retired_at)],
        ['Finished', calm.filter((p) => !p.next_date)]
      ]).map(([name, list]) => `<section class="finance-section"><h2>${name}</h2><ul class="ruled-list">${list.map(planRow).join('')}</ul></section>`).join('')}`;
  },
  bind: ({ root, data, load, on, ctx }) => {
    const of = (id) => data.planned.find((p) => p.id === id);
    // An automatic plan that is due today is recorded right after it is saved
    const reload = async () => {
      if (!ctx.isStale()) await load();
    };
    const saved = async (message) => {
      if (message) toast(message);
      await ctx.settleDue();
      await reload();
    };
    const box = root.querySelector('[data-calendar]');
    if (box) {
      mountAgenda(box, {
        types: ['planned'], label: 'Planned payments', selected: ctx.day || todayLocal(), isStale: ctx.isStale,
        onDay: (day) => { ctx.day = day; },
        side: (day, items) => `<h3>${longDate(day)}</h3>${items.length === 0 ? '<p class="muted">Nothing planned.</p>' : `<ul class="day-list">${items.map((i) => {
          const plan = of(i.plan_id);
          const o = i.is_done ? null : plan?.pending.find((x) => x.id === i.source_id) || (plan?.next_occurrence?.id === i.source_id ? plan.next_occurrence : null);
          return `${renderDayItem(i).replace(/<\/li>$/, '')}${o ? `<span class="tx-actions day-actions">${occurrenceButtons(o, plan, day <= todayLocal())}</span>` : ''}</li>`;
        }).join('')}</ul>`}`,
        onSide: (panel) => {
          bindOccurrences(panel, of, reload);
          // The plan opens here, without leaving the day
          panel.querySelectorAll('.day-item a').forEach((a) => a.addEventListener('click', (e) => {
            if (e.ctrlKey || e.metaKey || e.shiftKey) return;
            e.preventDefault();
            e.stopPropagation();
            openPlan(Number(new URL(a.href).searchParams.get('plan')), reload);
          }));
        }
      });
    }
    on('new', () => openEntryPopup({ plan: {}, onSaved: saved }));
    on('open', (id) => openPlan(id, reload));
    on('fix', (id) => editPlan(of(id), async () => { await ctx.settleDue(); reload(); }));
    on('resume', (id) => togglePause(of(id), async () => { await ctx.settleDue(); reload(); }));
    on('settle', async (_id, btn) => {
      btn.disabled = true;
      const s = await ctx.settleDue({ cursor: ctx.state.settled?.cursor });
      toast(s.error || `${plural(s.processed, 'entry', 'entries')} recorded.`, Boolean(s.error));
      reload();
    });
    const wanted = Number(new URLSearchParams(window.location.search).get('plan'));
    if (wanted) {
      window.history.replaceState(window.history.state, '', PLANNED);
      openPlan(wanted, reload);
    }
  }
});
