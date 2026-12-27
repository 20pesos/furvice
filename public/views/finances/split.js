import { apiFetch, esc, exactPhp, formatDate, parseMoney, plural } from '../../api.js';
import { field, moneyField, openForm, selectField } from '../../forms.js';
import { EXPENSE_CATEGORIES, FINANCES, categoryOptions } from '../../money.js';

const MAX_LINES = 20;
const cents = (value) => Math.round((value || 0) * 100);

/** Divides one receipt into expense lines. The amounts have to add up before it can be saved. */
export async function openSplit(tx, onDone) {
  const [{ cats }, { groups }] = await Promise.all([apiFetch('/api/owner/cats'), apiFetch('/api/owner/groups')]);
  const sharing = [
    ['Unassigned', 'Unassigned'], ['All Cats', 'All cats at home'],
    ...groups.filter((g) => g.cats.length > 0).map((g) => [`group:${g.id}`, `Group: ${g.group_name}`]),
    ...cats.filter((c) => !c.is_archived).map((c) => [`cat:${c.id}`, `Cat: ${c.name}`])
  ];
  const line = (n, category = '', amount = '') => `
    <fieldset class="split-line" data-line>
      <legend>Line <span data-number>${n}</span></legend>
      <div class="form-grid">
        ${moneyField('amount_php', 'Amount', amount, { required: true })}
        ${selectField('category', 'Category', [['', 'Choose a category'], ...categoryOptions(EXPENSE_CATEGORIES)], category, { attrs: 'required' })}
        ${selectField('grouping', 'Shared Between', sharing, 'Unassigned')}
        ${field('description', 'Description (optional)', 'type="text" maxlength="240"', tx.description)}
      </div>
      <button type="button" class="btn btn-quiet btn-sm" data-remove-line>Remove Line</button>
    </fieldset>`;

  openForm({
    title: 'Split Into Categories',
    className: 'layer-wide',
    submitLabel: 'Split Expense',
    record: tx,
    reload: onDone,
    fields: `
      <p>Divide this ${esc(exactPhp(tx.amount_php))} expense from ${formatDate(tx.tx_date)} into lines, for example food and litter on one receipt. The date, account, labels and receipts stay the same for every line.</p>
      <div data-lines>${line(1, tx.category)}${line(2)}</div>
      <button type="button" class="btn btn-outline btn-sm" data-add-line>Add a Line</button>
      <p class="split-remaining tabular" role="status"></p>`,
    onReady: (form) => {
      const box = form.querySelector('[data-lines]');
      const refresh = () => {
        const lines = [...box.querySelectorAll('[data-line]')];
        lines.forEach((el, i) => {
          el.querySelector('[data-number]').textContent = i + 1;
          el.querySelector('[data-remove-line]').hidden = lines.length <= 2;
        });
        form.querySelector('[data-add-line]').disabled = lines.length >= MAX_LINES;
        const left = cents(tx.amount_php) - lines.reduce((sum, el) => sum + cents(parseMoney(el.querySelector('[name="amount_php"]').value)), 0);
        const note = form.querySelector('.split-remaining');
        note.textContent = Number.isNaN(left) ? 'Enter amounts as numbers.' : left === 0 ? 'Remaining: ₱0.00. The lines add up.' : left > 0 ? `Remaining: ${exactPhp(left / 100)}` : `${exactPhp(-left / 100)} too much`;
        note.classList.toggle('negative', left !== 0);
        form.querySelector('[type="submit"]').disabled = left !== 0;
      };
      box.addEventListener('input', refresh);
      box.addEventListener('click', (e) => {
        const button = e.target.closest('[data-remove-line]');
        if (!button) return;
        button.closest('[data-line]').remove();
        refresh();
        form.querySelector('[data-add-line]').focus();
      });
      form.querySelector('[data-add-line]').addEventListener('click', () => {
        box.insertAdjacentHTML('beforeend', line(0));
        refresh();
        box.lastElementChild.querySelector('input').focus();
      });
      refresh();
    },
    onSubmit: async (_data, { save, form }) => {
      const lines = [...form.querySelectorAll('[data-line]')].map((el) => {
        const [kind, id] = el.querySelector('[name="grouping"]').value.split(':');
        return {
          amount_php: parseMoney(el.querySelector('[name="amount_php"]').value),
          category: el.querySelector('[name="category"]').value,
          description: el.querySelector('[name="description"]').value.trim(),
          grouping_mode: kind === 'group' ? 'Group of Cats' : kind === 'cat' ? 'One Cat' : kind,
          ...(kind === 'group' ? { group_id: Number(id) } : kind === 'cat' ? { cat_id: Number(id) } : {})
        };
      });
      await save(`${FINANCES}/transactions/${tx.id}/split`, { body: { lines } });
      return `Split into ${plural(lines.length, 'line')}.`;
    }
  });
}
