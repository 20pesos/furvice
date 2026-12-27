import { renderAccountDetail, renderAccounts } from './accounts.js';
import { renderBudgets } from './budgets.js';
import { renderDebts } from './debts.js';
import { renderGoals } from './goals.js';
import { renderImports } from './imports.js';
import { renderOverview } from './overview.js';
import { renderPlanned } from './planned.js';
import { openRecord } from './record.js';
import { renderReports } from './reports.js';
import { openTransactions } from './transactions.js';

/** Addresses that open over a page instead of being one: the transaction history, and one record of it. */
export function popupFor(address) {
  const { pathname, search } = new URL(address, window.location.origin);
  const record = pathname.match(/^\/owner\/finances\/ledger\/(entry|move)\/(\d+)$/);
  if (record) return (options) => openRecord(record[1], record[2], options);
  return pathname === '/owner/finances/ledger' ? (options) => openTransactions({ query: search, ...options }) : null;
}

export const FINANCE_ROUTES = [
  ['/owner', renderOverview, 'Finances'],
  ['/owner/finances', renderOverview, 'Finances'],
  ['/owner/finances/accounts', renderAccounts, 'Accounts'],
  ['/owner/finances/accounts/:id', renderAccountDetail, 'Account'],
  ['/owner/finances/budgets', renderBudgets, 'Budgets'],
  ['/owner/finances/planned', renderPlanned, 'Planned'],
  ['/owner/finances/goals', renderGoals, 'Goals'],
  ['/owner/finances/debts', renderDebts, 'Debts'],
  ['/owner/finances/reports', renderReports, 'Reports'],
  ['/owner/finances/import', renderImports, 'Import']
];
