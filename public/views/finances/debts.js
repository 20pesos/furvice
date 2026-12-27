import { apiFetch, esc, exactPhp, formatDate, formatPhp, parseMoney, plural, todayLocal } from '../../api.js';
import { act, bindChips, chipField, field, moneyField, openForm, readChips, selectField } from '../../forms.js';
import { FINANCES, meter, plainAmount } from '../../money.js';
import { groupsOf, page } from './page.js';

const accountField = (accounts) => selectField('account_id', 'Account', [...accounts.filter((a) => !a.is_archived).map((a) => [a.id, a.name]), ['', 'Do not change any balance']], accounts[0]?.id);

/** Says what the form will do to an account, before it is saved. Lending and repaying a loan take money out. */
function showImpact(form, accounts, isOut) {
  const box = form.querySelector('[data-impact]');
  const refresh = () => {
    const amount = parseMoney(form.elements.amount_php.value);
    const account = accounts.find((a) => String(a.id) === form.elements.account_id.value);
    box.textContent = !account ? 'No account balance changes. Only the loan is tracked.'
      : !(amount > 0) ? `${isOut() ? 'Taken from' : 'Added to'} ${account.name}. Not counted as income or an expense.`
        : `${account.name}: ${formatPhp(account.balance_php)} becomes ${formatPhp(Math.round((account.balance_php + (isOut() ? -amount : amount)) * 100) / 100)}. Not counted as income or an expense.`;
  };
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  refresh();
  return refresh;
}

const debtForm = (debt, accounts, reload) => openForm({
  title: debt ? 'Edit Loan' : 'New Loan',
  submitLabel: debt ? 'Save Loan' : 'Record Loan',
  record: debt,
  reload,
  fields: `
    ${debt ? '' : chipField('direction', 'Direction', [{ value: 'Lent', label: 'I Lent' }, { value: 'Borrowed', label: 'I Borrowed' }], ['Lent'])}
    ${field('person', 'With Whom', 'type="text" required maxlength="120"', debt?.person)}
    ${debt ? '' : `${moneyField('amount_php', 'Amount', '', { required: true })}${accountField(accounts)}<p class="muted small" data-impact role="status"></p>`}
    ${field('note', 'What It Was For (optional)', 'type="text" maxlength="240"', debt?.note)}
    <div class="form-grid">
      ${field('debt_date', 'Date', `type="date" required max="${todayLocal()}"`, debt?.debt_date || todayLocal())}
      ${field('due_date', 'Due Date (optional)', 'type="date"', debt?.due_date)}
    </div>`,
  onReady: (form) => {
    if (debt) return;
    let refresh = () => {};
    bindChips(form, 'direction', { onChange: () => refresh() });
    refresh = showImpact(form, accounts, () => readChips(form, 'direction')[0] === 'Lent');
  },
  onSubmit: async (data, { save, form }) => {
    await save(`${FINANCES}/debts${debt ? `/${debt.id}` : ''}`, {
      method: debt ? 'PATCH' : 'POST',
      body: {
        person: data.get('person').trim(), note: data.get('note').trim(), debt_date: data.get('debt_date'), due_date: data.get('due_date') || null,
        ...(debt ? {} : { direction: readChips(form, 'direction')[0], amount_php: parseMoney(data.get('amount_php')), account_id: Number(data.get('account_id')) || null })
      }
    });
    return debt ? 'Loan saved.' : 'Loan recorded.';
  }
});

