import { apiFetch, esc, formatDate, formatPhp, readFileAsDataUrl, renderThumb, todayLocal } from './api.js';
import { evaluate, formatExpression, hasOperation, pressKey } from './calc.js';
import { openCatPicker, openGroupEditor } from './groupEditor.js';
import { icon } from './icons.js';
import { openLabels } from './labels.js';
import { askConfirm, clearLayerError, openLayer, showLayerError } from './layers.js';
import { EXPENSE_CATEGORIES, FINANCES, INCOME_CATEGORIES, act, bindChips, openForm, renderChips } from './money.js';

const CATEGORIES = { Income: INCOME_CATEGORIES, Expense: EXPENSE_CATEGORIES };
const FREQUENCIES = ['Once', 'Daily', 'Weekly', 'Monthly', 'Yearly'];
const UNITS = { Daily: 'days', Weekly: 'weeks', Monthly: 'months', Yearly: 'years' };
const GROUPING_MODES = [
  { mode: 'One Cat', icon: 'cat', hint: 'Choose the cat this expense is for' },
  { mode: 'Group of Cats', icon: 'cats', hint: 'Split evenly between the cats in a group' },
  { mode: 'All Cats', icon: 'allCats', hint: '' },
  { mode: 'Unassigned', icon: 'none', hint: 'Not related to any cat' }
];
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 10;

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

function nowTime() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * The full-screen pop-up behind the "+" button.
 * `tx` edits a recorded entry. `plan` sets up a planned payment instead ({} for a new one).
 * `transfer` opens it on the Transfer side.
 */
