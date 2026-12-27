import { apiFetch, esc, exactPhp, formatDate, nearDate, nowTime, plural, todayLocal } from './api.js';
import { evaluate, formatExpression, hasOperation, pressKey, readExpression } from './calc.js';
import { bindChips, chipField, field, renderChips, saver, showSaveError, staleChoices, textField } from './forms.js';
import { openCatPicker, openGroupEditor } from './groupEditor.js';
import { icon } from './icons.js';
import { openLabelForm } from './labels.js';
import { askConfirm, clearLayerError, openLayer, showLayerError, toast } from './layers.js';
import { EXPENSE_CATEGORIES, FINANCES, INCOME_CATEGORIES, categoryIcon, categoryName } from './money.js';
import { MAX_FILES, attachButton, bindReceipts, readFiles, renderReceipts, uploadReceipts } from './receipts.js';
import { openTemplates } from './templates.js';

const CATEGORIES = { Income: INCOME_CATEGORIES, Expense: EXPENSE_CATEGORIES };
const FREQUENCIES = ['Once', 'Daily', 'Weekly', 'Monthly', 'Yearly'];
const UNITS = { Daily: 'days', Weekly: 'weeks', Monthly: 'months', Yearly: 'years' };
const GROUPING = [
  { mode: 'One Cat', icon: 'cat', hint: 'Choose the cat this expense is for' },
  { mode: 'Group of Cats', icon: 'cats', hint: 'Split evenly between the cats in a group' },
  { mode: 'All Cats', icon: 'allCats', hint: '' },
  { mode: 'Unassigned', icon: 'none', hint: 'Not related to any cat' }
];
const DETAIL_FIELDS = ['description', 'tx_date', 'tx_time', 'payee', 'place', 'label_ids', 'name', 'every', 'start_date', 'end_date', 'end_count', 'frequency', 'note'];

const NUMBER_KEYS = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '.', '0', 'back'];
const OPERATOR_KEYS = [
  { key: '/', icon: 'divide', label: 'Divide' },
  { key: '*', icon: 'times', label: 'Multiply' },
  { key: '-', icon: 'minus', label: 'Minus' },
  { key: '+', icon: 'plus', label: 'Plus' },
  { key: '=', icon: 'equals', label: 'Equals' }
];

/** "Monthly from 5 Jan 2027", "Every 2 weeks from ..." */
export function describeSchedule({ frequency, every, start_date: start }) {
  if (frequency === 'Once') return `Once on ${formatDate(start)}`;
  const count = Number(every);
  return `${count > 1 ? `Every ${count} ${UNITS[frequency]}` : frequency} from ${formatDate(start)}`;
}

/** What a saved entry says about its cats, in the shape a new entry uses. */
const recipeOf = (tx) => ({
  ...tx,
  cat_id: tx.grouping_mode === 'One Cat' ? tx.allocations?.[0]?.cat_id ?? tx.cat_id : null,
  label_ids: tx.label_ids || tx.labels?.filter((l) => !l.is_archived).map((l) => l.id) || []
});

/**
 * The full-screen pop-up for everything that is an income, an expense or a transfer.
 *  tx: edit a recorded entry        copy: start a new entry from a recorded one
 *  plan: a planned payment, {} new  template: a template, {} new
 *  transfer: open on Transfer       context: { cat, category } to begin with, shown and changeable
 */