const moveForm = (debt, effect, accounts, reload) => openForm({
  title: effect === 'Repay' ? `Repayment, ${debt.person}` : `Add to the Loan, ${debt.person}`,
  submitLabel: effect === 'Repay' ? 'Record Repayment' : 'Add to Loan',
  record: debt,
  reload,
  fields: `
    ${moneyField('amount_php', 'Amount', effect === 'Repay' ? plainAmount(debt.left_php) : '', { required: true, hint: effect === 'Repay' ? `${esc(formatPhp(debt.left_php))} is left to repay.` : '' })}
    ${accountField(accounts)}
    <p class="muted small" data-impact role="status"></p>
    ${field('tx_date', 'Date', `type="date" required min="${debt.debt_date}" max="${todayLocal()}"`, todayLocal())}
    ${field('note', 'Note (optional)', 'type="text" maxlength="240"')}`,
  onReady: (form) => showImpact(form, accounts, () => (debt.direction === 'Lent') === (effect === 'Increase')),
  onSubmit: async (data, { save }) => {
    const { left_php: left } = await save(`${FINANCES}/debts/${debt.id}/moves`, {
      body: { effect, amount_php: parseMoney(data.get('amount_php')), account_id: Number(data.get('account_id')) || null, tx_date: data.get('tx_date'), note: data.get('note').trim() }
    });
    return left > 0 ? `${exactPhp(left)} left to repay.` : 'Paid back in full.';
  }
});

const moveWord = (d, m) => (m.debt_effect === 'Repay' ? 'Repaid' : d.direction === 'Lent' ? 'Lent' : 'Borrowed');

const debtRow = (d) => `
  <li class="goal-row">
    <div class="goal-head"><strong>${esc(d.person)}</strong><span class="tabular"><strong>${esc(formatPhp(d.left_php))}</strong> left of ${esc(formatPhp(d.amount_php))}</span></div>
    ${meter(d.amount_php > 0 ? d.repaid_php / d.amount_php : 0, 'ok')}
    <span class="ruled-note">${[d.status === 'Open' ? '' : d.status === 'Paid' ? 'Paid back' : 'Forgiven', d.direction === 'Lent' ? 'You lent' : 'You borrowed', d.note, `since ${formatDate(d.debt_date)}`].filter(Boolean).map(esc).join(', ')}${d.status === 'Open' && d.due_date ? `, <span class="${d.due_date < todayLocal() ? 'negative' : ''}">due ${formatDate(d.due_date)}</span>` : ''}</span>
    ${d.early_moves > 0 ? `<p class="notice notice-warn small">${plural(d.early_moves, 'movement')} ${d.early_moves === 1 ? 'is' : 'are'} dated before the loan itself. ${d.early_moves === 1 ? 'It still counts' : 'They still count'}. Check the dates.</p>` : ''}
    <details id="debt-${d.id}"><summary>${plural(d.moves.length, 'movement')}</summary>
      <ul class="ruled-list">${d.moves.map((m) => `
        <li class="ruled-row ${m.is_void ? 'is-void' : ''}"><div class="ruled-main">${moveWord(d, m)} <span class="tabular">${esc(formatPhp(m.amount_php))}</span>${m.is_void ? ' <b class="status-word">Void</b>' : ''}
            <span class="ruled-note">${formatDate(m.tx_date)}, ${m.account_name ? esc(m.account_name) : 'no account cash impact'}${m.note ? `, ${esc(m.note)}` : ''}${m.is_void && m.void_reason ? `. ${esc(m.void_reason)}` : ''}</span></div>
          <button type="button" class="btn btn-quiet btn-sm" data-${m.is_void ? 'unvoid' : 'void'}="${m.id}">${m.is_void ? 'Restore' : 'Void'}</button></li>`).join('')}</ul></details>
    <span class="tx-actions">
      ${d.is_archived ? '' : d.status === 'Open' ? `
        <button type="button" class="btn btn-outline btn-sm" data-repay="${d.id}">Record Repayment</button>
        <button type="button" class="btn btn-quiet btn-sm" data-more="${d.id}">Add to Loan</button>
        <button type="button" class="btn btn-quiet btn-sm" data-forgive="${d.id}">Forgive</button>`
        : d.status === 'Forgiven' ? `<button type="button" class="btn btn-quiet btn-sm" data-reopen="${d.id}">Reopen</button>` : ''}
      ${d.is_archived ? `<button type="button" class="btn btn-quiet btn-sm" data-unarchive="${d.id}">Use Again</button>` : `
        <button type="button" class="btn btn-quiet btn-sm" data-edit="${d.id}">Edit</button>
        <button type="button" class="btn btn-quiet btn-sm" data-archive="${d.id}">${d.moves.length > 0 ? 'Archive' : 'Delete'}</button>`}
    </span>
  </li>`;

