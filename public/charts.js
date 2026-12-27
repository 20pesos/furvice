import { HIDDEN, amountsHidden, esc, formatDate, formatPhp, shortMonth } from './api.js';

// Checked for color-blind separation against the page background, in this order
const SLICE_COLORS = ['#AE5932', '#00929C', '#C08A1A', '#2F6DB0', '#728F2E', '#B0406A'];
const REST_COLOR = '#8A8580';
const UNASSIGNED_COLOR = '#CFCAC4';
const RADIUS = 86; // of the donut, in a drawing 200 wide

/** The biggest six get their own color. Everything after that shares one gray slice. */
export function assignColors(items) {
  const colors = new Map();
  items.filter((i) => i.cat_id !== null).slice(0, SLICE_COLORS.length)
    .forEach((item, i) => colors.set(item.label, SLICE_COLORS[i]));
  // A color the owner chose for a category wins. Two slices never share one, or they could not be told apart.
  for (const item of items.filter((i) => i.color)) {
    const other = [...colors].find(([label, color]) => color === item.color && label !== item.label);
    if (other && colors.has(item.label)) colors.set(other[0], colors.get(item.label));
    else if (other) colors.delete(other[0]);
    colors.set(item.label, item.color);
  }
  return colors;
}

function colorOf(item, colors) {
  if (item.cat_id === null) return UNASSIGNED_COLOR;
  return colors.get(item.label) || REST_COLOR;
}

