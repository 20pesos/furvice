import { apiFetch, currentAccount, esc, formatPhp } from './api.js';
import { icon } from './icons.js';
import { openLayer, showLayerError } from './layers.js';
import { FINANCES } from './money.js';

// The owner is always looking at one account, or at all of them together. The choice is kept with their other
// preferences, so it is the same on every device.

export const currentAccountId = () => currentAccount();

/** The name of what is being looked at. */
export const accountLabel = (accounts, id = currentAccountId()) => accounts.find((a) => a.id === id)?.name || 'All Accounts';

/** The account being looked at, as a button that changes it. */
export const renderAccountSwitch = (accounts) => `
  <button type="button" class="account-switch" data-switch-account aria-haspopup="dialog">
    ${icon('wallet')}<span><span class="visually-hidden">Account: </span>${esc(accountLabel(accounts))}</span>${icon('chevron')}
  </button>`;

/** Saves the choice. Every page reads it from the preferences afterwards. */
export async function chooseAccount(id) {
  await apiFetch('/api/owner/preferences', { method: 'PATCH', body: { current_account_id: id } });
  currentAccount(id);
}

/** Lets the owner pick an account. `onChange` runs after another one was saved. */
export function openAccountSwitch(accounts, onChange) {
  const open = accounts.filter((a) => !a.is_archived || a.id === currentAccountId());
  const total = accounts.reduce((sum, a) => sum + Math.round(a.balance_php * 100), 0) / 100;
  const row = (id, name, balance) => `
    <li><button type="button" class="pick-row" data-pick="${id}" aria-pressed="${(currentAccountId() ?? '') === id}">
      ${icon('wallet')}<span class="pick-name">${esc(name)}</span><span class="tabular ${balance < 0 ? 'negative' : ''}">${esc(formatPhp(balance))}</span>${icon('check')}</button></li>`;
  const layer = openLayer({
    title: 'Choose an Account',
    className: 'layer-narrow',
    body: `
      <ul class="pick-list account-picks">${open.map((a) => row(a.id, a.name, a.balance_php)).join('')}${open.length > 1 ? row('', 'All Accounts', total) : ''}</ul>
      <div class="layer-buttons"><a class="btn btn-outline" href="/owner/finances/accounts" data-link="/owner/finances/accounts">Add or Manage Accounts</a></div>`
  });
  layer.body.querySelectorAll('[data-pick]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = Number(btn.dataset.pick) || null;
    if (id === currentAccountId()) {
      layer.close();
      return;
    }
    try {
      await chooseAccount(id);
      layer.close();
      onChange(id);
    } catch (err) {
      showLayerError(layer, err.message);
    }
  }));
}
