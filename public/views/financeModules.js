import { apiFetch, esc, formatPhp, todayLocal } from '../api.js';
import { mountEditorialCalendar, renderEditorialDateField } from '../calendarPicker.js';

const EXPENSE_CATEGORIES = [
  'Food - Wet', 'Food - Dry', 'Food - Treats', 'Potty Litter', 'Vet Care',
  'Cleaning', 'Grooming', 'Papers / Reg', 'Buyer Freebies', 'Refund', 'Other Expense'
];

const INCOME_CATEGORIES = [
  'Reservation Fee', 'Installment', 'Full Payment', 'Stud Fee', 'Other Income'
];

// ============================================================================
// 1. FLOATING CALCULATOR POP-UP (Appears on top of screen when typing amount)
// ============================================================================
let activeCalcEl = null;
let activeCalcInput = null;
let activeCalcCleanup = null;

export function closeFloatingCalculator() {
  if (activeCalcCleanup) {
    activeCalcCleanup();
    activeCalcCleanup = null;
  }
  if (activeCalcEl) {
    const el = activeCalcEl;
    activeCalcEl = null;
    activeCalcInput = null;
    if (typeof el.animate === 'function') {
      const anim = el.animate(
        [{ opacity: 1, transform: 'translateY(0) scale(1)' }, { opacity: 0, transform: 'translateY(-8px) scale(0.96)' }],
        { duration: 140, easing: 'ease-in', fill: 'forwards' }
      );
      anim.onfinish = () => el.remove();
    } else {
      el.remove();
    }
  }
}

function safeEvalCalc(expr) {
  const cleaned = String(expr || '').replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/[^0-9+\-*/.() ]/g, '').trim();
  if (!cleaned) return null;
  try {
    // eslint-disable-next-line no-new-func
    const val = Function(`"use strict"; return (${cleaned});`)();
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return Math.round(val * 100) / 100;
    }
  } catch {
    // incomplete expression
  }
  return null;
}

export function mountFloatingCalculator(inputEl, onValueChanged) {
  if (!inputEl) return;

  function openCalc() {
    if (activeCalcEl && activeCalcInput === inputEl) return;
    closeFloatingCalculator();

    const wrap = document.createElement('div');
    wrap.className = 'fcalc-popup';
    wrap.dataset.forInput = inputEl.id;
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-label', 'Quick Calculator');
    wrap.innerHTML = `
      <div class="fcalc-head">
        <span class="fcalc-title">Quick Calculator</span>
        <button type="button" class="fcalc-close" id="fcalc-close-btn" title="Close calculator">&times;</button>
      </div>
      <div class="fcalc-display">
        <span class="fcalc-currency">₱</span>
        <span class="fcalc-expr tabular" id="fcalc-expr">${esc(inputEl.value || '0')}</span>
      </div>
      <div class="fcalc-grid">
        <button type="button" class="fcalc-key" data-k="7">7</button>
        <button type="button" class="fcalc-key" data-k="8">8</button>
        <button type="button" class="fcalc-key" data-k="9">9</button>
        <button type="button" class="fcalc-key op" data-k="/">÷</button>

        <button type="button" class="fcalc-key" data-k="4">4</button>
        <button type="button" class="fcalc-key" data-k="5">5</button>
        <button type="button" class="fcalc-key" data-k="6">6</button>
        <button type="button" class="fcalc-key op" data-k="*">×</button>

        <button type="button" class="fcalc-key" data-k="1">1</button>
        <button type="button" class="fcalc-key" data-k="2">2</button>
        <button type="button" class="fcalc-key" data-k="3">3</button>
        <button type="button" class="fcalc-key op" data-k="-">−</button>

        <button type="button" class="fcalc-key" data-k=".">.</button>
        <button type="button" class="fcalc-key" data-k="0">0</button>
        <button type="button" class="fcalc-key muted-k" data-k="BS" title="Backspace">⌫</button>
        <button type="button" class="fcalc-key op" data-k="+">+</button>

        <button type="button" class="fcalc-key muted-k" data-k="C">C</button>
        <button type="button" class="fcalc-key muted-k" data-k="00">00</button>
        <button type="button" class="fcalc-key eq" data-k="=" style="grid-column: span 2;">=</button>
      </div>
    `;

    document.body.appendChild(wrap);
    activeCalcEl = wrap;
    activeCalcInput = inputEl;

    // Sit beside the form: center the pair in the space next to the sidebar, both the same size
    const box = inputEl.closest('.modal-box');
    const backdrop = inputEl.closest('.modal-backdrop');
    let sizeWatcher = null;
    const placePair = () => {
      const gap = 24;
      const edge = 16;
      const sidebar = document.querySelector('.app-sidebar');
      const left = sidebar ? Math.max(0, sidebar.getBoundingClientRect().right) : 0;
      const space = backdrop.clientWidth - left;
      const width = Math.min(700, Math.floor((space - gap - edge * 2) / 2));
      const fits = width >= 480;
      wrap.classList.toggle('is-beside-form', fits);
      backdrop.classList.toggle('has-calc', fits);
      const formLeft = left + (space - width * 2 - gap) / 2;
      backdrop.style.setProperty('--pair-w', `${width}px`);
      backdrop.style.setProperty('--form-shift', `${formLeft + width / 2 - backdrop.clientWidth / 2}px`);
      wrap.style.setProperty('--pair-w', `${width}px`);
      wrap.style.setProperty('--calc-left', `${formLeft + width + gap}px`);
      wrap.style.setProperty('--form-h', `${box.offsetHeight}px`);
    };
    if (box && backdrop) {
      placePair();
      sizeWatcher = new ResizeObserver(placePair);
      sizeWatcher.observe(box);
      sizeWatcher.observe(backdrop);
    }

    if (typeof wrap.animate === 'function') {
      wrap.animate(
        [{ opacity: 0, transform: 'translateY(-12px) scale(0.97)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }],
        { duration: 190, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    }

    const exprEl = wrap.querySelector('#fcalc-expr');
    const syncDisplay = () => {
      if (exprEl) exprEl.textContent = inputEl.value || '0';
    };

    wrap.addEventListener('mousedown', (e) => {
      // Keep focus on the amount input when clicking calculator buttons
      if (e.target.closest('.fcalc-key')) e.preventDefault();
    });

    wrap.querySelector('#fcalc-close-btn').addEventListener('click', closeFloatingCalculator);

    wrap.querySelectorAll('.fcalc-key').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.k;
        let cur = inputEl.value || '';
        if (k === 'C') {
          cur = '';
        } else if (k === 'BS') {
          cur = cur.slice(0, -1);
        } else if (k === '=') {
          const val = safeEvalCalc(cur);
          if (val !== null) cur = String(val);
        } else {
          cur += k;
        }
        inputEl.value = cur;
        syncDisplay();
        if (onValueChanged) onValueChanged();
      });
    });

    const onInputSync = () => syncDisplay();
    inputEl.addEventListener('input', onInputSync);

    let slideBackOnRelease = false;
    const onOutside = (ev) => {
      if (!document.body.contains(inputEl)) {
        closeFloatingCalculator();
        return;
      }
      if (!wrap.contains(ev.target) && ev.target !== inputEl && !ev.target.closest('.input-with-addons')) {
        // Slide the form back only after the click lands, so its buttons do not move away mid-click
        slideBackOnRelease = true;
        closeFloatingCalculator();
      }
    };
    window.setTimeout(() => document.addEventListener('mousedown', onOutside), 0);

    activeCalcCleanup = () => {
      inputEl.removeEventListener('input', onInputSync);
      document.removeEventListener('mousedown', onOutside);
      if (sizeWatcher) sizeWatcher.disconnect();
      if (!backdrop) return;
      const slideBack = () => {
        if (activeCalcInput !== inputEl) backdrop.classList.remove('has-calc');
      };
      if (slideBackOnRelease) document.addEventListener('mouseup', () => window.setTimeout(slideBack, 0), { once: true });
      else window.setTimeout(slideBack, 0);
    };
  }

  inputEl.addEventListener('focus', openCalc);
  inputEl.addEventListener('input', openCalc);
}

