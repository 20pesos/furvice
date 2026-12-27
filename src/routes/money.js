import { ownerRoutes } from './ownerRoutes.js';
import { accountDetail, accountReferences, adjustBalance, createAccount, deleteAccount, listAccounts, updateAccount } from '../services/accounts.js';
import { budgetDetail, createBudget, deleteBudget, listBudgets, updateBudget } from '../services/budgets.js';
import { changeSavings, createGoal, deleteGoal, listGoals, updateGoal } from '../services/goals.js';
import {
  CATEGORY_ICONS, LABEL_COLORS, createLabel, deleteLabel, labelUses, listCategories, listLabels, saveCategory, updateLabel
} from '../services/labels.js';
import { moveDetail } from '../services/ledger.js';
import { createDebt, createTransfer, listDebts, listTransfers, moveDebt, retireDebt, setMoveVoid, updateDebt } from '../services/moves.js';
import { findOwned } from '../services/operations.js';
import {
  createPlan, listPlans, occurrenceByDate, planDetail, postponeOne, recordOne, replaceOne, retirePlan, setPaused, settleDue, skipOne, updatePlan
} from '../services/plans.js';
import { createTemplate, deleteTemplate, duplicateTemplate, listTemplates, orderTemplates, updateTemplate } from '../services/templates.js';
import { workerStatus } from '../services/worker.js';

