import { renderAccountDetail, renderAccounts } from './accounts.js';
import { renderBudgets } from './budgets.js';
import { renderDebts } from './debts.js';
import { renderGoals } from './goals.js';
import { renderImports } from './imports.js';
import { renderLedger } from './ledger.js';
import { renderOverview } from './overview.js';
import { renderPlanned } from './planned.js';
import { renderRecordPage } from './record.js';
import { renderReports } from './reports.js';

export const FINANCE_ROUTES = [
  ['/owner', renderOverview, 'Finances'],
  ['/owner/finances', renderOverview, 'Finances'],
  ['/owner/finances/ledger', renderLedger, 'Ledger'],
  ['/owner/finances/ledger/entry/:id', renderRecordPage('entry'), 'Entry'],
  ['/owner/finances/ledger/move/:id', renderRecordPage('move'), 'Movement'],
  ['/owner/finances/accounts', renderAccounts, 'Accounts'],
  ['/owner/finances/accounts/:id', renderAccountDetail, 'Account'],
  ['/owner/finances/budgets', renderBudgets, 'Budgets'],
  ['/owner/finances/planned', renderPlanned, 'Planned'],
  ['/owner/finances/goals', renderGoals, 'Goals'],
  ['/owner/finances/debts', renderDebts, 'Debts'],
  ['/owner/finances/reports', renderReports, 'Reports'],
  ['/owner/finances/import', renderImports, 'Import']
];