export async function openEntryPopup({ tx = null, copy = null, plan = null, template = null, transfer: startWithTransfer = false, context = {}, onSaved }) {
  const [{ cats }, groupsRes, accountsRes, labelsRes, { preferences }] = await Promise.all([
    apiFetch('/api/owner/cats'), apiFetch('/api/owner/groups'), apiFetch(`${FINANCES}/accounts`), apiFetch(`${FINANCES}/labels`), apiFetch('/api/owner/preferences')
  ]);
  const catsAtHome = cats.filter((c) => c.status !== 'Rehomed' && !c.is_archived);
  const pickableCats = cats.filter((c) => !c.is_archived);
  let { groups } = groupsRes;
  let { labels } = labelsRes;
  const accounts = accountsRes.accounts.filter((a) => !a.is_archived || a.id === tx?.account_id);
  const accountOf = (id) => accounts.find((a) => a.id === id);
  // A line of a split keeps its amount, account, date and type; everything else about it can change
  const isLine = Boolean(tx?.split_parent_id);
  const isRecipe = Boolean(plan || template);

  let type = startWithTransfer ? 'Transfer' : 'Expense';
  let calc = { expr: '', done: false };
  let typed = null; // what is in the amount box when it is not a valid amount
  let category = { Income: '', Expense: '' };
  // On an edit this stays null until changed, which keeps the cats exactly as they were
  let grouping = tx ? null : { mode: 'Unassigned' };
  let shares = null; // the last preview from the server
  const missing = new Set(); // what a template refers to that is no longer there
  const details = {
    account_id: accountOf(preferences.current_account_id)?.id || accountOf(preferences.last_account_id)?.id || accounts[0].id,
    description: '', payee: '', place: '',
    tx_date: tx?.tx_date || todayLocal(),
    tx_time: tx ? tx.tx_time : nowTime(),
    label_ids: tx ? tx.labels.map((l) => l.id) : []
  };
  const transfer = { from: accountOf(details.account_id), to: null };
  const schedule = {
    name: plan?.name || template?.name || '',
    frequency: plan?.frequency || 'Monthly',
    every: plan?.every || 1,
    start_date: plan?.next_date || todayLocal(),
    end: plan?.end_date ? 'date' : plan?.end_count ? 'count' : 'never',
    end_date: plan?.end_date || '',
    end_count: plan?.end_count ? Math.max(1, plan.end_count - plan.done_count) : 12,
    is_automatic: Boolean(plan?.is_automatic)
  };
  let attachments = tx ? [...tx.attachments] : [];
  let newFiles = [];

  /** Fills the pop-up from a recorded entry, a template or a plan. Notes what cannot be used any more. */
  function fill(entry) {
    type = entry.tx_type;
    category[type] = entry.category;
    calc = entry.amount_php ? { expr: String(entry.amount_php), done: true } : { expr: '', done: false };
    typed = null;
    missing.clear();
    if (accountOf(entry.account_id)) details.account_id = entry.account_id;
    else missing.add('account');
    for (const key of ['description', 'place', 'payee']) details[key] = entry[key] || '';
    if (tx) return;
    details.label_ids = entry.label_ids.filter((id) => labels.some((l) => l.id === id));
    const cat = cats.find((c) => c.id === entry.cat_id);
    const group = groups.find((g) => g.id === entry.group_id && g.cats.length > 0);
    grouping = { mode: 'Unassigned' };
    if (entry.grouping_mode === 'One Cat' && cat) grouping = { mode: 'One Cat', cat };
    else if (entry.grouping_mode === 'Group of Cats' && group) grouping = { mode: 'Group of Cats', group };
    else if (entry.grouping_mode === 'All Cats' && catsAtHome.length > 0) grouping = { mode: 'All Cats' };
    else if (entry.grouping_mode !== 'Unassigned') missing.add('grouping');
  }
  const source = tx || copy || plan?.entry || template?.entry;
  if (source) fill(recipeOf(source));
  if (context.category) category[INCOME_CATEGORIES.includes(context.category) ? 'Income' : 'Expense'] = context.category;
  if (context.cat) grouping = { mode: 'One Cat', cat: context.cat };

  // ---------- The frame ----------

  const TITLES = tx ? (isLine ? 'Edit Split Line' : 'Edit Entry') : plan ? (plan.id ? 'Edit Planned Payment' : 'New Planned Payment')
    : template ? (template.id ? 'Edit Template' : 'New Template') : 'New Entry';
  const saveWords = () => (tx ? 'Save Changes' : plan ? 'Save Plan' : template ? 'Save Template' : type === 'Transfer' ? 'Record Transfer' : `Record ${type}`);
  const draft = () => JSON.stringify([type, calc.expr, typed, category, grouping && [grouping.mode, grouping.cat?.id, grouping.group?.id], details, transfer.from?.id, transfer.to?.id, schedule, newFiles.length]);
  let clean = '';

  const layer = openLayer({
    title: TITLES,
    kind: 'screen',
    className: 'layer-entry',
    isDirty: () => draft() !== clean,
    action: '<button type="button" class="btn btn-primary" data-save></button>',
    onClose: () => {
      document.removeEventListener('keydown', onKeydown);
      newFiles.forEach((f) => URL.revokeObjectURL(f.url));
    },
    body: `
      <div class="entry" data-pane="main">
        <div class="entry-main">
          <div class="entry-types" role="group" aria-label="Type of entry">
            <button type="button" data-type="Income" ${isLine ? 'disabled' : ''}>Income</button>
            <button type="button" data-type="Expense" ${isLine ? 'disabled' : ''}>Expense</button>
            ${tx || isRecipe || copy ? '' : '<button type="button" data-type="Transfer">Transfer</button>'}
          </div>
          <div class="entry-amount field">
            <div class="entry-amount-head">
              <label for="entry-amount">Amount${template ? ' (optional)' : ''}</label>
              ${tx || isRecipe || copy ? '' : '<button type="button" class="text-link entry-templates" data-templates>Use a Template</button>'}
            </div>
            <div class="entry-figures">
              <span class="entry-peso" aria-hidden="true">₱</span>
              <input id="entry-amount" name="amount_php" class="entry-expression tabular" type="text" inputmode="decimal" autocomplete="off" placeholder="0"
                aria-describedby="entry-amount-unit" ${isLine ? 'readonly' : ''} />
              <span class="visually-hidden" id="entry-amount-unit">In Philippine pesos. You can type a sum such as 120+80.</span>
              <span class="entry-result tabular" aria-live="polite"></span>
            </div>
          </div>
          <div class="entry-choices">
            <div class="field"><button type="button" class="entry-choice" name="account_id" data-first ${isLine ? 'disabled' : ''}></button></div>
            <div class="field"><button type="button" class="entry-choice" name="category" data-second></button></div>
            <div class="field" data-grouping-box><button type="button" class="entry-choice" name="grouping_mode" data-third></button></div>
          </div>
          <div class="entry-shares" aria-live="polite"></div>
          <button type="button" class="entry-summary" data-details>
            <span><small>${isRecipe ? 'Name, Schedule and Details' : 'Date and Details'}</small><span class="entry-notes"></span></span>${icon('right')}
          </button>
          <div class="keypad" ${isLine ? 'hidden' : ''}>
            <div class="keypad-numbers">
              ${NUMBER_KEYS.map((k) => `<button type="button" data-key="${k}" ${k === 'back' ? 'aria-label="Delete last digit"' : ''}>${k === 'back' ? icon('backspace') : k}</button>`).join('')}
            </div>
            <div class="keypad-operators">
              ${OPERATOR_KEYS.map((k) => `<button type="button" data-key="${k.key}" aria-label="${k.label}">${icon(k.icon)}</button>`).join('')}
            </div>
          </div>
          ${tx || isRecipe ? '' : '<button type="button" class="btn btn-outline" data-another>Record and Add Another</button>'}
          <p class="save-state" role="status"></p>
        </div>
        <div class="entry-side">
          <button type="button" class="btn btn-quiet btn-sm entry-back" data-back-to-main>${icon('left')} Back to the Amount</button>
          <div class="entry-details"></div>
        </div>
      </div>
    `
  });
  const $ = (selector) => layer.body.querySelector(selector);
  const amountInput = $('#entry-amount');
  const status = $('.save-state');
  const saveBtn = layer.root.querySelector('[data-save]');
  const { save, adopt, renew } = saver({ record: tx || (plan?.id ? plan : null) || (template?.id ? template : null), onChecking: () => { status.textContent = 'Checking save status...'; } });
  const showPane = (pane) => { $('.entry').dataset.pane = pane; };

  // ---------- Who shares it ----------

  const oldGrouping = () => ({ mode: tx.grouping_mode, names: tx.allocations.map((a) => a.cat_name), group: tx.group_name });

  function groupingTitle() {
    if (missing.has('grouping')) return { icon: 'none', title: 'Choose again', note: 'The cat or group is no longer available' };
    if (!grouping) {
      const { mode, names, group } = oldGrouping();
      return { icon: GROUPING.find((g) => g.mode === mode).icon, title: mode === 'One Cat' ? names[0] : mode === 'Group of Cats' ? group || 'Deleted group' : mode, note: names.length > 1 ? plural(names.length, 'cat') : '' };
    }
    const { mode, cat, group } = grouping;
    const count = mode === 'All Cats' ? catsAtHome.length : group?.cats.length;
    return { icon: GROUPING.find((g) => g.mode === mode).icon, title: cat?.name || group?.group_name || mode, note: count ? plural(count, 'cat') : '' };
  }

  let shareTicket = 0;
  let shareTimer = null;
  /** Asks the server for the exact shares, so what is shown is what will be saved. */
  function previewShares(amount) {
    clearTimeout(shareTimer);
    const box = $('.entry-shares');
    const ticket = ++shareTicket;
    if (type !== 'Expense' || missing.has('grouping') || (grouping ? grouping.mode === 'Unassigned' : true)) {
      shares = null;
      box.innerHTML = type === 'Expense' && !grouping && tx.allocations.length > 0
        ? `<p class="muted small">Shared between ${esc(tx.allocations.map((a) => a.cat_name).join(', '))}, as saved.${amount !== tx.amount_php ? ' The new amount is shared again between the same cats.' : ''}</p>` : '';
      return;
    }
    shareTimer = setTimeout(async () => {
      const query = new URLSearchParams({ grouping_mode: grouping.mode });
      if (grouping.cat) query.set('cat_id', grouping.cat.id);
      if (grouping.group) query.set('group_id', grouping.group.id);
      if (amount > 0) query.set('amount_php', amount);
      try {
        const preview = await apiFetch(`${FINANCES}/share-preview?${query}`);
        if (ticket !== shareTicket || !layer.isOpen) return;
        shares = preview;
        box.innerHTML = `
          ${preview.warning ? `<p class="notice notice-warn small">${esc(preview.warning)}</p>` : ''}
          <p class="muted small">${grouping.mode === 'All Cats' ? 'All cats that are yours, not archived and not rehomed. ' : ''}${amount > 0 ? 'Each share:' : 'Shared between:'}</p>
          <ul class="share-list tabular">${preview.cats.map((c) => `<li>${esc(c.name)}${c.share_php === null ? '' : ` <b>${esc(exactPhp(c.share_php))}</b>`}</li>`).join('')}</ul>`;
      } catch (err) {
        if (ticket === shareTicket && layer.isOpen) box.innerHTML = `<p class="negative small">${esc(err.message)}</p>`;
      }
    }, 150);
  }

  // ---------- Drawing ----------

  const choice = (label, pic, title, note = '') => `
    ${pic}<span class="entry-choice-text"><small>${label}</small>${esc(title)}${note ? `<small class="tabular">${esc(note)}</small>` : ''}</span>`;

  const showAmount = () => { amountInput.value = calc.expr ? formatExpression(calc.expr) : ''; };

  function update({ keepAmount = false } = {}) {
    const total = typed === null ? evaluate(calc.expr) : null;
    const isTransfer = type === 'Transfer';
    layer.body.querySelectorAll('[data-type]').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.type === type)));
    saveBtn.textContent = saveWords();

    if (!keepAmount) showAmount();
    amountInput.classList.toggle('long', amountInput.value.length > 11);
    $('.entry-result').textContent = typed === null && hasOperation(calc.expr) && total !== null ? `= ${exactPhp(total)}` : '';
    if ($('[data-templates]')) $('[data-templates]').hidden = isTransfer;

    const files = attachments.length + newFiles.length;
    const when = `${nearDate(details.tx_date)}${details.tx_time ? ` at ${details.tx_time}` : ''}`;
    $('.entry-notes').textContent = [
      isRecipe ? schedule.name : when,
      plan ? describeSchedule(schedule) : '',
      ...(isTransfer ? [] : [details.payee, details.place]),
      details.description,
      ...(isTransfer ? [] : labels.filter((l) => details.label_ids.includes(l.id)).map((l) => l.name)),
      files > 0 && !isRecipe ? plural(files, 'image') : ''
    ].filter(Boolean).join(', ') || 'Nothing added yet';

    const account = (label, a) => choice(label, icon(a ? 'wallet' : 'none'), a ? a.name : 'Choose an account', a ? exactOrHidden(a.balance_php) : '');
    $('[data-grouping-box]').hidden = type !== 'Expense';
    if (isTransfer) {
      $('[data-first]').innerHTML = account('From', transfer.from);
      $('[data-second]').innerHTML = account('To', transfer.to);
    } else {
      $('[data-first]').innerHTML = missing.has('account') ? choice('Account', icon('none'), 'Choose again', 'The saved account is archived') : account('Account', accountOf(details.account_id));
      $('[data-second]').innerHTML = choice('Category', category[type] ? categoryIcon(category[type]) : icon('none'), category[type] ? categoryName(category[type]) : 'Choose a category');
      const g = groupingTitle();
      $('[data-third]').innerHTML = choice('Shared Between', icon(g.icon), g.title, g.note);
    }
    previewShares(total);
  }
  const exactOrHidden = (value) => (preferences.hide_amounts ? 'Balance hidden' : exactPhp(value));

  function changed() {
    clearLayerError(layer);
    update();
  }

  // ---------- Amount: the keypad, or any keyboard ----------

  function press(key) {
    typed = null;
    calc = pressKey(calc, key);
    changed();
  }
  amountInput.addEventListener('input', () => {
    const expr = readExpression(amountInput.value);
    typed = expr === null ? amountInput.value : null;
    calc = { expr: expr || '', done: false };
    clearLayerError(layer);
    update({ keepAmount: true });
  });
  // Only the amount is tidied: redrawing the buttons here would swallow the click that caused the blur
  amountInput.addEventListener('blur', () => {
    if (typed === null) showAmount();
  });
  function onKeydown(e) {
    if (!layer.isTop() || isLine || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target === amountInput) {
      if (e.key === 'Enter' && hasOperation(calc.expr) && typed === null) {
        e.preventDefault();
        press('=');
      }
      return;
    }
    if (e.target.closest?.('input, textarea, select, button, a')) return;
    const key = { Enter: '=', Backspace: 'back', ',': '.', x: '*' }[e.key] || e.key;
    if (/^([0-9.+\-*/=]|back)$/.test(key)) {
      e.preventDefault();
      press(key);
    }
  }
  document.addEventListener('keydown', onKeydown);
  layer.body.querySelectorAll('[data-key]').forEach((btn) => btn.addEventListener('click', () => press(btn.dataset.key)));

  // ---------- Pickers ----------

  function openAccounts(title, onPick) {
    const pop = openLayer({
      title,
      body: `<ul class="pick-list">${accounts.filter((a) => !a.is_archived).map((a) => `
        <li><button type="button" class="pick-row" data-account="${a.id}">
          ${icon('wallet')}<span class="pick-name">${esc(a.name)}<small class="tabular">${esc(exactOrHidden(a.balance_php))}</small></span>
        </button></li>`).join('')}</ul>`
    });
    pop.body.querySelectorAll('[data-account]').forEach((btn) => btn.addEventListener('click', () => {
      pop.close();
      onPick(accountOf(Number(btn.dataset.account)));
      changed();
    }));
  }

  function openCategories() {
    const pop = openLayer({
      title: `${type} Category`,
      body: `<ul class="category-list">${CATEGORIES[type].filter((c) => !plan || type === 'Expense' || c === 'Other Income').map((c) => `
        <li><button type="button" data-value="${esc(c)}" aria-pressed="${c === category[type]}">${categoryIcon(c)}<span>${esc(categoryName(c))}</span></button></li>`).join('')}</ul>
        ${plan && type === 'Income' ? '<p class="muted small">Buyer payments are recorded in Reservations, so they cannot be planned here.</p>' : ''}`
    });
    pop.body.querySelectorAll('[data-value]').forEach((btn) => btn.addEventListener('click', () => {
      category[type] = btn.dataset.value;
      pop.close();
      changed();
    }));
  }

  function setGrouping(value) {
    grouping = value;
    missing.delete('grouping');
    changed();
  }

  function openGroups() {
    const pop = openLayer({
      title: 'Group of Cats',
      body: `
        ${groups.length === 0 ? '<p class="muted">No groups yet. Create one now and use it again for later expenses.</p>' : `
          <ul class="pick-list">${groups.map((g) => `
            <li><button type="button" class="pick-row pick-group" data-group="${g.id}">
              <span class="pick-name">${esc(g.group_name)}<small>${g.cats.length > 0 ? esc(g.cats.map((c) => `${c.name}${c.status === 'Rehomed' ? ' (rehomed)' : c.is_archived ? ' (archived)' : ''}`).join(', ')) : 'No cats yet. Choose to add some.'}</small></span>
            </button></li>`).join('')}</ul>`}
        <div class="layer-buttons"><button type="button" class="btn btn-outline" data-new>Create a Group</button></div>`
    });
    const edit = (group = null) => {
      pop.close();
      openGroupEditor({
        group, cats: pickableCats,
        onSaved: (saved) => {
          groups = group ? groups.map((g) => (g.id === saved.id ? saved : g)) : [...groups, saved];
          if (saved.cats.length > 0) setGrouping({ mode: 'Group of Cats', group: saved });
        }
      });
    };
    pop.body.querySelector('[data-new]').addEventListener('click', () => edit());
    pop.body.querySelectorAll('[data-group]').forEach((btn) => btn.addEventListener('click', () => {
      const group = groups.find((g) => g.id === Number(btn.dataset.group));
      if (group.cats.length === 0) {
        edit(group);
        return;
      }
      pop.close();
      setGrouping({ mode: 'Group of Cats', group });
    }));
  }

  function openGrouping() {
    const current = missing.has('grouping') ? '' : grouping ? grouping.mode : tx.grouping_mode;
    const allHint = catsAtHome.length === 0 ? 'You have no cats at home'
      : `Split evenly between ${plural(catsAtHome.length, 'cat')}: yours, not archived and not rehomed`;
    const pop = openLayer({
      title: 'Shared Between',
      body: `<ul class="pick-list">${GROUPING.map((g) => `
        <li><button type="button" class="pick-row" data-mode="${g.mode}" aria-pressed="${g.mode === current}" ${g.mode === 'All Cats' && catsAtHome.length === 0 ? 'disabled' : ''}>
          ${icon(g.icon)}<span class="pick-name">${g.mode}<small>${g.hint || allHint}</small></span>
        </button></li>`).join('')}</ul>`
    });
    pop.body.querySelectorAll('[data-mode]').forEach((btn) => btn.addEventListener('click', () => {
      const { mode } = btn.dataset;
      pop.close();
      if (mode === 'One Cat') openCatPicker({ title: 'Choose a Cat', cats: pickableCats, onPick: (cat) => setGrouping({ mode, cat }) });
      else if (mode === 'Group of Cats') openGroups();
      else setGrouping({ mode });
    }));
  }

  // ---------- Details, beside the amount on a wide screen ----------

  const scheduleFields = () => `
    ${chipField('frequency', 'Repeats', FREQUENCIES, [schedule.frequency])}
    <div class="form-grid">
      ${field('start_date', 'Next Due Date', 'type="date" required', schedule.start_date)}
      <div data-repeating>${field('every', 'Every (<span data-unit></span>)', 'type="text" inputmode="numeric" maxlength="2"', schedule.every)}</div>
    </div>
    <div data-repeating>
      ${chipField('end', 'Ends', [{ value: 'never', label: 'Never' }, { value: 'date', label: 'On a Date' }, { value: 'count', label: 'After a Number of Payments' }], [schedule.end])}
      <div data-end="date">${field('end_date', 'Last Date', 'type="date"', schedule.end_date)}</div>
      <div data-end="count">${field('end_count', 'Payments Left', 'type="text" inputmode="numeric" maxlength="3"', schedule.end_count)}</div>
    </div>
    ${chipField('auto', 'When It Is Due', [{ value: 'no', label: 'Ask Me First' }, { value: 'yes', label: 'Record It Automatically' }], [schedule.is_automatic ? 'yes' : 'no'],
      'Automatic entries are recorded when you next open Furvice, using their due date. No money is moved for you.')}`;

  function renderDetails() {
    const isTransfer = type === 'Transfer';
    const box = $('.entry-details');
    box.innerHTML = `
      ${isRecipe ? field('name', template ? 'Template Name' : 'Name (optional)', `type="text" maxlength="80" ${template ? 'required' : ''}`, schedule.name) : ''}
      ${plan ? scheduleFields() : ''}
      ${isRecipe ? '' : isLine ? `<p class="muted">This is one line of a split. Its amount, account and date (${formatDate(details.tx_date)}) belong to the original.</p>` : `
        <div class="form-grid">
          ${field('tx_date', 'Date', `type="date" max="${todayLocal()}" required`, details.tx_date)}
          ${field('tx_time', 'Time (optional)', 'type="time"', details.tx_time)}
        </div>`}
      ${textField('description', 'Description (optional)', details.description)}
      ${isTransfer ? '' : `
        <div class="form-grid">
          ${field('payee', `${type === 'Income' ? 'Paid By' : 'Paid To'} (optional)`, 'type="text" maxlength="120"', details.payee)}
          ${field('place', 'Place (optional)', 'type="text" maxlength="160"', details.place)}
        </div>
        <fieldset class="field">
          <legend>Labels (optional)</legend>
          <div class="chip-group" data-labels></div>
          <button type="button" class="text-link" data-new-label>New Label</button>
        </fieldset>`}
      ${isTransfer || isRecipe ? '' : `
        <div class="field" data-receipts></div>`}
      ${isTransfer || isRecipe || tx ? '' : `
        <div class="layer-buttons">
          <button type="button" class="btn btn-quiet btn-sm" data-as-template>Save as Template</button>
          <button type="button" class="btn btn-quiet btn-sm" data-as-plan>Make It Repeat</button>
        </div>`}`;

    box.querySelectorAll('input[name], textarea[name]').forEach((input) => input.addEventListener('input', () => {
      const target = input.name in details ? details : schedule;
      target[input.name] = input.value;
      update({ keepAmount: true });
    }));

    if (plan) {
      const showSchedule = () => {
        box.querySelectorAll('[data-repeating]').forEach((el) => { el.hidden = schedule.frequency === 'Once'; });
        box.querySelectorAll('[data-end]').forEach((el) => { el.hidden = el.dataset.end !== schedule.end; });
        box.querySelector('[data-unit]').textContent = UNITS[schedule.frequency] || '';
        update({ keepAmount: true });
      };
      bindChips(box, 'frequency', { onChange: ([value]) => { schedule.frequency = value; showSchedule(); } });
      bindChips(box, 'end', { onChange: ([value]) => { schedule.end = value; showSchedule(); } });
      bindChips(box, 'auto', { onChange: ([value]) => { schedule.is_automatic = value === 'yes'; } });
      showSchedule();
    }
    if (isTransfer) return;

    const renderLabels = () => {
      // An archived label stays on the entries that have it, but is not offered for others
      const offered = labels.filter((l) => !l.is_archived || details.label_ids.includes(l.id));
      box.querySelector('[data-labels]').innerHTML = offered.length === 0 ? '<span class="muted small">No labels yet.</span>'
        : renderChips('label_ids', offered.map((l) => ({ value: String(l.id), label: l.is_archived ? `${l.name} (archived)` : l.name })), details.label_ids.map(String));
      bindChips(box, 'label_ids', { multiple: true, onChange: (values) => { details.label_ids = values.map(Number); update({ keepAmount: true }); } });
    };
    renderLabels();
    box.querySelector('[data-new-label]').addEventListener('click', () => openLabelForm({
      colors: labelsRes.colors,
      onSaved: (label) => {
        labels = [...labels, label];
        details.label_ids = [...details.label_ids, label.id];
        renderLabels();
        update({ keepAmount: true });
      }
    }));

    if (box.querySelector('[data-receipts]')) renderFiles();
    box.querySelector('[data-as-template]')?.addEventListener('click', () => switchTo({ template: { entry: currentEntry(), name: details.description.slice(0, 80) } }));
    box.querySelector('[data-as-plan]')?.addEventListener('click', () => switchTo({ plan: { entry: currentEntry() } }));
  }

  /** Continues as a template or a planned payment. Nothing has been recorded yet. */
  function switchTo(next) {
    layer.close();
    openEntryPopup({ ...next, onSaved });
  }

  function renderFiles() {
    const box = $('[data-receipts]');
    if (isLine) {
      box.innerHTML = `<span class="label">Receipts</span><span class="field-hint">They belong to the original receipt. Open it to add or remove images.</span>${renderReceipts(attachments)}`;
      return;
    }
    box.innerHTML = `
      <span class="label">Receipts (optional)</span>
      <span class="field-hint">JPEG, PNG or WebP, up to ${MAX_FILES} images of 10 MB each.</span>
      ${renderReceipts(attachments, { removable: true })}
      ${newFiles.length === 0 ? '' : `<div class="attachments">${newFiles.map((f, i) => `
        <figure><img src="${f.url}" alt="${esc(f.file.name)}" /><figcaption>${esc(f.file.name)}</figcaption>
          <button type="button" class="text-link" data-drop="${i}" aria-label="Leave out ${esc(f.file.name)}">Leave Out</button></figure>`).join('')}</div>`}
      ${attachButton()}`;
    bindReceipts(box, attachments, async () => {
      attachments = (await apiFetch(`${FINANCES}/transactions/${tx.id}`)).transaction.attachments;
      renderFiles();
      onSaved('');
    });
    box.querySelectorAll('[data-drop]').forEach((btn) => btn.addEventListener('click', () => {
      const [gone] = newFiles.splice(Number(btn.dataset.drop), 1);
      URL.revokeObjectURL(gone.url);
      renderFiles();
    }));
    box.querySelector('[data-files]').addEventListener('change', (e) => {
      const { files, problems } = readFiles(e.target.files, attachments.length + newFiles.length);
      newFiles = [...newFiles, ...files];
      clearLayerError(layer);
      if (problems.length > 0) showLayerError(layer, problems.join(' '));
      renderFiles();
      update({ keepAmount: true });
    });
  }

  // ---------- Saving ----------

  /** The entry as it stands, for a template or a planned payment. */
  function currentEntry() {
    const { tx_date: _date, tx_time: _time, ...kept } = details;
    const g = type === 'Expense' && !missing.has('grouping') ? grouping : { mode: 'Unassigned' };
    return {
      ...kept, tx_type: type, amount_php: evaluate(calc.expr) || null, category: category[type],
      grouping_mode: g.mode, cat_id: g.cat?.id ?? null, group_id: g.group?.id ?? null
    };
  }

  /** What still has to be filled in, as { field: message }, or null. */
  function findProblem(amount) {
    if (typed !== null) return { amount_php: 'Enter a number with at most two decimals, such as 1,250.50.' };
    if (!(amount > 0) && !(template && calc.expr === '')) return { amount_php: 'Enter an amount greater than zero.' };
    if (type === 'Transfer') return transfer.to ? null : { category: 'Choose the account the money goes to.' };
    if (missing.has('account')) return { account_id: 'The saved account is archived. Choose another.' };
    if (!category[type]) return { category: 'Choose a category.' };
    if (type === 'Expense' && missing.has('grouping')) return { grouping_mode: 'The saved cat or group is no longer available. Choose again.' };
    if (!isRecipe && !details.tx_date) return { tx_date: 'Choose a date.' };
    if (template && !schedule.name.trim()) return { name: 'Give the template a name.' };
    if (plan && !schedule.start_date) return { start_date: 'Choose the next due date.' };
    if (plan && schedule.frequency !== 'Once' && schedule.end === 'date' && !schedule.end_date) return { end_date: 'Choose the last date.' };
    return null;
  }

  function showError(err, actions) {
    if (Object.keys(err.fields || {}).some((name) => DETAIL_FIELDS.includes(name))) showPane('side');
    else showPane('main');
    showSaveError(layer, err, actions);
  }

  function request(amount) {
    if (type === 'Transfer') {
      return [`${FINANCES}/transfers`, {
        method: 'POST',
        body: { amount_php: amount, from_account_id: transfer.from.id, to_account_id: transfer.to.id, tx_date: details.tx_date, tx_time: details.tx_time, note: details.description }
      }];
    }
    if (template) {
      return [`${FINANCES}/templates${template.id ? `/${template.id}` : ''}`, { method: template.id ? 'PATCH' : 'POST', body: { name: schedule.name.trim(), entry: currentEntry() } }];
    }
    if (plan) {
      const repeats = schedule.frequency !== 'Once';
      return [`${FINANCES}/planned${plan.id ? `/${plan.id}` : ''}`, {
        method: plan.id ? 'PATCH' : 'POST',
        body: {
          entry: currentEntry(), name: schedule.name, frequency: schedule.frequency, every: repeats ? Number(schedule.every) : 1, start_date: schedule.start_date,
          end_date: repeats && schedule.end === 'date' ? schedule.end_date : null, end_count: repeats && schedule.end === 'count' ? Number(schedule.end_count) || 0 : null,
          is_automatic: schedule.is_automatic
        }
      }];
    }
    const sharing = type === 'Expense' && grouping ? { grouping_mode: grouping.mode, cat_id: grouping.cat?.id, group_id: grouping.group?.id } : {};
    if (isLine) {
      const { description, payee, place, label_ids: labelIds } = details;
      return [`${FINANCES}/transactions/${tx.id}`, { method: 'PATCH', body: { category: category[type], description, payee, place, label_ids: labelIds, ...sharing } }];
    }
    return [`${FINANCES}/transactions${tx ? `/${tx.id}` : ''}`, { method: tx ? 'PATCH' : 'POST', body: { tx_type: type, amount_php: amount, category: category[type], ...details, ...sharing } }];
  }

  const message = (amount) => (tx ? 'Entry updated.' : template ? 'Template saved.' : plan ? 'Planned payment saved.'
    : type === 'Transfer' ? `${exactPhp(amount)} moved to ${transfer.to.name}.` : `${type} of ${exactPhp(amount)} recorded.`);

  let saving = false;
  async function submit({ another = false, allowDuplicate = false } = {}) {
    if (saving) return;
    const amount = evaluate(calc.expr);
    const problem = findProblem(amount);
    if (problem) {
      showError({ message: Object.values(problem)[0], fields: problem });
      return;
    }
    saving = true;
    saveBtn.disabled = true;
    status.textContent = 'Saving...';
    clearLayerError(layer);
    try {
      const [url, options] = request(amount);
      if (allowDuplicate) options.body.allow_duplicate = true;
      const result = await save(url, options);
      const files = type === 'Transfer' || isRecipe ? [] : newFiles;
      newFiles = [];
      const entryId = result.transaction?.id;
      rememberAccount();
      if (another) startAnother(message(amount));
      else layer.close();
      onSaved(another ? '' : message(amount));
      if (files.length > 0) uploadReceipts(entryId, files, () => onSaved(''));
    } catch (err) {
      if (!layer.isOpen) {
        toast(err.message, true);
        return;
      }
      if (err.code === 'LIKELY_DUPLICATE') {
        const again = await askConfirm({ title: 'Record it twice?', message: 'You recorded the same amount and category a few seconds ago.', confirmLabel: 'Record Again' });
        saving = false;
        if (again) await submit({ another, allowDuplicate: true });
        return;
      }
      showError(err, staleChoices({
        err,
        onReload: async () => {
          layer.close();
          onSaved('');
          if (tx) openEntryPopup({ tx: (await apiFetch(`${FINANCES}/transactions/${tx.id}`)).transaction, onSaved });
        },
        onKeep: (version) => {
          adopt(version);
          showLayerError(layer, 'Your draft is kept. Saving now replaces the newer version.');
        }
      }));
    } finally {
      saving = false;
      saveBtn.disabled = false;
      status.textContent = '';
    }
  }

  // The only thing remembered between unrelated entries is the account last used
  function rememberAccount() {
    if (tx || isRecipe || type === 'Transfer' || preferences.last_account_id === details.account_id) return;
    preferences.last_account_id = details.account_id;
    apiFetch('/api/owner/preferences', { method: 'PATCH', body: { last_account_id: details.account_id } }).catch(() => {});
  }

  /** Clears the entry for another one. Account, date and sharing stay, and the page says so. */
  function startAnother(done) {
    renew();
    calc = { expr: '', done: false };
    typed = null;
    category = { Income: '', Expense: '' };
    Object.assign(details, { description: '', payee: '', place: '', label_ids: [], tx_time: nowTime() });
    const kept = [accountOf(details.account_id).name, nearDate(details.tx_date), type === 'Expense' ? groupingTitle().title : ''].filter(Boolean).join(', ');
    renderDetails();
    update();
    clean = draft();
    const box = showLayerError(layer, `${done} Kept for the next entry: ${kept}.`);
    box.className = 'notice notice-success layer-error';
    box.setAttribute('role', 'status');
    amountInput.focus();
  }

  // ---------- Wiring ----------

  layer.body.querySelectorAll('[data-type]').forEach((btn) => btn.addEventListener('click', () => {
    type = btn.dataset.type;
    // An income that becomes an expense starts without cats
    if (type === 'Expense' && !grouping && tx?.tx_type === 'Income') grouping = { mode: 'Unassigned' };
    renderDetails();
    changed();
  }));
  $('[data-first]').addEventListener('click', () => {
    if (type !== 'Transfer') {
      openAccounts('Account', (a) => {
        details.account_id = a.id;
        missing.delete('account');
      });
    } else {
      openAccounts('Transfer From', (a) => {
        if (transfer.to === a) transfer.to = transfer.from;
        transfer.from = a;
      });
    }
  });
  $('[data-second]').addEventListener('click', () => {
    if (type !== 'Transfer') openCategories();
    else {
      openAccounts('Transfer To', (a) => {
        if (transfer.from === a) transfer.from = transfer.to || accounts.find((other) => other !== a && !other.is_archived);
        transfer.to = a;
      });
    }
  });
  $('[data-third]').addEventListener('click', openGrouping);
  $('[data-templates]')?.addEventListener('click', () => openTemplates({
    onUse: (chosen) => {
      fill(chosen.entry);
      renderDetails();
      changed();
      if (chosen.problem || missing.size > 0) {
        showLayerError(layer, `"${chosen.name}" needs a correction: ${chosen.problem?.message || 'something it uses is no longer available.'}`, [
          { label: 'Edit Template', onClick: () => switchTo({ template: chosen }) }
        ]);
      }
    },
    onEdit: (chosen) => switchTo({ template: chosen })
  }));
  $('[data-details]').addEventListener('click', () => {
    showPane('side');
    $('.entry-back').focus();
  });
  $('[data-back-to-main]').addEventListener('click', () => {
    showPane('main');
    $('[data-details]').focus();
  });
  $('[data-another]')?.addEventListener('click', () => submit({ another: true }));
  saveBtn.addEventListener('click', () => submit());

  renderDetails();
  update();
  clean = context.cat || context.category || !source || tx || plan?.id || template?.id ? draft() : '';
  if (window.matchMedia('(pointer: fine)').matches && !isLine) amountInput.focus();
  return layer;
}
