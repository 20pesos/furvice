import { esc } from './api.js';
import { icon } from './icons.js';

// Pop-ups can sit on top of each other. The last one opened is the active one: Escape and the x
// close it and reveal the one underneath. Everything behind it is inert until then.
const stack = [];
const topLayer = () => stack[stack.length - 1];

// Stops the page behind from scrolling, and keeps it from jumping when its scrollbar goes away
function lockPage() {
  const locked = stack.length > 0;
  const page = document.documentElement;
  for (const el of document.body.children) {
    if (!el.classList.contains('toast')) el.inert = locked && el !== topLayer().root;
  }
  if (locked === page.classList.contains('has-layer')) return;
  page.style.paddingRight = locked ? `${window.innerWidth - page.clientWidth}px` : '';
  page.classList.toggle('has-layer', locked);
}

document.addEventListener('keydown', (e) => {
  const top = topLayer();
  const menu = e.key === 'Escape' ? (top?.root || document).querySelector('details.row-menu[open]') : null;
  if (menu) {
    menu.open = false;
    menu.querySelector('summary').focus();
    e.preventDefault();
    return;
  }
  if (!top) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    top.requestClose();
    return;
  }
  if (e.key !== 'Tab') return;
  const items = [...top.root.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex="0"]')]
    .filter((el) => !el.disabled && el.offsetParent !== null);
  if (items.length === 0) return;
  const [first, last] = [items[0], items[items.length - 1]];
  if (e.shiftKey && (document.activeElement === first || document.activeElement === top.panel)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
});

window.addEventListener('beforeunload', (e) => {
  if (hasUnsavedForm()) e.preventDefault();
});

// ---------- Focus ----------

/** Returns a function that finds `el` again, also after its part of the page was drawn anew. */
export function rememberFocus(el) {
  if (!el || el === document.body) return () => null;
  const marks = el.id ? [`#${CSS.escape(el.id)}`]
    : [...el.attributes].filter((a) => /^(data-|name$|href$)/.test(a.name)).map((a) => `[${a.name}="${CSS.escape(a.value)}"]`);
  return () => (el.isConnected ? el : marks.length > 0 ? document.querySelector(`${el.tagName.toLowerCase()}${marks.join('')}`) : null);
}

/** Replaces the content of `root` and keeps the keyboard focus where it was. */
export function redraw(root, html) {
  const hadFocus = root.contains(document.activeElement);
  const find = rememberFocus(document.activeElement);
  root.innerHTML = html;
  if (hadFocus) find()?.focus({ preventScroll: true });
}

// ---------- Telling the page behind ----------

/** Fired on the document after something was saved in a pop-up, for everything that shows the same records. */
export const CHANGED = 'furvice:changed';
export const announceChange = () => document.dispatchEvent(new Event(CHANGED));
export const hasLayer = () => stack.length > 0;

// ---------- Layers ----------

/**
 * kind: "screen" covers the whole screen, "dialog" is a centred box.
 * action: optional HTML for the top right corner.
 * isDirty: says whether closing would throw away something the owner typed.
 */
export function openLayer({ title, kind = 'dialog', className = '', body = '', action = '', onClose = null, isDirty = () => false }) {
  const findOpener = rememberFocus(document.activeElement);
  const root = document.createElement('div');
  const titleId = `layer-title-${Math.random().toString(36).slice(2)}`;
  root.className = `layer layer-${kind} ${className}`;
  root.innerHTML = `
    <div class="layer-panel" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1">
      <header class="layer-head">
        <button type="button" class="icon-btn" data-close aria-label="Close">${icon('close')}</button>
        <h2 id="${titleId}">${esc(title)}</h2>
        <div class="layer-action">${action}</div>
      </header>
      <div class="layer-body">${body}</div>
    </div>
  `;

  const layer = {
    root,
    panel: root.querySelector('.layer-panel'),
    body: root.querySelector('.layer-body'),
    isOpen: true,
    isDirty: () => layer.isOpen && isDirty(),
    isTop: () => topLayer() === layer,
    setTitle: (text) => { root.querySelector('.layer-head h2').textContent = text; },
    /** Closes without asking. */
    close() {
      if (!layer.isOpen) return;
      layer.isOpen = false;
      stack.splice(stack.indexOf(layer), 1);
      root.remove();
      lockPage();
      findOpener()?.focus({ preventScroll: true });
      if (onClose) onClose();
    },
    /** Closes, after asking when something typed would be lost. */
    async requestClose() {
      if (!layer.isDirty() || await askDiscard()) layer.close();
    }
  };
  root.querySelector('[data-close]').addEventListener('click', layer.requestClose);

  document.body.append(root);
  stack.push(layer);
  lockPage();
  layer.panel.focus({ preventScroll: true });
  return layer;
}

