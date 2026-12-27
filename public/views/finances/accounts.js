import { apiFetch, esc, exactPhp, formatDate, formatPhp, parseMoney } from '../../api.js';
import { renderBalanceLine } from '../../charts.js';
import { openEntryPopup } from '../../entryPopup.js';
import { act, bindChips, chipField, field, moneyField, openForm, radioField, readChips } from '../../forms.js';
import { bindChanges, changeSection } from '../../history.js';
import { icon } from '../../icons.js';
import { askConfirm, showProblem } from '../../layers.js';
import { FINANCES, categoryName, plainAmount, signedMoney } from '../../money.js';
import { page } from './page.js';
import { recordIcon, recordUrl } from './record.js';

const ACCOUNTS = '/owner/finances/accounts';
const ledgerOf = (id) => `/owner/finances/ledger?account=${id}`;

const accountForm = (account, reload) => openForm({
  title: account ? 'Edit Account' : 'New Account',
  submitLabel: account ? 'Save Account' : 'Add Account',
  record: account,
  reload,
  fields: `
    ${field('name', 'Name', 'type="text" required maxlength="80"', account?.name, 'For example GCash Operations, BPI Cattery or Cash Box.')}
    ${account ? '' : chipField('kind', 'Kind', ['GCash', 'Bank Transfer', 'Cash'], ['GCash'])}
    ${account ? '' : moneyField('opening_php', 'Opening Balance', '', { negative: true, hint: 'What was in it before your first entry here.' })}
    ${moneyField('low_balance_php', 'Warn Me Below (optional)', plainAmount(account?.low_balance_php))}`,
  onReady: (form) => bindChips(form, 'kind'),
  onSubmit: async (data, { save, form }) => {
    const body = { name: data.get('name').trim(), low_balance_php: parseMoney(data.get('low_balance_php')) };
    if (!account) Object.assign(body, { kind: readChips(form, 'kind')[0], opening_php: parseMoney(data.get('opening_php')) });
    await save(`${FINANCES}/accounts${account ? `/${account.id}` : ''}`, { method: account ? 'PATCH' : 'POST', body });
    return account ? 'Account saved.' : 'Account added.';
  }
});

const adjustForm = (account, reload) => openForm({
  title: `Correct ${account.name}`,
  submitLabel: 'Correct Balance',
  record: account,
  reload,
  fields: `
    <p>Furvice shows <strong class="tabular">${esc(exactPhp(account.balance_php))}</strong>. Enter what is really there.</p>
    ${moneyField('balance_php', 'Real Balance', '', { required: true, negative: true })}
    <p class="tabular" data-difference role="status"></p>
    ${radioField('method', 'How to Correct It', [
      ['record', 'Record the difference', 'Adds Other Income or an Other Expense that is not related to any cat. Your cash margin changes.'],
      ['opening', 'Change the opening balance', 'Your cash margin stays the same, but earlier balances in charts change.']
    ], 'record')}
    ${field('reason', 'Reason', 'type="text" required maxlength="160"', '', 'Kept in the change log, for example "Counted the cash box".')}`,
  onReady: (form) => form.elements.balance_php.addEventListener('input', () => {
    const value = parseMoney(form.elements.balance_php.value);
    const difference = value === null || Number.isNaN(value) ? null : Math.round((value - account.balance_php) * 100) / 100;
    form.querySelector('[data-difference]').textContent = difference === null ? '' : difference === 0 ? 'Already correct.' : `Difference: ${difference > 0 ? '+' : ''}${exactPhp(difference)}`;
  }),
  onSubmit: async (data, { save }) => {
    const { difference_php: difference } = await save(`${FINANCES}/accounts/${account.id}/adjust`, {
      body: { balance_php: parseMoney(data.get('balance_php')), method: data.get('method'), reason: data.get('reason').trim() }
    });
    return `Balance corrected by ${exactPhp(difference)}.`;
  }
});