function percent(part, total) {
  const pct = (part / total) * 100;
  return pct > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`;
}

const SHOWN_ROWS = 6;

/** A large donut with a list that is its legend and its table. The longer tail of the list waits behind a button. */
export function renderDonut(container, { items, total, colors, emptyText, label = 'Expenses' }) {
  if (items.length === 0 || total <= 0) {
    container.innerHTML = `
      <div class="donut-layout is-empty"><div class="donut">
        <svg viewBox="0 0 200 200" aria-hidden="true"><circle class="donut-slice" r="${RADIUS}" cx="100" cy="100" stroke="#E7E5E4" /></svg>
        <div class="donut-center"><span>${esc(emptyText)}</span></div></div></div>`;
    return;
  }

  const slices = [];
  items.forEach((item, index) => {
    const color = colorOf(item, colors);
    const rest = color === REST_COLOR ? slices.find((s) => s.color === REST_COLOR) : null;
    if (rest) {
      rest.value += item.total_php;
      rest.rows.push(index);
      rest.label = 'All others';
    } else {
      slices.push({ label: item.label, value: item.total_php, color, rows: [index] });
    }
  });

  const around = 2 * Math.PI * RADIUS;
  const gap = slices.length > 1 ? 1.6 : 0;
  let start = 0;
  const arcs = slices.map((s, i) => {
    const length = (s.value / total) * around;
    const arc = `<circle class="donut-slice" data-slice="${i}" r="${RADIUS}" cx="100" cy="100" stroke="${s.color}"
      stroke-dasharray="${Math.max(length - gap, 1).toFixed(2)} ${around.toFixed(2)}" stroke-dashoffset="${(-start).toFixed(2)}" />`;
    start += length;
    return arc;
  }).join('');
  // One row more than the limit is shown instead of a button that reveals a single row
  const folded = items.length > SHOWN_ROWS + 1;

  container.innerHTML = `
    <div class="donut-layout">
      <div class="donut">
        <svg viewBox="0 0 200 200" role="img" aria-label="Pie chart of ${esc(label.toLowerCase())}, total ${esc(formatPhp(total))}. The list has every amount.">
          <g transform="rotate(-90 100 100)">${arcs}</g>
        </svg>
        <div class="donut-center" aria-hidden="true">
          <span data-center-label></span>
          <strong class="tabular" data-center-value></strong>
          <span class="tabular" data-center-share></span>
        </div>
      </div>
      <div class="donut-legend">
        <ul class="donut-list">
          ${items.map((item, i) => `
            <li data-row="${i}" ${folded && i >= SHOWN_ROWS ? 'hidden' : ''}>
              <span class="color-key" style="background:${colorOf(item, colors)}"></span>
              <span class="donut-name">${esc(item.label)}</span>
              <span class="tabular">${esc(formatPhp(item.total_php))}</span>
              <span class="tabular muted">${percent(item.total_php, total)}</span>
            </li>`).join('')}
        </ul>
        ${folded ? `<button type="button" class="text-link" data-unfold>Show All ${items.length}</button>` : ''}
      </div>
    </div>`;

  container.querySelector('[data-unfold]')?.addEventListener('click', (e) => {
    container.querySelectorAll('[data-row][hidden]').forEach((row) => { row.hidden = false; });
    e.currentTarget.remove();
  });
  const setCenter = (name, value, share) => {
    container.querySelector('[data-center-label]').textContent = name;
    container.querySelector('[data-center-value]').textContent = formatPhp(value);
    container.querySelector('[data-center-share]').textContent = share;
  };
  const highlight = (sliceIndex, name, value) => {
    const active = sliceIndex !== null;
    container.querySelectorAll('[data-slice]').forEach((el) => {
      el.classList.toggle('dim', active && Number(el.dataset.slice) !== sliceIndex);
    });
    container.querySelectorAll('[data-row]').forEach((el) => {
      el.classList.toggle('active', active && slices[sliceIndex].rows.includes(Number(el.dataset.row)));
    });
    if (active) setCenter(name, value, percent(value, total));
    else setCenter(label, total, '');
  };

  container.querySelectorAll('[data-slice]').forEach((el) => {
    const i = Number(el.dataset.slice);
    el.addEventListener('pointerenter', () => highlight(i, slices[i].label, slices[i].value));
    el.addEventListener('pointerleave', () => highlight(null));
  });
  container.querySelectorAll('[data-row]').forEach((el) => {
    const i = Number(el.dataset.row);
    const sliceIndex = slices.findIndex((s) => s.rows.includes(i));
    el.addEventListener('pointerenter', () => highlight(sliceIndex, items[i].label, items[i].total_php));
    el.addEventListener('pointerleave', () => highlight(null));
  });
  highlight(null);
}

/** Income and expenses of a period as two bars on one scale, under the margin they leave. */
export function renderMargin({ income_php: income, expense_php: expense, cash_margin_php: margin }, days) {
  const top = Math.max(income, expense) || 1;
  const bar = (name, value, key) => `
    <div class="margin-row"><dt>${name}</dt><dd class="tabular">${esc(formatPhp(value))}</dd>
      <span class="margin-bar" aria-hidden="true"><span class="${key}" style="width:${((value / top) * 100).toFixed(1)}%"></span></span></div>`;
  return `
    <h2>Cash Margin <span class="muted">${esc(days)}</span></h2>
    <p class="margin-figure tabular ${margin < 0 ? 'negative' : margin > 0 ? 'positive' : ''}">${margin > 0 ? '+' : ''}${esc(formatPhp(margin))}</p>
    <dl class="margin-bars">${bar('Income', income, 'key-income')}${bar('Expenses', expense, 'key-expense')}</dl>`;
}

// Rounds the top of the scale up to 1, 2, 2.5 or 5 times a power of ten
function niceStep(max, steps) {
  const raw = max / steps;
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].find((n) => n * power >= raw) * power;
}

function shortPhp(value) {
  if (amountsHidden()) return HIDDEN;
  if (value < 0) return `-${shortPhp(-value)}`;
  if (value >= 1e6) return `₱${Number((value / 1e6).toFixed(2))}M`;
  return value >= 1000 ? `₱${Number((value / 1000).toFixed(1))}k` : `₱${value}`;
}

/** The numbers behind a chart, for anyone who would rather read them. The first column names the row. */
export const asTable = (label, head, rows) => `
  <details class="chart-table"><summary>${esc(label)}</summary>
    <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(label)}"><table class="report-table tabular">
      <thead><tr>${head.map((h, i) => `<th scope="col" ${i > 0 ? 'class="num-col"' : ''}>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(([name, ...cells]) => `<tr><th scope="row">${esc(name)}</th>${cells.map((c) => `<td class="num-col">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div></details>`;

/** Six months of income beside expenses. Each month is one button. */
export function renderMonthChart(container, months, onSelect) {
  if (months.every((m) => m.income === 0 && m.expense === 0)) {
    container.innerHTML = '<p class="muted">No income or expenses in the last six months.</p>';
    return;
  }
  const biggest = Math.max(...months.map((m) => Math.max(m.income, m.expense))) || 1000;
  const step = niceStep(biggest, 4);
  const steps = Math.ceil(biggest / step);
  const top = step * steps;
  const height = (value) => (value > 0 ? `max(2px, ${((value / top) * 100).toFixed(2)}%)` : '0');

  container.innerHTML = `
    <div class="month-legend">
      <span><span class="color-key key-income"></span>Income</span>
      <span><span class="color-key key-expense"></span>Expenses</span>
    </div>
    <div class="month-chart">
      <div class="month-scale tabular" aria-hidden="true">
        ${Array.from({ length: steps + 1 }, (_, i) => `<span style="bottom:${(i / steps) * 100}%">${shortPhp(step * i)}</span>`).join('')}
      </div>
      <div class="month-plot">
        <div class="month-lines" aria-hidden="true">
          ${Array.from({ length: steps + 1 }, (_, i) => `<span style="bottom:${(i / steps) * 100}%"></span>`).join('')}
        </div>
        ${months.map((m) => `
          <button type="button" class="month" data-month="${m.month}"
            aria-label="${shortMonth(m.month)} ${m.month.slice(0, 4)}: income ${esc(formatPhp(m.income))}, expenses ${esc(formatPhp(m.expense))}. Show expense breakdown.">
            <span class="month-bars">
              <span class="month-bar key-income" style="height:${height(m.income)}"></span>
              <span class="month-bar key-expense" style="height:${height(m.expense)}"></span>
            </span>
            <span class="month-name">${shortMonth(m.month)}</span>
            <span class="month-tip tabular" aria-hidden="true">
              <span>Income <b>${esc(formatPhp(m.income))}</b></span>
              <span>Expenses <b>${esc(formatPhp(m.expense))}</b></span>
              <span>Cash margin <b>${esc(formatPhp(m.net_profit))}</b></span>
            </span>
          </button>
        `).join('')}
      </div>
    </div>
    ${asTable('Show as a Table', ['Month', 'Income', 'Expenses', 'Cash Margin'], months.map((m) => [`${shortMonth(m.month)} ${m.month.slice(0, 4)}`, formatPhp(m.income), formatPhp(m.expense), formatPhp(m.net_profit)]))}
  `;
  container.querySelectorAll('.month').forEach((btn) => {
    btn.addEventListener('click', () => onSelect(btn.dataset.month));
  });
}

/** A balance over time. `label` says what the line is, for people who cannot see it. */
export function renderBalanceLine(container, points, label) {
  const values = points.map((p) => p.balance_php);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const step = niceStep(high - low || 1000, 4);
  const bottom = Math.floor(low / step) * step;
  const top = Math.max(Math.ceil(high / step) * step, bottom + step);
  const y = (value) => 100 - ((value - bottom) / (top - bottom)) * 100;
  const x = (i) => (points.length > 1 ? (i / (points.length - 1)) * 100 : 50);
  const ticks = Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, i) => bottom + i * step);
  const [first, last] = [points[0], points[points.length - 1]];
  // Balances change on a day and then hold, so the line moves in steps
  const path = points.map((p, i) => (i === 0 ? `M${x(0)} ${y(p.balance_php)}` : `H${x(i).toFixed(2)}V${y(p.balance_php).toFixed(2)}`)).join('');

  container.innerHTML = `
    <div class="line-chart" role="img" aria-label="${esc(label)}: ${esc(formatPhp(first.balance_php))} on ${formatDate(first.date)}, ${esc(formatPhp(last.balance_php))} on ${formatDate(last.date)}.">
      <div class="line-scale tabular" aria-hidden="true">${ticks.map((t) => `<span style="top:${y(t)}%">${shortPhp(t)}</span>`).join('')}</div>
      <div class="line-plot">
        ${ticks.map((t) => `<span class="line-rule ${t === 0 ? 'zero' : ''}" style="top:${y(t)}%"></span>`).join('')}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="${path}" /></svg>
        <span class="line-cursor" hidden></span>
        <span class="line-dot" hidden></span>
        <span class="line-tip tabular" hidden></span>
      </div>
      <div class="line-dates tabular" aria-hidden="true"><span>${formatDate(first.date)}</span><span>${formatDate(last.date)}</span></div>
    </div>
    ${asTable('Show as a Table', ['Date', 'Balance'], points.filter((p, i) => i === 0 || i === points.length - 1 || p.balance_php !== points[i - 1].balance_php).map((p) => [formatDate(p.date), formatPhp(p.balance_php)]))}`;

  const plot = container.querySelector('.line-plot');
  const [cursor, dot, tip] = ['.line-cursor', '.line-dot', '.line-tip'].map((c) => plot.querySelector(c));
  const show = (on) => [cursor, dot, tip].forEach((el) => { el.hidden = !on; });
  plot.addEventListener('pointermove', (e) => {
    const box = plot.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    const i = Math.round(share * (points.length - 1));
    cursor.style.left = `${x(i)}%`;
    dot.style.left = `${x(i)}%`;
    dot.style.top = `${y(points[i].balance_php)}%`;
    tip.innerHTML = `${formatDate(points[i].date)} <b>${esc(formatPhp(points[i].balance_php))}</b>`;
    tip.style.left = `${x(i)}%`;
    tip.style.transform = `translateX(-${x(i)}%)`;
    show(true);
  });
  plot.addEventListener('pointerleave', () => show(false));
}