export function registerMoneyRoutes(router) {
  const route = ownerRoutes(router, '/api/owner/finances');
  const ok = { status: 200 };

  // Accounts
  route('GET', '/accounts', ({ db, owner }) => ({ accounts: listAccounts(db, owner), transfers: listTransfers(db, owner) }));
  route('POST', '/accounts', ({ db, owner, body }) => createAccount(db, owner, body));
  route('GET', '/accounts/:id', ({ db, owner, id, today }) => accountDetail(db, owner, id, today));
  route('GET', '/accounts/:id/references', ({ db, owner, id }) => {
    findOwned(db, 'accounts', owner, id, 'account');
    return accountReferences(db, owner, id);
  });
  route('PATCH', '/accounts/:id', ({ db, owner, id, body }) => updateAccount(db, owner, id, body));
  route('DELETE', '/accounts/:id', ({ db, owner, id, body }) => deleteAccount(db, owner, id, body));
  route('POST', '/accounts/:id/adjust', ({ db, owner, id, body, today }) => adjustBalance(db, owner, id, body, today));

  // Transfers and loan movements: voided rather than deleted, so both sides can come back
  route('POST', '/transfers', ({ db, owner, body, today }) => createTransfer(db, owner, body, today));
  route('DELETE', '/transfers/:id', ({ db, owner, id, body }) => setMoveVoid(db, owner, id, body, true, 'Transfer'));
  route('GET', '/moves/:id', ({ db, owner, id }) => ({ move: moveDetail(db, owner, id) }));
  route('POST', '/moves/:id/void', ({ db, owner, id, body }) => setMoveVoid(db, owner, id, body, true), ok);
  route('POST', '/moves/:id/restore', ({ db, owner, id, body }) => setMoveVoid(db, owner, id, body, false), ok);

  // Labels, and how categories look
  route('GET', '/labels', ({ db, owner }) => ({ labels: listLabels(db, owner), colors: LABEL_COLORS }));
  route('POST', '/labels', ({ db, owner, body }) => createLabel(db, owner, body));
  route('GET', '/labels/:id/uses', ({ db, owner, id }) => {
    findOwned(db, 'labels', owner, id, 'label');
    return labelUses(db, owner, id);
  });
  route('PATCH', '/labels/:id', ({ db, owner, id, body }) => updateLabel(db, owner, id, body));
  route('DELETE', '/labels/:id', ({ db, owner, id, body }) => deleteLabel(db, owner, id, body));
  route('GET', '/categories', ({ db, owner }) => ({ categories: listCategories(db, owner), icons: CATEGORY_ICONS, colors: LABEL_COLORS }));
  route('PATCH', '/categories', ({ db, owner, body }) => saveCategory(db, owner, body));

  // Templates
  route('GET', '/templates', ({ db, owner, today }) => ({ templates: listTemplates(db, owner, today) }));
  route('POST', '/templates', ({ db, owner, body, today }) => createTemplate(db, owner, body, today));
  route('POST', '/templates/order', ({ db, owner, body }) => orderTemplates(db, owner, body), ok);
  route('PATCH', '/templates/:id', ({ db, owner, id, body, today }) => updateTemplate(db, owner, id, body, today));
  route('POST', '/templates/:id/duplicate', ({ db, owner, id }) => duplicateTemplate(db, owner, id));
  route('DELETE', '/templates/:id', ({ db, owner, id, body }) => deleteTemplate(db, owner, id, body));

  // Planned payments
  route('GET', '/planned', ({ db, owner, today }) => ({ planned: listPlans(db, owner, today), worker: workerStatus(db) }));
  route('POST', '/planned', ({ db, owner, body, today }) => createPlan(db, owner, body, today));
  // Records automatic payments that are due. Screens call this once, then read.
  route('POST', '/planned/settle', ({ db, owner, body }) => settleDue(db, owner, { cursor: body.cursor }), ok);
  route('GET', '/planned/:id', ({ db, owner, id, today }) => ({ plan: planDetail(db, owner, id, today) }));
  route('PATCH', '/planned/:id', ({ db, owner, id, body, today }) => updatePlan(db, owner, id, body, today));
  route('POST', '/planned/:id/pause', ({ db, owner, id, body, today }) => setPaused(db, owner, id, body, true, today), ok);
  route('POST', '/planned/:id/resume', ({ db, owner, id, body, today }) => setPaused(db, owner, id, body, false, today), ok);
  route('DELETE', '/planned/:id', ({ db, owner, id, body }) => retirePlan(db, owner, id, body));
  for (const [name, act] of Object.entries({ record: recordOne, skip: skipOne, postpone: postponeOne, replace: replaceOne })) {
    route('POST', `/planned/:id/occurrences/:occurrenceId/${name}`,
      ({ db, owner, id, params, body, today }) => act(db, owner, id, params.occurrenceId, body, today), ok);
  }
  // The older paths name a payment by its due date instead of its id. The same checks apply.
  for (const [name, act] of Object.entries({ confirm: recordOne, skip: skipOne })) {
    route('POST', `/planned/:id/${name}`, ({ db, owner, id, body, today }) => act(db, owner, id, occurrenceByDate(db, owner, id, body.due_date), body, today));
  }

  // Budgets
  route('GET', '/budgets', ({ db, owner, today }) => ({ budgets: listBudgets(db, owner, today) }));
  route('GET', '/budgets/:id', ({ db, owner, id, today }) => ({ budget: budgetDetail(db, owner, id, today) }));
  route('POST', '/budgets', ({ db, owner, body }) => createBudget(db, owner, body));
  route('PATCH', '/budgets/:id', ({ db, owner, id, body, today }) => updateBudget(db, owner, id, body, today));
  route('DELETE', '/budgets/:id', ({ db, owner, id, body }) => deleteBudget(db, owner, id, body));

  // Goals
  route('GET', '/goals', ({ db, owner, today }) => ({ goals: listGoals(db, owner, today) }));
  route('POST', '/goals', ({ db, owner, body, today }) => createGoal(db, owner, body, today));
  route('PATCH', '/goals/:id', ({ db, owner, id, body }) => updateGoal(db, owner, id, body));
  route('POST', '/goals/:id/savings', ({ db, owner, id, body, today }) => changeSavings(db, owner, id, body, today));
  route('DELETE', '/goals/:id', ({ db, owner, id, body }) => deleteGoal(db, owner, id, body));

  // Loans
  route('GET', '/debts', ({ db, owner }) => ({ debts: listDebts(db, owner) }));
  route('POST', '/debts', ({ db, owner, body, today }) => createDebt(db, owner, body, today));
  route('PATCH', '/debts/:id', ({ db, owner, id, body, today }) => updateDebt(db, owner, id, body, today));
  route('POST', '/debts/:id/moves', ({ db, owner, id, body, today }) => moveDebt(db, owner, id, body, today));
  route('DELETE', '/debts/:id', ({ db, owner, id, body }) => retireDebt(db, owner, id, body));
}