const askDiscard = () => askConfirm({
  title: 'Discard your changes?',
  message: 'What you entered here has not been saved.',
  confirmLabel: 'Discard',
  cancelLabel: 'Keep Editing',
  danger: true
});

export const hasUnsavedForm = () => stack.some((layer) => layer.isDirty());

/** Asks before moving to another page would throw away a form. Resolves to false to stay. */
export const confirmLeave = async () => !hasUnsavedForm() || askDiscard();

/** Closes everything, or `down` and what lies above it. */
export function closeAllLayers(down = null) {
  while (stack.length > 0 && (!down || down.isOpen)) topLayer().close();
}

/** Shows a message above a layer's content. `actions` are { label, onClick }. */
export function showLayerError(layer, message, actions = []) {
  clearLayerError(layer);
  const box = document.createElement('div');
  box.className = 'notice notice-error layer-error';
  box.setAttribute('role', 'alert');
  box.innerHTML = `<p>${esc(message)}</p>${actions.length > 0 ? `<div class="notice-actions">${actions.map((a, i) => `<button type="button" class="btn btn-outline btn-sm" data-choice="${i}">${esc(a.label)}</button>`).join('')}</div>` : ''}`;
  box.querySelectorAll('[data-choice]').forEach((btn) => btn.addEventListener('click', () => actions[Number(btn.dataset.choice)].onClick()));
  layer.body.prepend(box);
  box.scrollIntoView({ block: 'nearest' });
  return box;
}

export function clearLayerError(layer) {
  layer.root.querySelector('.layer-error')?.remove();
}

/**
 * Asks a question. Resolves to false when dismissed, otherwise true (or the typed text with `input`).
 * The keyboard starts on Cancel, so Enter never confirms by accident.
 */
export function askConfirm({ title, message, details = '', confirmLabel, cancelLabel = 'Cancel', danger = false, input = null }) {
  return new Promise((resolve) => {
    let answer = false;
    const layer = openLayer({
      title,
      className: 'layer-narrow',
      onClose: () => resolve(answer),
      body: `
        <form>
          ${message ? `<p>${esc(message)}</p>` : ''}
          ${details}
          ${input ? `
            <div class="field">
              <label for="confirm-input">${esc(input.label)}</label>
              <input type="text" id="confirm-input" maxlength="200" value="${esc(input.value || '')}" ${input.required ? 'required' : ''} />
            </div>` : ''}
          <div class="layer-buttons">
            <button type="submit" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${esc(confirmLabel)}</button>
            <button type="button" class="btn btn-quiet" data-cancel>${esc(cancelLabel)}</button>
          </div>
        </form>
      `
    });
    layer.body.querySelector('[data-cancel]').addEventListener('click', layer.close);
    layer.body.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      answer = input ? layer.body.querySelector('#confirm-input').value.trim() || input.value || true : true;
      layer.close();
    });
    if (!input) layer.body.querySelector('[data-cancel]').focus();
  });
}

/** Something was not saved. Stays until it is read, unlike a toast. Resolves to true when `retryLabel` is chosen. */
export function showProblem({ title = 'Not Saved', message, retryLabel = '' }) {
  return new Promise((resolve) => {
    let retry = false;
    const layer = openLayer({
      title,
      className: 'layer-narrow',
      onClose: () => resolve(retry),
      body: `
        <p role="alert">${esc(message)}</p>
        <div class="layer-buttons">
          ${retryLabel ? `<button type="button" class="btn btn-primary" data-retry>${esc(retryLabel)}</button>` : ''}
          <button type="button" class="btn btn-quiet" data-ok>Close</button>
        </div>`
    });
    layer.body.querySelector('[data-ok]').addEventListener('click', layer.close);
    layer.body.querySelector('[data-retry]')?.addEventListener('click', () => {
      retry = true;
      layer.close();
    });
    layer.body.querySelector('[data-ok]').focus();
  });
}

/** A short message at the bottom of the screen that goes away by itself. */
export function toast(message, isError = false) {
  document.querySelector('.toast')?.remove();
  const box = document.createElement('div');
  box.className = `toast ${isError ? 'toast-error' : ''}`;
  box.setAttribute('role', isError ? 'alert' : 'status');
  box.textContent = message;
  document.body.append(box);
  setTimeout(() => box.remove(), isError ? 8000 : 4000);
}