export async function openEntryPopup({ tx = null, plan = null, transfer: startWithTransfer = false, onSaved }) {
  const [{ cats }, groupsRes, accountsRes, labelsRes] = await Promise.all([
    apiFetch('/api/owner/cats'), apiFetch('/api/owner/groups'), apiFetch(`${FINANCES}/accounts`), apiFetch(`${FINANCES}/labels`)
  ]);
  const catsAtHome = cats.filter((c) => c.status !== 'Rehomed');
  let { groups } = groupsRes;
  let { labels } = labelsRes;
  const accounts = accountsRes.accounts.filter((a) => !a.is_archived || a.id === (tx || plan?.entry)?.account_id);
  const accountOf = (id) => accounts.find((a) => a.id === id);

  let editing = tx;
  let type = startWithTransfer ? 'Transfer' : 'Expense';
  let calc = { expr: '', done: false };
  const category = { Income: '', Expense: '' };
  // On an edit this stays null until changed, which keeps the cats exactly as they were
  let grouping = tx ? null : { mode: 'Unassigned' };
  const details = {
    account_id: accounts[0].id,
    description: '',
    tx_date: tx?.tx_date || todayLocal(),
    tx_time: tx ? tx.tx_time : nowTime(),
    place: '',
    payee: '',
    label_ids: tx ? tx.labels.map((l) => l.id) : []
  };
  const transfer = { from: accounts[0], to: null };
  const schedule = {
    name: plan?.name || '',
    frequency: plan?.frequency || 'Monthly',
    every: plan?.every || 1,
    start_date: plan?.next_date || todayLocal(),
    end: plan?.end_date ? 'date' : plan?.end_count ? 'count' : 'never',
    end_date: plan?.end_date || '',
    end_count: plan?.end_count ? Math.max(1, plan.end_count - plan.done_count) : 12,
    is_automatic: Boolean(plan?.is_automatic)
  };

  // Fills the pop-up from a recorded entry, a template or a planned payment
  function fill(entry) {
    type = entry.tx_type;
    category[type] = entry.category;
    if (entry.amount_php) calc = { expr: String(entry.amount_php), done: true };
    if (accountOf(entry.account_id)) details.account_id = entry.account_id;
    for (const key of ['description', 'place', 'payee']) details[key] = entry[key] || '';
    if (tx) return;
    details.label_ids = entry.label_ids.filter((id) => labels.some((l) => l.id === id));
    const cat = cats.find((c) => c.id === entry.cat_id);
    const group = groups.find((g) => g.id === entry.group_id && g.cats.length > 0);
    grouping = { mode: 'Unassigned' };
    if (entry.grouping_mode === 'One Cat' && cat) grouping = { mode: 'One Cat', cat };
    if (entry.grouping_mode === 'Group of Cats' && group) grouping = { mode: 'Group of Cats', group };
    if (entry.grouping_mode === 'All Cats' && catsAtHome.length > 0) grouping = { mode: 'All Cats' };
  }
  if (tx || plan?.entry) fill(tx || plan.entry);
  let attached = tx ? [...tx.attachments] : [];
  const removedIds = [];
  let newFiles = [];
  let saving = false;

  const layer = openLayer({
    title: plan ? (plan.id ? 'Edit Planned Payment' : 'New Planned Payment') : tx ? 'Edit Entry' : 'New Entry',
    kind: 'screen',
    className: 'layer-entry',
    action: `<button type="button" class="icon-btn icon-btn-primary" data-save aria-label="Save entry">${icon('check')}</button>`,
    onClose: () => {
      document.removeEventListener('keydown', onKeydown);
      newFiles.forEach((f) => URL.revokeObjectURL(f.url));
    },
    body: `
      <div class="entry">
        <div class="entry-types" role="group" aria-label="Type of entry">
          <button type="button" data-type="Income">Income</button>
          <button type="button" data-type="Expense">Expense</button>
          ${tx || plan ? '' : '<button type="button" data-type="Transfer">Transfer</button>'}
        </div>
        <div class="entry-amount">
          ${tx || plan ? '' : '<button type="button" class="text-link entry-templates" data-templates>Templates</button>'}
          <div class="entry-figures" aria-live="polite">
            <span class="entry-expression tabular"></span>
            <span class="entry-result tabular"></span>
            <span class="entry-notes"></span>
          </div>
          <button type="button" class="entry-more" data-details aria-label="More details" title="More details">${icon('left')}</button>
        </div>
        <div class="entry-choices">
          <button type="button" class="entry-choice" data-category></button>
          <button type="button" class="entry-choice" data-grouping></button>
        </div>
        <div class="keypad">
          <div class="keypad-numbers">
            ${NUMBER_KEYS.map((k) => `<button type="button" data-key="${k}" ${k === 'back' ? 'aria-label="Delete last digit"' : ''}>${k === 'back' ? icon('backspace') : k}</button>`).join('')}
          </div>
          <div class="keypad-operators">
            ${OPERATOR_KEYS.map((k) => `<button type="button" data-key="${k.key}" aria-label="${k.label}">${icon(k.icon)}</button>`).join('')}
          </div>
        </div>
      </div>
    `
  });
  const $ = (selector) => layer.body.querySelector(selector);

  // What the grouping button says: { icon, title, count }
  function groupingSummary() {
    if (!grouping) {
      const group = editing.grouping_mode === 'Group of Cats' ? editing.group_name || 'Deleted group' : null;
      const title = editing.grouping_mode === 'One Cat' ? editing.allocations[0]?.cat_name : group || editing.grouping_mode;
      return { icon: GROUPING_MODES.find((g) => g.mode === editing.grouping_mode).icon, title, count: editing.allocations.length };
    }
    const { mode } = grouping;
    const base = { icon: GROUPING_MODES.find((g) => g.mode === mode).icon };
    if (mode === 'One Cat') return { ...base, title: grouping.cat.name, count: 1 };
    if (mode === 'Group of Cats') return { ...base, title: grouping.group.group_name, count: grouping.group.cats.length };
    return { ...base, title: mode, count: mode === 'All Cats' ? catsAtHome.length : 0 };
  }

  function update() {
    const total = evaluate(calc.expr);
    layer.body.querySelectorAll('[data-type]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.type === type));
    });

    const expression = $('.entry-expression');
    expression.textContent = `₱${formatExpression(calc.expr)}`;
    expression.classList.toggle('long', calc.expr.length > 11);
    $('.entry-result').textContent = hasOperation(calc.expr) && total !== null ? `= ${formatPhp(total)}` : '';
    const files = attached.length + newFiles.length;
    const isTransfer = type === 'Transfer';
    const when = `${formatDate(details.tx_date)}${details.tx_time ? ` at ${details.tx_time}` : ''}`;
    $('.entry-notes').textContent = (isTransfer ? [when, details.description] : [
      schedule.name,
      accountOf(details.account_id).name,
      plan ? describeSchedule(schedule) : when,
      details.payee,
      details.place,
      details.description,
      ...labels.filter((l) => details.label_ids.includes(l.id)).map((l) => l.name),
      files > 0 ? `${files} ${files === 1 ? 'image' : 'images'}` : ''
    ]).filter(Boolean).join(', ');
    if ($('[data-templates]')) $('[data-templates]').hidden = isTransfer;

    if (isTransfer) {
      const side = (title, account) => `
        ${icon(account ? account.kind : 'none')}
        <span class="entry-choice-text"><small>${title}</small>${account ? esc(account.name) : 'Choose an account'}
          ${account ? `<small class="tabular">${esc(formatPhp(account.balance_php))}</small>` : ''}</span>`;
      $('[data-category]').innerHTML = side('From', transfer.from);
      $('[data-grouping]').innerHTML = side('To', transfer.to);
      $('[data-grouping]').hidden = false;
      return;
    }

    const chosen = category[type];
    $('[data-category]').innerHTML = `
      ${icon(chosen || 'none')}
      <span class="entry-choice-text"><small>Category</small>${chosen ? esc(chosen) : 'Choose a category'}</span>
    `;

    const groupBtn = $('[data-grouping]');
    groupBtn.hidden = type !== 'Expense';
    if (type === 'Expense') {
      const g = groupingSummary();
      const split = g.count > 1 ? `${g.count} cats${total > 0 ? `, about ${formatPhp(total / g.count)} each` : ''}` : '';
      groupBtn.innerHTML = `
        ${icon(g.icon)}
        <span class="entry-choice-text"><small>Grouping Mode</small>${esc(g.title)}${split ? `<small class="tabular">${esc(split)}</small>` : ''}</span>
      `;
    }
  }

  function press(key) {
    calc = pressKey(calc, key);
    clearLayerError(layer);
    update();
  }

  function onKeydown(e) {
    if (!layer.isTop() || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter' && e.target.closest?.('button')) return;
    const key = { Enter: '=', Backspace: 'back', ',': '.', x: '*' }[e.key] || e.key;
    if (/^([0-9.+\-*/=]|back)$/.test(key)) {
      e.preventDefault();
      press(key);
    }
  }
  document.addEventListener('keydown', onKeydown);

  function openAccounts(title, onPick) {
    const pop = openLayer({
      title,
      body: `
        <ul class="pick-list">
          ${accounts.map((a) => `
            <li><button type="button" class="pick-row" data-account="${a.id}">
              ${icon(a.kind)}<span class="pick-name">${esc(a.name)}<small class="tabular">${esc(formatPhp(a.balance_php))}</small></span>
            </button></li>`).join('')}
        </ul>`
    });
    pop.body.querySelectorAll('[data-account]').forEach((btn) => btn.addEventListener('click', () => {
      onPick(accountOf(Number(btn.dataset.account)));
      pop.close();
      clearLayerError(layer);
      update();
    }));
  }

  // The entry as it stands, for a template or a planned payment
  function currentEntry() {
    const g = grouping || { mode: editing.grouping_mode, cat: { id: editing.allocations[0]?.cat_id }, group: { id: editing.group_id } };
    const { tx_date: _date, tx_time: _time, ...kept } = details;
    return {
      ...kept,
      tx_type: type,
      amount_php: evaluate(calc.expr) || null,
      category: category[type],
      grouping_mode: type === 'Expense' ? g.mode : 'Unassigned',
      cat_id: g.mode === 'One Cat' ? g.cat.id : null,
      group_id: g.mode === 'Group of Cats' ? g.group.id : null
    };
  }

  async function openTemplates() {
    const pop = openLayer({ title: 'Templates', body: '<p class="muted">Loading...</p>' });
    async function load() {
      const { templates } = await apiFetch(`${FINANCES}/templates`);
      pop.body.innerHTML = templates.length === 0
        ? '<p class="muted">No templates yet. Fill in an entry you record often, open More Details and choose Save as Template.</p>'
        : `<ul class="ruled-list">${templates.map((t, i) => `
            <li class="ruled-row">
              <button type="button" class="pick-row" data-use="${i}">${icon(t.entry.category)}
                <span class="pick-name">${esc(t.name)}<small class="tabular">${esc(t.entry.category)}${t.entry.amount_php ? `, ${esc(formatPhp(t.entry.amount_php))}` : ''}</small></span></button>
              <button type="button" class="icon-btn icon-btn-danger" data-delete="${t.id}" aria-label="Delete ${esc(t.name)}">${icon('close')}</button>
            </li>`).join('')}</ul>`;
      pop.body.querySelectorAll('[data-use]').forEach((btn) => btn.addEventListener('click', () => {
        fill(templates[Number(btn.dataset.use)].entry);
        pop.close();
        clearLayerError(layer);
        update();
      }));
      pop.body.querySelectorAll('[data-delete]').forEach((btn) => btn.addEventListener('click', () => act({
        url: `/templates/${btn.dataset.delete}`,
        method: 'DELETE',
        confirm: { title: 'Delete this template?', message: 'Entries made from it stay as they are.', confirmLabel: 'Delete Template', danger: true },
        done: load
      })));
    }
    await load();
  }

  function saveAsTemplate(pop) {
    if (!category[type]) {
      showLayerError(pop, 'Choose a category for this entry first.');
      return;
    }
    openForm({
      title: 'Save as Template',
      fields: `
        <div class="field">
          <label for="template-name">Name</label>
          <input type="text" id="template-name" name="name" required maxlength="80" value="${esc(details.description || category[type])}" />
        </div>`,
      submitLabel: 'Save Template',
      onSubmit: async (data) => {
        await apiFetch(`${FINANCES}/templates`, { method: 'POST', body: { name: data.get('name'), entry: currentEntry() } });
        return 'Template saved.';
      }
    });
  }

  function openCategories() {
    const pop = openLayer({
      title: `${type} Category`,
      body: `
        <ul class="category-list">
          ${CATEGORIES[type].map((c) => `
            <li><button type="button" data-value="${esc(c)}" aria-pressed="${c === category[type]}">${icon(c)}<span>${esc(c)}</span></button></li>
          `).join('')}
        </ul>
      `
    });
    pop.body.querySelectorAll('[data-value]').forEach((btn) => {
      btn.addEventListener('click', () => {
        category[type] = btn.dataset.value;
        pop.close();
        clearLayerError(layer);
        update();
      });
    });
  }

  function openGroups(done) {
    const pop = openLayer({ title: 'Group of Cats' });
    const choose = (group) => {
      pop.close();
      done({ mode: 'Group of Cats', group });
    };
    const create = (group = null) => openGroupEditor({
      group,
      cats,
      onSaved: (saved) => {
        groups = group ? groups.map((g) => (g.id === saved.id ? saved : g)) : [...groups, saved];
        if (saved.cats.length > 0) choose(saved);
        else render();
      }
    });
    function render() {
      pop.body.innerHTML = `
        ${groups.length === 0 ? '<p class="muted">No groups yet. Create one now and use it again for later expenses.</p>' : `
          <ul class="pick-list">
            ${groups.map((g) => `
              <li><button type="button" class="pick-row pick-group" data-group="${g.id}">
                <span class="pick-name">${esc(g.group_name)}<small>${g.cats.length > 0 ? esc(g.cats.map((c) => c.name).join(', ')) : 'No cats yet. Choose to add some.'}</small></span>
                <span class="thumb-stack">${g.cats.slice(0, 3).map(renderThumb).join('')}</span>
              </button></li>
            `).join('')}
          </ul>`}
        <div class="layer-buttons"><button type="button" class="btn btn-outline" data-new>Create a Group</button></div>
      `;
      pop.body.querySelector('[data-new]').addEventListener('click', () => create());
      pop.body.querySelectorAll('[data-group]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const group = groups.find((g) => g.id === Number(btn.dataset.group));
          if (group.cats.length > 0) choose(group);
          else create(group);
        });
      });
    }
    render();
  }

  function openGrouping() {
    const current = grouping ? grouping.mode : editing.grouping_mode;
    const allHint = catsAtHome.length === 0 ? 'You have no cats at home'
      : `Split evenly between the ${catsAtHome.length === 1 ? '1 cat' : `${catsAtHome.length} cats`} still with you`;
    const pop = openLayer({
      title: 'Grouping Mode',
      body: `
        <ul class="pick-list">
          ${GROUPING_MODES.map((g) => `
            <li><button type="button" class="pick-row" data-mode="${g.mode}" aria-pressed="${g.mode === current}" ${g.mode === 'All Cats' && catsAtHome.length === 0 ? 'disabled' : ''}>
              ${icon(g.icon)}
              <span class="pick-name">${g.mode}<small>${g.hint || allHint}</small></span>
            </button></li>
          `).join('')}
        </ul>
      `
    });
    const done = (value) => {
      grouping = value;
      pop.close();
      clearLayerError(layer);
      update();
    };
    pop.body.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const { mode } = btn.dataset;
        if (mode === 'One Cat') openCatPicker({ title: 'Choose a Cat', cats, onPick: (cat) => done({ mode, cat }) });
        else if (mode === 'Group of Cats') openGroups(done);
        else done({ mode });
      });
    });
  }

  const field = (key, label, source, attrs) => `
    <div class="field">
      <label for="entry-${key}">${label}</label>
      <input id="entry-${key}" data-detail="${key}" ${attrs} value="${esc(source[key])}" />
    </div>`;

  const scheduleFields = () => `
    ${field('name', 'Name', schedule, 'type="text" maxlength="80" placeholder="For example, monthly litter order"')}
    <fieldset class="field">
      <legend>Repeats</legend>
      <div class="chip-group">${renderChips('frequency', FREQUENCIES.map((f) => ({ value: f, label: f })), [schedule.frequency])}</div>
    </fieldset>
    <div class="form-grid">
      ${field('start_date', 'Next Due Date', schedule, 'type="date"')}
      <div data-repeating>${field('every', `Every (<span data-unit></span>)`, schedule, 'type="text" inputmode="numeric" maxlength="2"')}</div>
    </div>
    <fieldset class="field" data-repeating>
      <legend>Ends</legend>
      <div class="chip-group">${renderChips('end', [
        { value: 'never', label: 'Never' }, { value: 'date', label: 'On a Date' }, { value: 'count', label: 'After a Number of Payments' }
      ], [schedule.end])}</div>
      <div data-end="date">${field('end_date', 'Last Date', schedule, 'type="date"')}</div>
      <div data-end="count">${field('end_count', 'Payments Left', schedule, 'type="text" inputmode="numeric" maxlength="3"')}</div>
    </fieldset>
    <fieldset class="field">
      <legend>When It Is Due</legend>
      <div class="chip-group">${renderChips('auto', [{ value: 'no', label: 'Ask Me First' }, { value: 'yes', label: 'Record It Automatically' }], [schedule.is_automatic ? 'yes' : 'no'])}</div>
    </fieldset>`;

  function openDetails() {
    const isTransfer = type === 'Transfer';
    const pop = openLayer({
      title: 'More Details',
      kind: 'screen',
      className: 'layer-details',
      onClose: update,
      body: `
        <div class="entry-details">
          ${plan ? scheduleFields() : ''}
          ${isTransfer ? '' : `
            <fieldset class="field">
              <legend>Payment Method</legend>
              <div class="chip-group">${renderChips('account', accounts.map((a) => ({ value: String(a.id), label: a.name })), [String(details.account_id)])}</div>
            </fieldset>`}
          <div class="field">
            <label for="entry-description">Description</label>
            <textarea id="entry-description" data-detail="description" maxlength="240">${esc(details.description)}</textarea>
          </div>
          ${plan ? '' : `
            <div class="form-grid">
              ${field('tx_date', 'Date', details, `type="date" max="${todayLocal()}"`)}
              ${field('tx_time', 'Time', details, 'type="time"')}
            </div>`}
          ${isTransfer ? '' : `
            ${field('payee', type === 'Income' ? 'Paid By' : 'Paid To', details, 'type="text" maxlength="120"')}
            ${field('place', 'Place', details, 'type="text" maxlength="160"')}
            <fieldset class="field">
              <legend>Labels</legend>
              <div class="chip-group" data-labels></div>
              <button type="button" class="text-link" data-manage-labels>Add or Edit Labels</button>
            </fieldset>`}
          ${isTransfer || plan ? '' : `
            <div class="field">
              <span class="label">Attachments</span>
              <span class="field-hint">JPEG, PNG or WebP images, up to 10 MB each.</span>
              <div class="attachments"></div>
              <label class="btn btn-outline btn-sm file-button">
                ${icon('clip')} Attach Images
                <input type="file" id="entry-files" class="visually-hidden" accept="image/jpeg,image/png,image/webp" multiple />
              </label>
            </div>`}
          <div class="layer-buttons">
            <button type="button" class="btn btn-primary" data-done>Done</button>
            ${isTransfer || plan ? '' : '<button type="button" class="btn btn-outline" data-save-template>Save as Template</button>'}
            ${isTransfer || plan || tx ? '' : '<button type="button" class="btn btn-outline" data-repeat>Make It Repeat</button>'}
          </div>
        </div>
      `
    });

    pop.body.querySelector('[data-done]').addEventListener('click', pop.close);
    pop.body.querySelectorAll('[data-detail]').forEach((input) => {
      input.addEventListener('input', () => {
        const target = input.dataset.detail in details ? details : schedule;
        target[input.dataset.detail] = input.value.trim();
      });
    });

    if (plan) {
      const showSchedule = () => {
        pop.body.querySelectorAll('[data-repeating]').forEach((el) => { el.hidden = schedule.frequency === 'Once'; });
        pop.body.querySelectorAll('[data-end]').forEach((el) => { el.hidden = el.dataset.end !== schedule.end; });
        pop.body.querySelector('[data-unit]').textContent = UNITS[schedule.frequency] || '';
      };
      bindChips(pop.body, 'frequency', { onChange: ([value]) => { schedule.frequency = value; showSchedule(); } });
      bindChips(pop.body, 'end', { onChange: ([value]) => { schedule.end = value; showSchedule(); } });
      bindChips(pop.body, 'auto', { onChange: ([value]) => { schedule.is_automatic = value === 'yes'; } });
      showSchedule();
    }
    if (isTransfer) return;

    bindChips(pop.body, 'account', { onChange: ([value]) => { details.account_id = Number(value); } });
    const renderLabels = () => {
      pop.body.querySelector('[data-labels]').innerHTML = renderChips('labels', labels.map((l) => ({ value: String(l.id), label: l.name })), details.label_ids.map(String));
      bindChips(pop.body, 'labels', { multiple: true, onChange: (values) => { details.label_ids = values.map(Number); } });
    };
    renderLabels();
    pop.body.querySelector('[data-manage-labels]').addEventListener('click', () => openLabels({
      onChanged: async () => {
        ({ labels } = await apiFetch(`${FINANCES}/labels`));
        details.label_ids = details.label_ids.filter((id) => labels.some((l) => l.id === id));
        if (pop.isOpen) renderLabels();
      }
    }));
    if (plan) return;

    pop.body.querySelector('[data-save-template]').addEventListener('click', () => saveAsTemplate(pop));
    pop.body.querySelector('[data-repeat]')?.addEventListener('click', () => {
      const entry = currentEntry();
      pop.close();
      layer.close();
      openEntryPopup({ plan: { entry }, onSaved });
    });

    function renderFiles() {
      const box = pop.body.querySelector('.attachments');
      box.innerHTML = [
        ...attached.map((a) => ({ src: `/api/owner/finances/attachments/${a.id}`, name: a.original_name, key: `old-${a.id}` })),
        ...newFiles.map((f, i) => ({ src: f.url, name: f.file.name, key: `new-${i}` }))
      ].map((a) => `
        <figure>
          <a href="${esc(a.src)}" target="_blank" rel="noopener"><img src="${esc(a.src)}" alt="${esc(a.name)}" /></a>
          <button type="button" class="text-link" data-remove="${a.key}" aria-label="Remove ${esc(a.name)}">Remove</button>
        </figure>
      `).join('');
      box.querySelectorAll('[data-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const [kind, id] = btn.dataset.remove.split('-');
          if (kind === 'old') {
            attached = attached.filter((a) => a.id !== Number(id));
            removedIds.push(Number(id));
          } else {
            const [gone] = newFiles.splice(Number(id), 1);
            URL.revokeObjectURL(gone.url);
          }
          renderFiles();
        });
      });
    }
    renderFiles();

    pop.body.querySelector('#entry-files').addEventListener('change', (e) => {
      clearLayerError(pop);
      for (const file of e.target.files) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
          showLayerError(pop, `${file.name} is not a JPEG, PNG or WebP image.`);
        } else if (file.size > MAX_FILE_BYTES) {
          showLayerError(pop, `${file.name} is larger than 10 MB.`);
        } else if (attached.length + newFiles.length >= MAX_FILES) {
          showLayerError(pop, `An entry can have up to ${MAX_FILES} images.`);
        } else {
          newFiles.push({ file, url: URL.createObjectURL(file) });
        }
      }
      e.target.value = '';
      renderFiles();
    });
  }

  // Transfers and planned payments are a single request
  async function saveOther(amount) {
    const repeats = schedule.frequency !== 'Once';
    const [url, body, message] = plan ? [
      `/planned${plan.id ? `/${plan.id}` : ''}`,
      {
        entry: currentEntry(),
        name: schedule.name,
        frequency: schedule.frequency,
        every: repeats ? schedule.every : 1,
        start_date: schedule.start_date,
        end_date: repeats && schedule.end === 'date' ? schedule.end_date || 'missing' : null,
        end_count: repeats && schedule.end === 'count' ? schedule.end_count || 0 : null,
        is_automatic: schedule.is_automatic
      },
      'Planned payment saved.'
    ] : [
      '/transfers',
      {
        amount_php: amount, from_account_id: transfer.from.id, to_account_id: transfer.to.id,
        tx_date: details.tx_date, tx_time: details.tx_time, note: details.description
      },
      `${formatPhp(amount)} moved to ${transfer.to.name}.`
    ];
    saving = true;
    try {
      await apiFetch(`${FINANCES}${url}`, { method: plan?.id ? 'PATCH' : 'POST', body });
      layer.close();
      onSaved(message);
    } catch (err) {
      showLayerError(layer, err.message);
    } finally {
      saving = false;
    }
  }

  async function save(allowDuplicate = false) {
    if (saving) return;
    const amount = evaluate(calc.expr);
    if (amount === null || amount <= 0) {
      showLayerError(layer, 'Enter an amount greater than zero.');
      return;
    }
    if (type === 'Transfer' && !transfer.to) {
      showLayerError(layer, 'Choose the account the money goes to.');
      return;
    }
    if (type !== 'Transfer' && !category[type]) {
      showLayerError(layer, 'Choose a category.');
      return;
    }
    if (!details.tx_date) {
      showLayerError(layer, 'Add a date under More Details.');
      return;
    }

    if (type === 'Transfer' || plan) {
      await saveOther(amount);
      return;
    }

    const body = { tx_type: type, amount_php: amount, category: category[type], ...details, allow_duplicate: allowDuplicate };
    if (type === 'Expense' && grouping) {
      body.grouping_mode = grouping.mode;
      if (grouping.cat) body.cat_id = grouping.cat.id;
      if (grouping.group) body.group_id = grouping.group.id;
    }

    saving = true;
    const saveBtn = layer.root.querySelector('[data-save]');
    saveBtn.disabled = true;
    const wasEditing = Boolean(tx);
    try {
      const url = `${FINANCES}/transactions`;
      const res = await apiFetch(editing ? `${url}/${editing.id}` : url, { method: editing ? 'PATCH' : 'POST', body });
      // From here on the entry exists, so pressing save again updates it instead of adding a second one
      editing = { ...editing, ...res.transaction };
      while (removedIds.length > 0) {
        await apiFetch(`/api/owner/finances/attachments/${removedIds[0]}`, { method: 'DELETE' });
        removedIds.shift();
      }
      while (newFiles.length > 0) {
        const { file, url: preview } = newFiles[0];
        try {
          const added = await apiFetch(`${url}/${editing.id}/attachments`, {
            method: 'POST',
            body: { filename: file.name, data_base64: await readFileAsDataUrl(file) }
          });
          attached.push(added.attachment);
        } catch (err) {
          throw new Error(`The entry is saved, but ${file.name} was not attached: ${err.message}`);
        }
        URL.revokeObjectURL(preview);
        newFiles = newFiles.slice(1);
      }
      layer.close();
      onSaved(wasEditing ? 'Entry updated.' : `${type} of ${formatPhp(amount)} recorded.`);
    } catch (err) {
      saving = false;
      saveBtn.disabled = false;
      if (err.status === 409 && !editing) {
        const again = await askConfirm({
          title: 'Record it twice?',
          message: 'You recorded the same amount and category a few seconds ago.',
          confirmLabel: 'Record Again'
        });
        if (again) await save(true);
        return;
      }
      if (editing) onSaved(null);
      showLayerError(layer, err.message);
    }
  }

  layer.body.querySelectorAll('[data-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      type = btn.dataset.type;
      // An income that becomes an expense starts without cats
      if (type === 'Expense' && !grouping && editing?.tx_type === 'Income') grouping = { mode: 'Unassigned' };
      clearLayerError(layer);
      update();
    });
  });
  layer.body.querySelectorAll('[data-key]').forEach((btn) => btn.addEventListener('click', () => press(btn.dataset.key)));
  $('[data-category]').addEventListener('click', () => {
    if (type !== 'Transfer') openCategories();
    else openAccounts('Transfer From', (a) => {
      if (transfer.to === a) transfer.to = transfer.from;
      transfer.from = a;
    });
  });
  $('[data-grouping]').addEventListener('click', () => {
    if (type !== 'Transfer') openGrouping();
    else openAccounts('Transfer To', (a) => {
      if (transfer.from === a) transfer.from = transfer.to || accounts.find((other) => other !== a);
      transfer.to = a;
    });
  });
  $('[data-templates]')?.addEventListener('click', openTemplates);
  $('[data-details]').addEventListener('click', openDetails);
  layer.root.querySelector('[data-save]').addEventListener('click', () => save());
  update();
}