export const renderDebts = page({
  title: 'Debts',
  intro: 'Money you lent or borrowed. It changes your balance, but is not counted as income or an expense.',
  button: 'New Loan',
  fetch: async () => {
    const [{ debts }, { accounts }] = await Promise.all([apiFetch(`${FINANCES}/debts`), apiFetch(`${FINANCES}/accounts`)]);
    return { debts, accounts };
  },
  draw: ({ debts }) => {
    if (debts.length === 0) return '<p class="empty-note">No loans recorded.</p>';
    const shown = debts.filter((d) => !d.is_archived);
    const open = shown.filter((d) => d.status === 'Open');
    return groupsOf([
      ['Owed to You', open.filter((d) => d.direction === 'Lent')], ['You Owe', open.filter((d) => d.direction === 'Borrowed')],
      ['Closed', shown.filter((d) => d.status !== 'Open')], ['Archived', debts.filter((d) => d.is_archived)]
    ]).map(([name, list]) => `<section class="money-group"><h2>${name}</h2><ul class="ruled-list">${list.map(debtRow).join('')}</ul></section>`).join('');
  },
  bind: ({ data, load, on }) => {
    const of = (id) => data.debts.find((d) => d.id === id);
    const moveOf = (id) => data.debts.flatMap((d) => d.moves).find((m) => m.id === id);
    const url = (id) => `${FINANCES}/debts/${id}`;
    on('new', () => debtForm(null, data.accounts, load));
    on('edit', (id) => debtForm(of(id), data.accounts, load));
    on('repay', (id) => moveForm(of(id), 'Repay', data.accounts, load));
    on('more', (id) => moveForm(of(id), 'Increase', data.accounts, load));
    on('reopen', (id) => act({ url: url(id), method: 'PATCH', record: of(id), body: { status: 'Open' }, message: 'Loan is open again.', done: load }));
    on('forgive', (id) => act({
      url: url(id), method: 'PATCH', record: of(id), body: { status: 'Forgiven' }, message: 'Loan closed as forgiven.', done: load,
      confirm: { title: 'Forgive this loan?', message: `The remaining ${formatPhp(of(id).left_php)} is dropped. No account balance changes.`, confirmLabel: 'Forgive Loan' }
    }));
    on('unarchive', (id) => act({ url: url(id), method: 'PATCH', record: of(id), body: { is_archived: false }, message: 'Loan is in use again.', done: load }));
    on('archive', (id) => {
      const d = of(id);
      const used = d.moves.length > 0;
      act({
        url: url(id), method: 'DELETE', record: d, message: used ? 'Loan archived.' : 'Loan deleted.', done: load,
        confirm: used
          ? { title: `Archive the loan with ${d.person}?`, message: 'Its movements stay and keep counting in your balances. It is only moved out of the way.', confirmLabel: 'Archive Loan' }
          : { title: `Delete the loan with ${d.person}?`, message: 'It has no movements.', confirmLabel: 'Delete Loan', danger: true }
      });
    });
    on('void', (id) => act({
      url: `${FINANCES}/moves/${id}/void`, record: moveOf(id), message: 'Movement voided.', done: load,
      confirm: { title: 'Void this movement?', message: 'The loan and any account balance go back to what they were. You can restore it later.', confirmLabel: 'Void Movement', danger: true, input: { label: 'Reason', required: true } }
    }));
    on('unvoid', (id) => act({ url: `${FINANCES}/moves/${id}/restore`, record: moveOf(id), message: 'Movement restored.', done: load }));
  }
});
