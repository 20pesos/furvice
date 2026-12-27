import { icon } from '../../icons.js';
import { redraw, toast } from '../../layers.js';
import { renderFinanceTabs, showCurrentTab } from '../../money.js';

/** The link back to the list a detail page belongs to. */
export const backLink = (href, label) => `<a class="back-link" href="${href}" data-link="${href}" data-back>${icon('left')} ${label}</a>`;

/** The actions that are not needed every day, behind one button. */
export const moreMenu = (label, buttons) => `<details class="row-menu"><summary aria-label="More for ${label}">${icon('more')}</summary><span class="menu-list">${buttons}</span></details>`;
export const menuButton = (name, id, label, look = 'btn-quiet') => `<button type="button" class="btn ${look} btn-sm" data-${name}="${id}">${label}</button>`;

/**
 * Shared frame of the finance pages. `fetch(id)` gets the data, `draw(data)` returns the HTML and
 * `bind({ data, load, on, saved })` wires it up; `on('edit', fn)` listens to every [data-edit].
 */
export function page({ title, button = '', parent = null, fetch, draw, bind }) {
  return async (ctx, id) => {
    const { root, isStale } = ctx;
    async function load() {
      const data = await fetch(id, ctx);
      if (isStale()) return;
      const open = [...root.querySelectorAll('details[id][open]')].map((d) => d.id);
      redraw(root, `
        <div class="container finances money-page">
          ${renderFinanceTabs()}
          ${parent ? backLink(...parent) : ''}
          <header class="page-head">
            <h1>${typeof title === 'function' ? title(data) : title}</h1>
            ${button ? `<button type="button" class="btn btn-primary" data-new>${icon('plus')} ${button}</button>` : ''}
          </header>
          ${draw(data, ctx)}
        </div>`);
      open.forEach((detailsId) => { const el = document.getElementById(detailsId); if (el) el.open = true; });
      showCurrentTab(root);
      const on = (name, handler) => root.querySelectorAll(`[data-${name}]`).forEach((el) => {
        el.addEventListener('click', () => handler(Number(el.getAttribute(`data-${name}`)), el));
      });
      // For the entry pop-up, which reports in words what it saved
      const saved = (message) => {
        if (message) toast(message);
        return load();
      };
      bind({ root, data, load, on, saved, ctx, id });
    }
    await load();
  };
}

export const groupsOf = (list) => list.filter(([, items]) => items.length > 0);