// ============================================================================
// 2. BUDGETS SUB-VIEW
// ============================================================================
export function renderBudgetsSection({ budgets, transactions }) {
  const now = new Date();
  const curMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysLeft = Math.max(1, daysInMonth - now.getDate() + 1);
  const weekCutoff = new Date(now.getTime() - 6 * 86400000).toISOString().slice(0, 10);

  const activeExpenses = (transactions || []).filter((t) => t.tx_type === 'Expense' && !t.is_void);

  const enriched = (budgets || []).map((b) => {
    const cats = Array.isArray(b.categories) ? b.categories : ['ALL'];
    const isAll = cats.includes('ALL');
    const spent = activeExpenses
      .filter((t) => {
        const inPeriod = b.period === 'Weekly'
          ? t.tx_date >= weekCutoff
          : (t.tx_date || '').startsWith(curMonth);
        if (!inPeriod) return false;
        return isAll || cats.includes(t.category);
      })
      .reduce((acc, t) => acc + Number(t.amount_php || 0), 0);
    const limit = Number(b.limit_php || 1);
    const pct = Math.min(100, Math.round((spent / limit) * 100));
    const left = Math.max(0, limit - spent);
    const over = spent > limit;
    const periodDays = b.period === 'Weekly' ? 7 : daysLeft;
    const perDay = left / periodDays;
    return { ...b, cats, spent, limit, pct, left, over, perDay };
  });

  return `
    <section style="padding:22px 0;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:14px; flex-wrap:wrap; margin-bottom:20px;">
        <div>
          <h2 class="editorial-col-title" style="margin:0;">Category Budgets</h2>
          <p class="muted" style="font-size:13px; margin:4px 0 0;">Automatically tracks expenses across one category, multiple categories, or all spending.</p>
        </div>
        <button type="button" id="btn-open-budget-modal" class="btn btn-primary btn-sm">+ New Budget</button>
      </div>

      ${enriched.length === 0 ? `
        <div class="fin-empty-card">
          <h3 style="font-family:var(--font-serif); margin:0 0 6px;">No budgets set yet</h3>
          <p class="muted" style="margin:0 0 14px; font-size:13.5px;">Create a monthly budget for Cat Food, Vet Care, or All Expenses to track pacing live.</p>
          <button type="button" class="btn btn-outline btn-sm" id="btn-empty-budget">+ Create First Budget</button>
        </div>
      ` : `
        <div class="fin-plan-list">
          ${enriched.map((b) => {
            const statusText = b.over ? 'Over Budget' : b.pct >= 85 ? 'Trending Over' : 'On Track';
            const barClass = b.over || b.pct >= 85 ? 'warn' : 'ok';
            return `
              <div class="fin-plan-row">
                <div class="fin-plan-top">
                  <div>
                    <strong style="font-size:15.5px;">${esc(b.name)}</strong>
                    <span class="fin-plan-period">${esc(b.period)}</span>
                    <div class="muted" style="font-size:12px; margin-top:2px;">
                      ${b.cats.includes('ALL') ? 'All Expense Categories' : b.cats.map(esc).join(', ')}
                    </div>
                  </div>
                  <div style="display:flex; align-items:center; gap:12px;">
                    <span class="tabular" style="font-size:14px;">
                      <strong>${esc(formatPhp(b.spent))}</strong> <span class="muted">of ${esc(formatPhp(b.limit))}</span>
                    </span>
                    <button type="button" class="litter-icon-mini danger del-budget-btn" data-id="${b.id}" title="Delete budget">&times;</button>
                  </div>
                </div>
                <div class="fin-plan-bar-track">
                  <div class="fin-plan-bar-fill ${barClass}" style="width:${b.pct}%;"></div>
                </div>
                <div class="fin-plan-foot">
                  <span class="muted tabular">
                    ${b.over
                      ? `${esc(formatPhp(b.spent - b.limit))} over limit`
                      : `${esc(formatPhp(b.left))} left &middot; ${esc(formatPhp(b.perDay))}/day`}
                  </span>
                  <span class="fin-plan-status ${barClass}">${statusText}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </section>
  `;
}

export function openBudgetModal({ slotEl, onSaved }) {
  if (!slotEl) return;
  const selectedCats = new Set(['Food - Wet', 'Food - Dry']);
  let allSelected = false;

  function draw() {
    slotEl.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-box">
          <div class="modal-header">
            <h2 style="font-size:23px; margin:0;">New Expense Budget</h2>
            <button type="button" id="close-budget-modal" class="btn btn-quiet btn-sm">Close</button>
          </div>
          <form id="budget-create-form">
            <div class="form-grid">
              <div class="field">
                <label>Budget Name *</label>
                <input type="text" id="bg-name" required placeholder="e.g., Monthly Cat Food" />
              </div>
              <div class="field">
                <label>Limit Amount (PHP) *</label>
                <input type="number" step="0.01" min="1" id="bg-limit" required placeholder="6500" />
              </div>
              <div class="field">
                <label>Period</label>
                <select id="bg-period">
                  <option value="Monthly">Monthly</option>
                  <option value="Weekly">Weekly</option>
                </select>
              </div>
              <div class="field full">
                <label>Categories Included (Select one, several, or All)</label>
                <div class="cat-choice-pills" style="margin-top:4px;">
                  <button type="button" class="cat-choice-pill ${allSelected ? 'active' : ''}" data-bg-cat="ALL">All Categories</button>
                  ${EXPENSE_CATEGORIES.map((c) => `
                    <button type="button" class="cat-choice-pill ${!allSelected && selectedCats.has(c) ? 'active' : ''}" data-bg-cat="${esc(c)}">${esc(c)}</button>
                  `).join('')}
                </div>
              </div>
            </div>
            <div style="margin-top:18px;">
              <button type="submit" class="btn btn-primary">Create Budget</button>
            </div>
          </form>
        </div>
      </div>
    `;

    slotEl.querySelector('#close-budget-modal').addEventListener('click', () => { slotEl.innerHTML = ''; });
    slotEl.querySelectorAll('[data-bg-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.bgCat;
        if (val === 'ALL') {
          allSelected = !allSelected;
          if (allSelected) selectedCats.clear();
        } else {
          allSelected = false;
          if (selectedCats.has(val)) selectedCats.delete(val);
          else selectedCats.add(val);
        }
        draw();
      });
    });

    slotEl.querySelector('#budget-create-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const cats = allSelected || selectedCats.size === 0 ? ['ALL'] : [...selectedCats];
      await apiFetch('/api/owner/budgets', {
        method: 'POST',
        body: {
          name: document.getElementById('bg-name').value.trim(),
          limit_php: Number(document.getElementById('bg-limit').value),
          period: document.getElementById('bg-period').value,
          categories: cats
        }
      });
      slotEl.innerHTML = '';
      if (onSaved) await onSaved('Budget created.');
    });
  }
  draw();
}

// ============================================================================
// 3. GOALS SUB-VIEW (Income-driven savings & cattery targets)
// ============================================================================
export function renderGoalsSection({ goals, transactions }) {
  const activeIncome = (transactions || []).filter((t) => t.tx_type === 'Income' && !t.is_void);

  const enriched = (goals || []).map((g) => {
    const cats = Array.isArray(g.categories) ? g.categories : ['ALL'];
    const linkedIncome = cats.includes('MANUAL_ONLY')
      ? 0
      : activeIncome
          .filter((t) => cats.includes('ALL') || cats.includes(t.category))
          .reduce((acc, t) => acc + Number(t.amount_php || 0), 0);
    const saved = linkedIncome + Number(g.manual_saved_php || 0);
    const target = Number(g.target_php || 1);
    const pct = Math.min(100, Math.round((saved / target) * 100));
    const remaining = Math.max(0, target - saved);
    return { ...g, cats, saved, target, pct, remaining };
  });

  return `
    <section style="padding:22px 0;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:14px; flex-wrap:wrap; margin-bottom:20px;">
        <div>
          <h2 class="editorial-col-title" style="margin:0;">Income &amp; Savings Goals</h2>
          <p class="muted" style="font-size:13px; margin:4px 0 0;">Track cattery milestones like a Vet Emergency Fund or Bigger Playpen powered by income.</p>
        </div>
        <button type="button" id="btn-open-goal-modal" class="btn btn-primary btn-sm">+ New Goal</button>
      </div>

      ${enriched.length === 0 ? `
        <div class="fin-empty-card">
          <h3 style="font-family:var(--font-serif); margin:0 0 6px;">No goals created yet</h3>
          <p class="muted" style="margin:0 0 14px; font-size:13.5px;">Set an income target for your cattery upgrades, show travel, or emergency vet fund.</p>
          <button type="button" class="btn btn-outline btn-sm" id="btn-empty-goal">+ Create First Goal</button>
        </div>
      ` : `
        <div class="fin-plan-list">
          ${enriched.map((g) => {
            const dateBadge = g.target_date ? g.target_date : 'Flexible';
            return `
              <div class="fin-plan-row">
                <div class="fin-plan-top">
                  <div style="display:flex; align-items:center; gap:12px;">
                    <div class="fin-goal-date-pill">${esc(dateBadge)}</div>
                    <div>
                      <strong style="font-size:15.5px;">${esc(g.name)}</strong>
                      <div class="muted" style="font-size:12px; margin-top:2px;">
                        ${g.cats.includes('ALL') ? 'All Income' : g.cats.includes('MANUAL_ONLY') ? 'Manual Contributions' : g.cats.map(esc).join(', ')}
                      </div>
                    </div>
                  </div>
                  <div style="display:flex; align-items:center; gap:10px;">
                    <span class="tabular" style="font-size:14px;">
                      <strong>${esc(formatPhp(g.saved))}</strong> <span class="muted">of ${esc(formatPhp(g.target))}</span>
                    </span>
                    <button type="button" class="btn btn-outline btn-sm add-goal-contrib-btn" data-id="${g.id}">+ Add</button>
                    <button type="button" class="litter-icon-mini danger del-goal-btn" data-id="${g.id}" title="Delete goal">&times;</button>
                  </div>
                </div>
                <div class="fin-plan-bar-track">
                  <div class="fin-plan-bar-fill ok" style="width:${g.pct}%;"></div>
                </div>
                <div class="fin-plan-foot">
                  <span class="muted tabular">
                    ${g.remaining === 0 ? 'Goal reached!' : `${esc(formatPhp(g.remaining))} to go (${g.pct}%)`}
                  </span>
                  <span class="fin-plan-status ok">${g.remaining === 0 ? 'Completed' : 'Active'}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </section>
  `;
}

export function openGoalModal({ slotEl, onSaved }) {
  if (!slotEl) return;
  const selectedCats = new Set(['ALL']);

  function draw() {
    slotEl.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-box">
          <div class="modal-header">
            <h2 style="font-size:23px; margin:0;">New Income Goal</h2>
            <button type="button" id="close-goal-modal" class="btn btn-quiet btn-sm">Close</button>
          </div>
          <form id="goal-create-form">
            <div class="form-grid">
              <div class="field">
                <label>Goal Name *</label>
                <input type="text" id="gl-name" required placeholder="e.g., Vet Emergency Fund" />
              </div>
              <div class="field">
                <label>Target Amount (PHP) *</label>
                <input type="number" step="0.01" min="1" id="gl-target" required placeholder="40000" />
              </div>
              <div class="field">
                <label>Target Date (Optional)</label>
                ${renderEditorialDateField({ id: 'gl-date', value: '', placeholder: 'Optional target date' })}
              </div>
              <div class="field">
                <label>Starting Saved (PHP)</label>
                <input type="number" step="0.01" min="0" id="gl-start" value="0" />
              </div>
              <div class="field full">
                <label>Funded By Income Categories</label>
                <div class="cat-choice-pills" style="margin-top:4px;">
                  <button type="button" class="cat-choice-pill ${selectedCats.has('ALL') ? 'active' : ''}" data-gl-cat="ALL">All Income</button>
                  <button type="button" class="cat-choice-pill ${selectedCats.has('MANUAL_ONLY') ? 'active' : ''}" data-gl-cat="MANUAL_ONLY">Manual Only</button>
                  ${INCOME_CATEGORIES.map((c) => `
                    <button type="button" class="cat-choice-pill ${selectedCats.has(c) ? 'active' : ''}" data-gl-cat="${esc(c)}">${esc(c)}</button>
                  `).join('')}
                </div>
              </div>
            </div>
            <div style="margin-top:18px;">
              <button type="submit" class="btn btn-primary">Create Goal</button>
            </div>
          </form>
        </div>
      </div>
    `;

    mountEditorialCalendar({ id: 'gl-date', allowClear: true, placeholder: 'Optional target date' });
    slotEl.querySelector('#close-goal-modal').addEventListener('click', () => { slotEl.innerHTML = ''; });
    slotEl.querySelectorAll('[data-gl-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.glCat;
        if (val === 'ALL' || val === 'MANUAL_ONLY') {
          selectedCats.clear();
          selectedCats.add(val);
        } else {
          selectedCats.delete('ALL');
          selectedCats.delete('MANUAL_ONLY');
          if (selectedCats.has(val)) selectedCats.delete(val);
          else selectedCats.add(val);
          if (selectedCats.size === 0) selectedCats.add('ALL');
        }
        draw();
      });
    });

    slotEl.querySelector('#goal-create-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      await apiFetch('/api/owner/goals', {
        method: 'POST',
        body: {
          name: document.getElementById('gl-name').value.trim(),
          target_php: Number(document.getElementById('gl-target').value),
          target_date: document.getElementById('gl-date').value || null,
          manual_saved_php: Number(document.getElementById('gl-start').value || 0),
          categories: [...selectedCats]
        }
      });
      slotEl.innerHTML = '';
      if (onSaved) await onSaved('Goal created.');
    });
  }
  draw();
}