/** Archiving asks twice when plans or templates still use the account, and names them. */
async function toggleArchive(account, done) {
  const url = `${FINANCES}/accounts/${account.id}`;
  if (account.is_archived) {
    act({ url, method: 'PATCH', record: account, body: { is_archived: false }, message: 'Account is in use again.', done });
    return;
  }
  let references;
  try {
    ({ references } = await apiFetch(url));
  } catch (err) {
    await showProblem({ message: err.message });
    return;
  }
  const names = [...references.plans.map((p) => `planned payment "${p.name}"`), ...references.templates.map((t) => `template "${t.name}"`)];
  const ok = await askConfirm({
    title: `Archive ${account.name}?`,
    message: 'No new entries can use it. Its records stay, and its balance still counts in Total Cash.',
    details: names.length === 0 ? '' : `<p class="notice notice-warn">Still used by ${esc(names.join(', '))}. Until you choose another account there, ${names.length === 1 ? 'it' : 'they'} will need attention and nothing is recorded.</p>`,
    confirmLabel: names.length === 0 ? 'Archive Account' : 'Archive Anyway'
  });
  if (ok) act({ url, method: 'PATCH', record: account, body: { is_archived: true, confirm_references: names.length > 0 }, message: 'Account archived.', done });
}

const deleteAccount = (account, done) => act({
  url: `${FINANCES}/accounts/${account.id}`, method: 'DELETE', record: account, message: 'Account deleted.', done,
  confirm: { title: `Delete ${account.name}?`, message: 'Only an account without any records can be deleted. Archive it otherwise.', confirmLabel: 'Delete Account', danger: true }
});

const lowNote = (a) => (a.low_balance_php !== null && a.balance_php < a.low_balance_php ? `<span class="negative">Below your warning of ${esc(formatPhp(a.low_balance_php))}</span>` : '');

export const renderAccounts = page({
  title: 'Accounts',
  intro: 'Where your money is. Reservation payments go to the first account of their kind unless you choose another.',
  button: 'New Account',
  fetch: () => apiFetch(`${FINANCES}/accounts`),
  draw: ({ accounts, transfers }) => `
    <ul class="ruled-list">
      ${accounts.map((a) => `
        <li class="account-row ${a.is_archived ? 'is-quiet' : ''}">
          ${icon(a.kind)}
          <div class="ruled-main"><a class="row-link" href="${ACCOUNTS}/${a.id}" data-link="${ACCOUNTS}/${a.id}"><strong>${esc(a.name)}</strong></a>
            <span class="ruled-note">${[a.is_archived ? 'Archived' : a.kind === a.name ? '' : esc(a.kind), lowNote(a)].filter(Boolean).join(', ')}</span></div>
          <strong class="account-balance tabular">${signedMoney(a.balance_php)}</strong>
        </li>`).join('')}
      <li class="account-row account-total"><span></span><strong class="ruled-main">Total Cash</strong><strong class="account-balance tabular">${signedMoney(accounts.reduce((sum, a) => sum + Math.round(a.balance_php * 100), 0) / 100)}</strong></li>
    </ul>
    <section class="finance-section">
      <div class="section-row"><h2>Transfers</h2><button type="button" class="btn btn-outline" data-transfer>Transfer Money</button></div>
      ${transfers.length === 0 ? '<p class="muted">No transfers yet. Moving money between your accounts does not count as income or an expense.</p>' : `
        <ul class="ruled-list">${transfers.slice(0, 10).map((t) => `
          <li class="ruled-row ${t.is_void ? 'is-void' : ''}">
            <div class="ruled-main"><a class="row-link" href="/owner/finances/ledger/move/${t.id}" data-link="/owner/finances/ledger/move/${t.id}"><strong>${esc(t.from_name)} to ${esc(t.to_name)}</strong></a>
              <span class="ruled-note">${formatDate(t.tx_date)}${t.note ? `, ${esc(t.note)}` : ''}${t.is_void ? ', <b class="status-word">Void</b>' : ''}</span></div>
            <span class="tabular">${esc(formatPhp(t.amount_php))}</span>
          </li>`).join('')}</ul>
        ${transfers.length > 10 ? '<a class="text-link" href="/owner/finances/ledger?kind=Transfer" data-link="/owner/finances/ledger?kind=Transfer">All Transfers</a>' : ''}`}
    </section>`,
  bind: ({ load, on, saved }) => {
    on('new', () => accountForm(null, load));
    on('transfer', () => openEntryPopup({ transfer: true, onSaved: saved }));
  }
});

