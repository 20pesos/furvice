import { chooseAccount, currentAccountId } from '../../accountSwitch.js';
import { apiFetch, currentAccount, esc, exactPhp, formatPhp, parseMoney } from '../../api.js';
import { dateTile } from '../../calendar.js';
import { renderBalanceLine } from '../../charts.js';
import { openEntryPopup } from '../../entryPopup.js';
import { act, field, moneyField, openForm, radioField } from '../../forms.js';
import { bindChanges, changeSection } from '../../history.js';
import { icon } from '../../icons.js';
import { askConfirm, showProblem, toast } from '../../layers.js';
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
    ${field('name', 'Name', 'type="text" required maxlength="80"', account?.name)}
    ${account ? '' : moneyField('opening_php', 'Starting Balance', '', { negative: true })}
    ${moneyField('low_balance_php', 'Warn Me Below (optional)', plainAmount(account?.low_balance_php))}`,
  onSubmit: async (data, { save }) => {
    const body = { name: data.get('name').trim(), low_balance_php: parseMoney(data.get('low_balance_php')) };
    if (!account) body.opening_php = parseMoney(data.get('opening_php'));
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

const lowNote = (a) => (a.low_balance_php !== null && a.balance_php < a.low_balance_php ? `<span class="negative">Below ${esc(formatPhp(a.low_balance_php))}</span>` : '');

/** Makes an account the one that is looked at everywhere. */
async function switchTo(id, name, done) {
  try {
    await chooseAccount(id);
    toast(`Now showing ${name}.`);
    done();
  } catch (err) {
    await showProblem({ message: err.message });
  }
}

export const renderAccounts = page({
  title: 'Accounts',
  button: 'New Account',
  fetch: () => apiFetch(`${FINANCES}/accounts`),
  draw: ({ accounts, transfers }) => {
    const current = currentAccountId();
    const total = accounts.reduce((sum, a) => sum + Math.round(a.balance_php * 100), 0) / 100;
    const row = (a) => `
      <li class="wallet ${a.id === current ? 'is-current' : ''} ${a.is_archived ? 'is-quiet' : ''}">
        <a class="wallet-main" href="${ACCOUNTS}/${a.id}" data-link="${ACCOUNTS}/${a.id}"><strong>${esc(a.name)}</strong>
          <span class="wallet-balance tabular">${signedMoney(a.balance_php)}</span>${a.is_archived ? '<small>Archived</small>' : lowNote(a) ? `<small>${lowNote(a)}</small>` : ''}</a>
        ${a.id === current ? `<span class="wallet-state">${icon('check')} Current</span>` : a.is_archived ? '' : `<button type="button" class="btn btn-outline btn-sm" data-use="${a.id}" aria-label="Switch to ${esc(a.name)}">Switch</button>`}
      </li>`;
    return `
      <ul class="wallets">
        ${accounts.map(row).join('')}
        ${accounts.length > 1 ? `
          <li class="wallet ${current === null ? 'is-current' : ''}"><span class="wallet-main"><strong>All Accounts</strong><span class="wallet-balance tabular">${signedMoney(total)}</span></span>
            ${current === null ? `<span class="wallet-state">${icon('check')} Current</span>` : '<button type="button" class="btn btn-outline btn-sm" data-use="0" aria-label="Switch to all accounts">Switch</button>'}</li>` : ''}
      </ul>
      ${accounts.length < 2 ? '' : `
        <section class="finance-section">
          <div class="section-row"><h2>Transfers</h2><button type="button" class="btn btn-outline" data-transfer>${icon('transfer')} Transfer Money</button></div>
          ${transfers.length === 0 ? '<p class="muted">No transfers yet.</p>' : `
            <ul class="day-list">${transfers.slice(0, 5).map((t) => `
              <li class="${t.is_void ? 'is-void' : ''}"><a class="tx-line" href="/owner/finances/ledger/move/${t.id}" data-link="/owner/finances/ledger/move/${t.id}">${dateTile(t.tx_date)}
                <span class="tx-text"><strong>${esc(t.from_name)} to ${esc(t.to_name)}${t.is_void ? ' <b class="status-word negative">Void</b>' : ''}</strong>${t.note ? `<small>${esc(t.note)}</small>` : ''}</span>
                <span class="tx-amount tabular">${esc(formatPhp(t.amount_php))}</span></a></li>`).join('')}</ul>
            ${transfers.length > 5 ? '<a class="text-link" href="/owner/finances/ledger?kind=Transfer" data-link="/owner/finances/ledger?kind=Transfer">Transaction History</a>' : ''}`}
        </section>`}`;
  },
  bind: ({ data, load, on, saved }) => {
    on('new', () => accountForm(null, load));
    on('transfer', () => openEntryPopup({ transfer: true, onSaved: saved }));
    on('use', (id) => switchTo(id || null, id ? data.accounts.find((a) => a.id === id).name : 'all accounts', load));
  }
});

export const renderAccountDetail = page({
  title: ({ account }) => esc(account.name),
  parent: [ACCOUNTS, 'Accounts'],
  fetch: async (id) => {
    const [detail, ledger] = await Promise.all([apiFetch(`${FINANCES}/accounts/${id}`), apiFetch(`${FINANCES}/ledger?account=${id}&limit=5`)]);
    return { ...detail, recent: ledger.items };
  },
  draw: ({ account: a, references, recent }) => {
    const c = a.components;
    const part = (name, value) => (value === 0 ? '' : `<div><dt>${name}</dt><dd class="tabular">${signedMoney(value)}</dd></div>`);
    return `
      <div class="account-summary">
        <div><p class="balance-figure tabular">${signedMoney(a.balance_php)}</p>
          ${a.is_archived ? '<p class="muted">Archived</p>' : a.id === currentAccountId() ? `<p class="wallet-state">${icon('check')} Current account</p>` : '<button type="button" class="btn btn-primary" data-use>Switch to This Account</button>'}
          ${lowNote(a) ? `<p>${lowNote(a)}</p>` : ''}
          <div class="record-actions">
            <a class="btn btn-outline btn-sm" href="${ledgerOf(a.id)}" data-link="${ledgerOf(a.id)}">${icon('history')} Transaction History</a>
            ${a.is_archived ? '' : `<button type="button" class="btn btn-outline btn-sm" data-transfer>${icon('transfer')} Transfer</button>`}
            <details class="row-menu"><summary aria-label="More for this account">${icon('more')}</summary><span class="menu-list">
              <button type="button" class="btn btn-quiet btn-sm" data-edit>Edit Account</button>
              <button type="button" class="btn btn-quiet btn-sm" data-adjust>Correct Balance</button>
              <button type="button" class="btn btn-quiet btn-sm" data-archive>${a.is_archived ? 'Use Again' : 'Archive Account'}</button>
              <button type="button" class="btn btn-danger btn-sm" data-delete>Delete Account</button></span></details>
          </div></div>
        <dl class="info-list">
          ${part('Opening balance', c.opening_php)}${part('Income', c.income_php)}${part('Expenses', -Math.abs(c.expense_php))}
          ${part('Transfers', c.transfers_php)}${part('Loans', c.loans_php)}
          ${a.low_balance_php === null ? '' : `<div><dt>Warns below</dt><dd class="tabular">${esc(formatPhp(a.low_balance_php))}</dd></div>`}
        </dl>
      </div>
      ${a.is_archived && references.plans.length + references.templates.length > 0 ? `<p class="notice notice-warn">Still used by ${esc([...references.plans, ...references.templates].map((r) => r.name).join(', '))}.</p>` : ''}
      <section class="finance-section"><h2>Last 90 Days</h2><div data-trend></div></section>
      <section class="finance-section">
        <h2>Latest</h2>
        ${recent.length === 0 ? '<p class="muted">Nothing yet.</p>' : `
          <ul class="day-list">${recent.map((i) => `
            <li><a class="tx-line" href="${recordUrl(i)}" data-link="${recordUrl(i)}">${dateTile(i.tx_date)}${recordIcon(i)}
              <span class="tx-text"><strong>${esc(i.movement || categoryName(i.category))}</strong>${i.description ? `<small>${esc(i.description)}</small>` : ''}</span>
              <span class="tx-amount tabular ${i.impact_php > 0 ? 'positive' : ''}">${i.impact_php > 0 ? '+' : ''}${esc(formatPhp(i.impact_php))}</span></a></li>`).join('')}</ul>`}
      </section>
      ${changeSection('account', a.id)}`;
  },
  bind: ({ root, data, load, on, saved, ctx }) => {
    const { account } = data;
    renderBalanceLine(root.querySelector('[data-trend]'), data.balance_trend, `Balance of ${account.name}`);
    bindChanges(root);
    on('use', () => switchTo(account.id, account.name, load));
    on('transfer', () => openEntryPopup({ transfer: true, onSaved: saved }));
    on('adjust', () => adjustForm(account, load));
    on('edit', () => accountForm(account, load));
    on('archive', () => toggleArchive(account, load));
    on('delete', () => deleteAccount(account, (result) => {
      if (!result) {
        load();
        return;
      }
      if (currentAccountId() === account.id) currentAccount(null);
      ctx.navigate(ACCOUNTS);
    }));
  }
});