// ============================================================================
// 4. REPORTS SUB-VIEW (Cash Flow · Account Balances · Planned Outlook)
// ============================================================================
export function renderReportsSection({ transactions, currentBalance, reportTab, reportRange }) {
  const activeTx = (transactions || []).filter((t) => !t.is_void);
  const today = todayLocal();
  const nowDate = new Date();

  const rangeDaysMap = { today: 1, '7d': 7, '30d': 30, month: nowDate.getDate(), all: 30 };
  const daysCount = rangeDaysMap[reportRange] || 30;

  function cutoffIso(daysAgo) {
    const d = new Date(nowDate.getTime() - daysAgo * 86400000);
    return d.toISOString().slice(0, 10);
  }

  let startIso = '0000-01-01';
  let prevStartIso = '0000-01-01';
  let prevEndIso = '0000-01-01';
  if (reportRange === 'today') {
    startIso = today;
    prevStartIso = cutoffIso(1);
    prevEndIso = cutoffIso(1);
  } else if (reportRange === '7d') {
    startIso = cutoffIso(6);
    prevStartIso = cutoffIso(13);
    prevEndIso = cutoffIso(7);
  } else if (reportRange === '30d') {
    startIso = cutoffIso(29);
    prevStartIso = cutoffIso(59);
    prevEndIso = cutoffIso(30);
  } else if (reportRange === 'month') {
    startIso = `${today.slice(0, 7)}-01`;
    const prevMonthDate = new Date(nowDate.getFullYear(), nowDate.getMonth() - 1, 1);
    prevStartIso = prevMonthDate.toISOString().slice(0, 10);
    prevEndIso = new Date(nowDate.getFullYear(), nowDate.getMonth(), 0).toISOString().slice(0, 10);
  }

  const periodTx = reportRange === 'all' ? activeTx : activeTx.filter((t) => t.tx_date >= startIso && t.tx_date <= today);
  const prevTx = reportRange === 'all' ? [] : activeTx.filter((t) => t.tx_date >= prevStartIso && t.tx_date <= prevEndIso);

  const periodInc = periodTx.filter((t) => t.tx_type === 'Income').reduce((a, t) => a + Number(t.amount_php || 0), 0);
  const periodExp = periodTx.filter((t) => t.tx_type === 'Expense').reduce((a, t) => a + Number(t.amount_php || 0), 0);
  const cashMargin = periodInc - periodExp;
  const incPerDay = periodInc / Math.max(1, daysCount);
  const expPerDay = periodExp / Math.max(1, daysCount);

  // Category comparison table
  const buildCatRows = (type) => {
    const map = new Map();
    for (const t of periodTx.filter((x) => x.tx_type === type)) {
      const cur = map.get(t.category) || { entries: 0, cur: 0, prev: 0 };
      cur.entries += 1;
      cur.cur += Number(t.amount_php || 0);
      map.set(t.category, cur);
    }
    for (const t of prevTx.filter((x) => x.tx_type === type)) {
      const cur = map.get(t.category) || { entries: 0, cur: 0, prev: 0 };
      cur.prev += Number(t.amount_php || 0);
      map.set(t.category, cur);
    }
    return [...map.entries()].sort((a, b) => b[1].cur - a[1].cur);
  };

  // Account Balances over time (full-width multi-series chart with Y/X axes, gridlines & account breakdown)
  const sortedAsc = [...activeTx].sort((a, b) => a.tx_date.localeCompare(b.tx_date) || a.id - b.id);
  const methodSeries = { GCash: [], 'Bank Transfer': [], Cash: [] };
  const methodStats = {
    GCash: { in: 0, out: 0, count: 0 },
    'Bank Transfer': { in: 0, out: 0, count: 0 },
    Cash: { in: 0, out: 0, count: 0 }
  };
  const running = { GCash: 0, 'Bank Transfer': 0, Cash: 0 };
  const dateLabels = [];
  for (const t of sortedAsc) {
    const m = running[t.payment_method] !== undefined ? t.payment_method : 'Cash';
    const amt = Number(t.amount_php || 0);
    if (t.tx_type === 'Income') {
      running[m] += amt;
      methodStats[m].in += amt;
    } else {
      running[m] -= amt;
      methodStats[m].out += amt;
    }
    methodStats[m].count += 1;
    dateLabels.push(t.tx_date);
    methodSeries.GCash.push({ date: t.tx_date, val: running.GCash, label: t.category });
    methodSeries['Bank Transfer'].push({ date: t.tx_date, val: running['Bank Transfer'], label: t.category });
    methodSeries.Cash.push({ date: t.tx_date, val: running.Cash, label: t.category });
  }

  function shortPeso(v) {
    const sign = v < 0 ? '-' : '';
    const abs = Math.abs(v);
    if (abs >= 1000) return `${sign}₱${(abs / 1000).toFixed(abs % 1000 === 0 ? 0 : 1)}k`;
    return `${sign}₱${Math.round(abs)}`;
  }

  function shortDateLabel(iso) {
    if (!iso || iso.length < 10) return iso || '';
    const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function renderAccountBalanceChart() {
    const ptsCount = Math.max(2, sortedAsc.length);
    const allVals = [
      ...methodSeries.GCash.map((p) => p.val),
      ...methodSeries['Bank Transfer'].map((p) => p.val),
      ...methodSeries.Cash.map((p) => p.val),
      0, 1000
    ];
    const rawMin = Math.min(...allVals);
    const rawMax = Math.max(...allVals);
    const padVal = Math.max(500, (rawMax - rawMin) * 0.12);
    const minV = Math.floor((rawMin - padVal) / 1000) * 1000;
    const maxV = Math.ceil((rawMax + padVal) / 1000) * 1000;
    const span = Math.max(1000, maxV - minV);

    const W = 1040;
    const H = 320;
    const padL = 74;
    const padR = 28;
    const padT = 22;
    const padB = 40;
    const chartW = W - padL - padR;
    const chartH = H - padT - padB;

    const xOf = (i) => padL + (i / Math.max(1, ptsCount - 1)) * chartW;
    const yOf = (v) => padT + chartH - ((v - minV) / span) * chartH;

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => minV + t * span);
    const zeroY = minV <= 0 && maxV >= 0 ? yOf(0) : null;

    const toPath = (arr) => {
      if (arr.length === 0) return `M ${padL} ${yOf(0)} L ${W - padR} ${yOf(0)}`;
      return arr.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(p.val).toFixed(1)}`).join(' ');
    };

    const renderDots = (arr, color, acctName) => arr.map((p, i) => `
      <circle cx="${xOf(i).toFixed(1)}" cy="${yOf(p.val).toFixed(1)}" r="4.5" fill="#FFFDF9" stroke="${color}" stroke-width="2.5">
        <title>${esc(acctName)} · ${esc(p.date)}: ${esc(formatPhp(p.val))} (${esc(p.label)})</title>
      </circle>
    `).join('');

    // Pick ~5 evenly spaced X labels
    const xTickIndices = [];
    const tickStep = Math.max(1, Math.floor((ptsCount - 1) / 4));
    for (let i = 0; i < ptsCount; i += tickStep) xTickIndices.push(i);
    if (xTickIndices[xTickIndices.length - 1] !== ptsCount - 1) xTickIndices.push(ptsCount - 1);

    const acctCards = [
      { key: 'GCash', label: 'GCash', color: '#244637' },
      { key: 'Bank Transfer', label: 'Bank Transfer', color: '#AE5932' },
      { key: 'Cash', label: 'Cash on Hand', color: '#B68328' }
    ];

    return `
      <div class="fin-report-kpis" style="margin-top:0;">
        ${acctCards.map((a) => `
          <div class="fin-report-kpi" style="border-left:4px solid ${a.color};">
            <div class="fin-report-kpi-label" style="display:flex; justify-content:space-between;">
              <span>${a.label}</span>
              <span>${methodStats[a.key].count} tx</span>
            </div>
            <div class="fin-report-kpi-val ${running[a.key] < 0 ? 'negative' : ''}">${esc(formatPhp(running[a.key]))}</div>
            <div style="font-size:12px; color:#57534E; margin-top:4px;">
              In <strong class="positive">${esc(formatPhp(methodStats[a.key].in))}</strong> &middot; Out <strong class="negative">${esc(formatPhp(methodStats[a.key].out))}</strong>
            </div>
          </div>
        `).join('')}
      </div>

      <div class="fin-report-card">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; margin-bottom:14px;">
          <div>
            <div class="spec-label">Money Throughout Time by Account</div>
            <h3 style="font-family:var(--font-serif); font-size:22px; margin:2px 0 0;">Account Balances Over Time</h3>
          </div>
          <div style="display:flex; gap:18px; font-size:12.5px; font-weight:600;">
            <span style="color:#244637;">● GCash (${esc(formatPhp(running.GCash))})</span>
            <span style="color:#AE5932;">● Bank (${esc(formatPhp(running['Bank Transfer']))})</span>
            <span style="color:#B68328;">● Cash (${esc(formatPhp(running.Cash))})</span>
          </div>
        </div>
        <div style="font-size:12px; color:#78716C; margin-bottom:10px;">Hover any point to inspect exact date, category, and running account balance.</div>
        <svg viewBox="0 0 ${W} ${H}" style="width:100%; height:auto; max-height:340px; display:block;">
          ${yTicks.map((val) => {
            const y = yOf(val);
            return `
              <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#EFEAE1" stroke-width="1" stroke-dasharray="4 4" />
              <text x="${padL - 10}" y="${(y + 4).toFixed(1)}" font-size="11.5" fill="#78716C" text-anchor="end">${esc(shortPeso(val))}</text>
            `;
          }).join('')}
          ${zeroY !== null ? `
            <line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${W - padR}" y2="${zeroY.toFixed(1)}" stroke="#C9BBA4" stroke-width="1.4" />
          ` : ''}
          <path d="${toPath(methodSeries.GCash)}" fill="none" stroke="#244637" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
          <path d="${toPath(methodSeries['Bank Transfer'])}" fill="none" stroke="#AE5932" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round" />
          <path d="${toPath(methodSeries.Cash)}" fill="none" stroke="#B68328" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round" />
          ${renderDots(methodSeries.GCash, '#244637', 'GCash')}
          ${renderDots(methodSeries['Bank Transfer'], '#AE5932', 'Bank Transfer')}
          ${renderDots(methodSeries.Cash, '#B68328', 'Cash')}
          ${xTickIndices.map((idx) => `
            <text x="${xOf(idx).toFixed(1)}" y="${H - 12}" font-size="11.5" fill="#78716C" text-anchor="middle">${esc(shortDateLabel(dateLabels[idx] || today))}</text>
          `).join('')}
        </svg>
      </div>
    `;
  }

  // Planned Outlook (Next 30 Days projection with Y/X axes)
  const dailyNetBurn = expPerDay;
  const projected10 = Math.max(0, currentBalance - dailyNetBurn * 5);
  const projected20 = Math.max(0, currentBalance - dailyNetBurn * 10);
  const projected30 = Math.max(0, currentBalance - dailyNetBurn * 15);
  const lowestPoint = Math.min(currentBalance, projected30);

  function renderOutlookChart() {
    const W = 1040;
    const H = 260;
    const padL = 74;
    const padR = 32;
    const padT = 22;
    const padB = 38;
    const chartW = W - padL - padR;
    const chartH = H - padT - padB;
    const maxV = Math.max(2000, Math.ceil((Math.max(currentBalance, projected30) * 1.2) / 1000) * 1000);
    const yOf = (v) => padT + chartH - (Math.max(0, v) / maxV) * chartH;

    const pts = [
      { label: `Today (${shortDateLabel(today)})`, val: currentBalance, x: padL },
      { label: '+10 Days', val: projected10, x: padL + chartW * 0.33 },
      { label: '+20 Days', val: projected20, x: padL + chartW * 0.66 },
      { label: '+30 Days', val: projected30, x: W - padR }
    ];
    const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${yOf(p.val).toFixed(1)}`).join(' ');
    const areaD = `${lineD} L ${W - padR} ${padT + chartH} L ${padL} ${padT + chartH} Z`;
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * maxV);

    return `
      <div class="fin-report-card">
        <div class="spec-label" style="margin-bottom:4px;">Next 30 Days Balance Projection</div>
        <div style="font-size:12.5px; color:#78716C; margin-bottom:12px;">Estimated runway assuming current average daily spending pace (${esc(formatPhp(dailyNetBurn))}/day).</div>
        <svg viewBox="0 0 ${W} ${H}" style="width:100%; height:auto; max-height:280px; display:block;">
          <defs>
            <linearGradient id="outlookFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#244637" stop-opacity="0.18"/>
              <stop offset="100%" stop-color="#244637" stop-opacity="0"/>
            </linearGradient>
          </defs>
          ${ticks.map((v) => {
            const y = yOf(v);
            return `
              <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#EFEAE1" stroke-width="1" stroke-dasharray="4 4" />
              <text x="${padL - 10}" y="${(y + 4).toFixed(1)}" font-size="11.5" fill="#78716C" text-anchor="end">${esc(shortPeso(v))}</text>
            `;
          }).join('')}
          <path d="${areaD}" fill="url(#outlookFill)" />
          <path d="${lineD}" fill="none" stroke="#244637" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
          ${pts.map((p, i) => `
            <circle cx="${p.x.toFixed(1)}" cy="${yOf(p.val).toFixed(1)}" r="5" fill="#FFFDF9" stroke="${i === pts.length - 1 ? '#AE5932' : '#244637'}" stroke-width="2.5">
              <title>${esc(p.label)}: ${esc(formatPhp(p.val))}</title>
            </circle>
            <text x="${p.x.toFixed(1)}" y="${(yOf(p.val) - 10).toFixed(1)}" font-size="11.5" font-weight="600" fill="#141413" text-anchor="${i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle'}">${esc(formatPhp(p.val))}</text>
            <text x="${p.x.toFixed(1)}" y="${H - 10}" font-size="11.5" fill="#78716C" text-anchor="${i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle'}">${esc(p.label)}</text>
          `).join('')}
        </svg>
      </div>
    `;
  }

  return `
    <section style="padding:20px 0;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:14px; flex-wrap:wrap; margin-bottom:18px;">
        <div class="cat-filter-pills">
          <button type="button" class="cat-filter-pill ${reportTab === 'cashflow' ? 'active' : ''}" data-rep-tab="cashflow">Cash Flow</button>
          <button type="button" class="cat-filter-pill ${reportTab === 'balances' ? 'active' : ''}" data-rep-tab="balances">Account Balances</button>
          <button type="button" class="cat-filter-pill ${reportTab === 'outlook' ? 'active' : ''}" data-rep-tab="outlook">Planned Outlook</button>
        </div>
        ${reportTab === 'cashflow' ? `
          <div class="editorial-range-links">
            ${[
              ['all', 'All Dates'],
              ['today', 'Today'],
              ['7d', 'Last 7 Days'],
              ['30d', 'Last 30 Days'],
              ['month', 'This Month']
            ].map(([k, lbl]) => `
              <button type="button" class="range-text-btn ${reportRange === k ? 'active' : ''}" data-rep-range="${k}">${lbl}</button>
            `).join('')}
          </div>
        ` : ''}
      </div>

      ${reportTab === 'cashflow' ? `
        <div class="kpi-strip kpi-strip-3" style="margin-bottom:22px; border-bottom:1px solid var(--border-hairline);">
          <div class="kpi-cell">
            <div class="kpi-label">Cash Margin</div>
            <div class="kpi-value ${cashMargin < 0 ? 'negative' : 'positive'}">${esc(formatPhp(cashMargin))}</div>
            <div class="kpi-sub">Net over selected period</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-label">Income a Day</div>
            <div class="kpi-value positive">${esc(formatPhp(incPerDay))}</div>
            <div class="kpi-sub">Avg across ${daysCount} day${daysCount === 1 ? '' : 's'}</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-label">Expenses a Day</div>
            <div class="kpi-value negative">${esc(formatPhp(expPerDay))}</div>
            <div class="kpi-sub">Avg across ${daysCount} day${daysCount === 1 ? '' : 's'}</div>
          </div>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Category</th><th class="num-col">Entries</th><th class="num-col">This Period</th><th class="num-col">Period Before</th><th class="num-col">Change</th></tr>
            </thead>
            <tbody>
              <tr style="background:#FAF4E8;">
                <td><strong>Income</strong></td>
                <td class="num-col">${periodTx.filter((t) => t.tx_type === 'Income').length}</td>
                <td class="num-col positive"><strong>${esc(formatPhp(periodInc))}</strong></td>
                <td class="num-col muted">${esc(formatPhp(prevTx.filter((t) => t.tx_type === 'Income').reduce((a, t) => a + Number(t.amount_php || 0), 0)))}</td>
                <td class="num-col muted">—</td>
              </tr>
              ${buildCatRows('Income').map(([cat, st]) => {
                const diff = st.prev === 0 ? 'New' : `${st.cur >= st.prev ? '+' : ''}${Math.round(((st.cur - st.prev) / st.prev) * 100)}%`;
                return `<tr><td>${esc(cat)}</td><td class="num-col">${st.entries}</td><td class="num-col">${esc(formatPhp(st.cur))}</td><td class="num-col muted">${esc(formatPhp(st.prev))}</td><td class="num-col muted">${diff}</td></tr>`;
              }).join('')}
              <tr style="background:#FAF4E8;">
                <td><strong>Expenses</strong></td>
                <td class="num-col">${periodTx.filter((t) => t.tx_type === 'Expense').length}</td>
                <td class="num-col negative"><strong>${esc(formatPhp(periodExp))}</strong></td>
                <td class="num-col muted">${esc(formatPhp(prevTx.filter((t) => t.tx_type === 'Expense').reduce((a, t) => a + Number(t.amount_php || 0), 0)))}</td>
                <td class="num-col muted">—</td>
              </tr>
              ${buildCatRows('Expense').map(([cat, st]) => {
                const diff = st.prev === 0 ? 'New' : `${st.cur >= st.prev ? '+' : ''}${Math.round(((st.cur - st.prev) / st.prev) * 100)}%`;
                return `<tr><td>${esc(cat)}</td><td class="num-col">${st.entries}</td><td class="num-col">${esc(formatPhp(st.cur))}</td><td class="num-col muted">${esc(formatPhp(st.prev))}</td><td class="num-col muted">${diff}</td></tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      ` : reportTab === 'balances' ? renderAccountBalanceChart() : `
        <div class="kpi-strip kpi-strip-3" style="margin-bottom:22px; border-bottom:1px solid var(--border-hairline);">
          <div class="kpi-cell">
            <div class="kpi-label">Cash Now</div>
            <div class="kpi-value">${esc(formatPhp(currentBalance))}</div>
            <div class="kpi-sub">Current available balance</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-label">Projected Lowest Point</div>
            <div class="kpi-value">${esc(formatPhp(lowestPoint))}</div>
            <div class="kpi-sub">Next 30 days estimate</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-label">Est. Daily Outflow</div>
            <div class="kpi-value negative">-${esc(formatPhp(dailyNetBurn))}</div>
            <div class="kpi-sub">Based on recent spending pace</div>
          </div>
        </div>
        ${renderOutlookChart()}
      `}
    </section>
  `;
}