export const renderAccountDetail = page({
  title: ({ account }) => esc(account.name),
  parent: [ACCOUNTS, 'Accounts'],
  fetch: async (id) => {
    const [detail, ledger] = await Promise.all([apiFetch(`${FINANCES}/accounts/${id}`), apiFetch(`${FINANCES}/ledger?account=${id}&limit=10`)]);
    return { ...detail, recent: ledger.items };
  },
  draw: ({ account: a, references, recent }) => {
    const c = a.components;
    const part = (name, value) => `<div><dt>${name}</dt><dd class="tabular">${signedMoney(value)}</dd></div>`;
    return `
      <div class="account-summary">
        <div><p class="balance-figure tabular">${signedMoney(a.balance_php)}</p>
          <p class="muted">${esc(a.kind)}${a.is_archived ? ', archived' : ''}${a.is_default ? '. Receives reservation payments of this kind.' : ''} ${lowNote(a)}</p></div>
        <dl class="info-list">
          ${part('Opening balance', c.opening_php)}${part('Income', c.income_php)}${part('Expenses', -Math.abs(c.expense_php))}
          ${part('Transfers', c.transfers_php)}${part('Loans', c.loans_php)}
          <div><dt>Low balance warning</dt><dd class="tabular">${a.low_balance_php === null ? 'Off' : esc(formatPhp(a.low_balance_php))}</dd></div>
        </dl>
      </div>
      <div class="record-actions">
        ${a.is_archived ? '' : '<button type="button" class="btn btn-outline btn-sm" data-transfer>Transfer Money</button>'}
        <button type="button" class="btn btn-outline btn-sm" data-adjust>Correct Balance</button>
        <button type="button" class="btn btn-outline btn-sm" data-edit>Edit Account</button>
        ${a.is_default ? '' : `<button type="button" class="btn btn-quiet btn-sm" data-archive>${a.is_archived ? 'Use Again' : 'Archive Account'}</button>
          <button type="button" class="btn btn-danger btn-sm" data-delete>Delete Account</button>`}
      </div>
      ${a.is_archived && references.plans.length + references.templates.length > 0 ? `<p class="notice notice-warn">Still used by ${esc([...references.plans, ...references.templates].map((r) => r.name).join(', '))}.</p>` : ''}
      <section class="finance-section"><h2>Balance, Last 90 Days</h2><div data-trend></div></section>
      <section class="finance-section">
        <div class="section-row"><h2>Recent Movements</h2><a class="text-link" href="${ledgerOf(a.id)}" data-link="${ledgerOf(a.id)}">Open in Ledger</a></div>
        ${recent.length === 0 ? '<p class="muted">Nothing has gone through this account yet.</p>' : `
          <ul class="ruled-list">${recent.map((i) => `
            <li class="ruled-row">${recordIcon(i)}
              <div class="ruled-main"><a class="row-link" href="${recordUrl(i)}" data-link="${recordUrl(i)}"><strong>${esc(i.movement || categoryName(i.category))}</strong></a><span class="ruled-note">${formatDate(i.tx_date)}${i.description ? `, ${esc(i.description)}` : ''}</span></div>
              <span class="tabular ${i.impact_php > 0 ? 'positive' : ''}">${i.impact_php > 0 ? '+' : ''}${esc(formatPhp(i.impact_php))}</span></li>`).join('')}</ul>`}
      </section>
      ${changeSection('account', a.id)}`;
  },
  bind: ({ root, data, load, on, saved, ctx }) => {
    const { account } = data;
    renderBalanceLine(root.querySelector('[data-trend]'), data.balance_trend, `Balance of ${account.name}`);
    bindChanges(root);
    on('transfer', () => openEntryPopup({ transfer: true, onSaved: saved }));
    on('adjust', () => adjustForm(account, load));
    on('edit', () => accountForm(account, load));
    on('archive', () => toggleArchive(account, load));
    on('delete', () => deleteAccount(account, (result) => (result ? ctx.navigate(ACCOUNTS) : load())));
  }
});
