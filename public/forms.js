import { MONEY_INPUT, apiFetch, esc, newKey } from './api.js';
import { askConfirm, clearLayerError, openLayer, showLayerError, showProblem, toast } from './layers.js';

// ---------- Fields ----------

let lastId = 0;
const nextId = () => `f-${++lastId}`;

const frame = (id, label, control, { hint = '', full = false } = {}) => `
  <div class="field ${full ? 'full' : ''}">
    <label for="${id}">${label}</label>
    ${hint ? `<span class="field-hint" id="${id}-hint">${hint}</span>` : ''}
    ${control}
  </div>`;
const describedBy = (id, hint) => (hint ? `aria-describedby="${id}-hint"` : '');

/** A labelled input. `attrs` are extra attributes, `name` is the name the server uses for it. */
export function field(name, label, attrs = 'type="text"', value = '', hint = '', full = false) {
  const id = nextId();
  return frame(id, label, `<input id="${id}" name="${name}" ${attrs} ${describedBy(id, hint)} value="${esc(value ?? '')}" />`, { hint, full });
}

/** An amount in pesos. Plain text, so any keyboard works. */
export function moneyField(name, label, value = '', { required = false, hint = '', negative = false } = {}) {
  const id = nextId();
  const attrs = negative ? 'type="text" autocomplete="off" pattern="-?[0-9,]*([.][0-9]{1,2})?" title="Numbers only, for example 1,250.50 or -300"' : MONEY_INPUT;
  return frame(id, label, `
    <span class="money-input"><span aria-hidden="true">₱</span>
      <input id="${id}" name="${name}" ${attrs} ${required ? 'required' : ''} aria-describedby="${id}-unit ${hint ? `${id}-hint` : ''}" value="${esc(value ?? '')}" /></span>
    <span class="visually-hidden" id="${id}-unit">In Philippine pesos</span>`, { hint });
}

/** `options` are [value, text] or [value, text, disabled]. */
export function selectField(name, label, options, value = '', { hint = '', attrs = '', full = false } = {}) {
  const id = nextId();
  return frame(id, label, `
    <select id="${id}" name="${name}" ${attrs} ${describedBy(id, hint)}>
      ${options.map(([v, text, off]) => `<option value="${esc(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''} ${off ? 'disabled' : ''}>${esc(text)}</option>`).join('')}
    </select>`, { hint, full });
}

export function textField(name, label, value = '', { max = 240, hint = '', required = false, full = true } = {}) {
  const id = nextId();
  return frame(id, label, `<textarea id="${id}" name="${name}" maxlength="${max}" ${required ? 'required' : ''} ${describedBy(id, hint)}>${esc(value ?? '')}</textarea>`, { hint, full });
}

export const checkField = (name, label, on = false, value = '1') => `
  <label class="check-label"><input type="checkbox" name="${name}" value="${esc(value)}" ${on ? 'checked' : ''} /> <span>${label}</span></label>`;

export const radioField = (name, legend, options, value) => `
  <fieldset class="field"><legend>${legend}</legend>
    ${options.map(([v, label, hint]) => `
      <label class="check-label"><input type="radio" name="${name}" value="${esc(v)}" ${v === value ? 'checked' : ''} />
        <span>${label}${hint ? `<small>${hint}</small>` : ''}</span></label>`).join('')}
  </fieldset>`;

// ---------- Chips ----------

export function renderChips(name, options, selected) {
  return options.map(({ value, label }) => {
    const on = selected.includes(value);
    return `<button type="button" class="chip ${on ? 'active' : ''}" data-chip="${name}" data-value="${esc(value)}" aria-pressed="${on}">${esc(label)}</button>`;
  }).join('');
}

export const chipField = (name, legend, options, selected, hint = '') => `
  <fieldset class="field"><legend>${legend}</legend>
    ${hint ? `<span class="field-hint">${hint}</span>` : ''}
    <div class="chip-group">${renderChips(name, options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o)), selected)}</div>
  </fieldset>`;

export const readChips = (root, name) => [...root.querySelectorAll(`[data-chip="${name}"][aria-pressed="true"]`)].map((c) => c.dataset.value);

/** Lets a row of chips be switched on and off. Returns a function that reads the chosen values. */
export function bindChips(root, name, { multiple = false, onChange = () => {} } = {}) {
  const chips = [...root.querySelectorAll(`[data-chip="${name}"]`)];
  chips.forEach((chip) => chip.addEventListener('click', () => {
    chips.forEach((c) => {
      const was = c.getAttribute('aria-pressed') === 'true';
      const on = multiple ? (c === chip) !== was : c === chip;
      c.setAttribute('aria-pressed', String(on));
      c.classList.toggle('active', on);
    });
    onChange(readChips(root, name));
  }));
  return () => readChips(root, name);
}

// ---------- Errors beside their fields ----------

export function clearFieldErrors(root) {
  root.querySelectorAll('.field-error').forEach((el) => el.remove());
  root.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
}

/** Puts each message next to its input and returns those that found one, as { input, message }. */
export function showFieldErrors(root, fields) {
  const placed = [];
  for (const [name, message] of Object.entries(fields || {})) {
    const input = root.querySelector(`[name="${CSS.escape(name)}"], [data-chip="${CSS.escape(name)}"]`);
    const holder = input?.closest('.field');
    if (!holder) continue;
    const note = document.createElement('span');
    note.className = 'field-error';
    note.id = nextId();
    note.textContent = message;
    holder.append(note);
    input.setAttribute('aria-invalid', 'true');
    if (!input.dataset.hints) input.dataset.hints = input.getAttribute('aria-describedby') || ' ';
    input.setAttribute('aria-describedby', `${input.dataset.hints} ${note.id}`.trim());
    placed.push({ input, message });
  }
  return placed;
}

/** The whole of what went wrong: a summary that leads to each field, and a note beside it. */
export function showSaveError(layer, err, actions = []) {
  clearFieldErrors(layer.body);
  const placed = showFieldErrors(layer.body, err.fields);
  const box = showLayerError(layer, err.message, actions);
  if (placed.length > 0) {
    const list = document.createElement('ul');
    for (const { input, message } of placed) {
      const item = document.createElement('li');
      const link = Object.assign(document.createElement('button'), { type: 'button', className: 'text-link', textContent: message });
      link.addEventListener('click', () => input.focus());
      item.append(link);
      list.append(item);
    }
    if (placed.length > 1 || placed[0].message !== err.message) box.append(list);
    placed[0].input.focus();
  }
}

// ---------- Saving ----------

/**
 * Holds what one form needs to save safely: one key for as long as the form is open, and the version
 * of the record it was opened with.
 */
export function saver({ record = null, onChecking = () => {} } = {}) {
  const state = { key: newKey(), version: record?.row_version };
  return {
    save: (url, { method = 'POST', body = {} } = {}) => apiFetch(url, {
      method, key: state.key, onChecking, body: state.version === undefined ? body : { expected_version: state.version, ...body }
    }),
    /** Keeps the draft and lets it replace the newer version on purpose. */
    adopt: (version) => { state.version = version; },
    /** For recording another, separate thing. */
    renew: () => { state.key = newKey(); }
  };
}

/** The choices to offer after a save was refused because the record changed meanwhile. */
export function staleChoices({ err, onReload, onKeep }) {
  if (err.code !== 'STALE_RECORD') return [];
  return [
    ...(onReload ? [{ label: 'Reload Latest', onClick: onReload }] : []),
    ...(err.details?.current_version && onKeep ? [{ label: 'Keep My Draft', onClick: () => onKeep(err.details.current_version) }] : [])
  ];
}

const snapshot = (form) => JSON.stringify([
  [...new FormData(form)].filter(([, v]) => typeof v === 'string'),
  [...form.querySelectorAll('input[type="file"]')].map((i) => i.files.length),
  [...form.querySelectorAll('[data-chip][aria-pressed="true"]')].map((c) => c.dataset.chip + c.dataset.value)
]);

/**
 * A pop-up with a form. `onSubmit(data, { save, layer, form })` sends it with `save(url, { method, body })`
 * and may return a message. `record` is what is being edited, `reload` refreshes the page behind.
 */
export function openForm({ title, fields, submitLabel = 'Save', className = '', record = null, onSubmit, onReady = () => {}, reload = null }) {
  let clean = '';
  const layer = openLayer({
    title,
    className,
    isDirty: () => snapshot(form) !== clean,
    body: `
      <form novalidate>
        ${fields}
        <div class="layer-buttons sticky-save">
          <button type="submit" class="btn btn-primary">${esc(submitLabel)}</button>
          <button type="button" class="btn btn-quiet" data-cancel>Cancel</button>
          <span class="save-state" role="status"></span>
        </div>
      </form>`
  });
  const form = layer.body.querySelector('form');
  const button = form.querySelector('[type="submit"]');
  const status = form.querySelector('.save-state');
  const { save, adopt } = saver({ record, onChecking: () => { status.textContent = 'Checking save status...'; } });

  form.querySelector('[data-cancel]').addEventListener('click', layer.requestClose);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearLayerError(layer);
    clearFieldErrors(form);
    const invalid = [...form.elements].find((el) => el.willValidate && !el.checkValidity());
    if (invalid) {
      showSaveError(layer, { message: 'Check the marked field.', fields: { [invalid.name]: invalid.validity.patternMismatch ? invalid.title : invalid.validationMessage } });
      invalid.focus();
      return;
    }
    button.disabled = true;
    status.textContent = 'Saving...';
    try {
      const message = await onSubmit(new FormData(form), { save, layer, form });
      layer.close();
      if (message) toast(message);
      if (reload) await reload();
    } catch (err) {
      if (!layer.isOpen) {
        toast(err.message, true);
        return;
      }
      showSaveError(layer, err, staleChoices({
        err,
        onReload: reload && (() => { layer.close(); reload(); }),
        onKeep: (version) => {
          adopt(version);
          showLayerError(layer, 'Your draft is kept. Saving now replaces the newer version.');
        }
      }));
    } finally {
      button.disabled = false;
      status.textContent = '';
    }
  });
  onReady(form, layer);
  clean = snapshot(form);
  return layer;
}

/**
 * One action behind one button: asks first when `confirm` is given, sends it, then reports how it went.
 * With `confirm.input` the typed text is sent as the reason. A lost answer can be checked again with the same key.
 */
export async function act({ url, method = 'POST', body = {}, record = null, confirm = null, message = '', done = () => {} }) {
  const answer = confirm ? await askConfirm(confirm) : true;
  if (!answer) return null;
  const { save } = saver({ record, onChecking: () => toast('Checking save status...') });
  for (;;) {
    try {
      const result = await save(url, { method, body: { ...body, ...(confirm?.input ? { reason: answer === true ? '' : answer } : {}) } });
      const text = typeof message === 'function' ? message(result) : message;
      if (text) toast(text);
      await done(result);
      return result;
    } catch (err) {
      if (err.code === 'UNKNOWN_SAVE') {
        if (await showProblem({ title: 'Could Not Confirm the Save', message: err.message, retryLabel: 'Check Again' })) continue;
      } else {
        await showProblem({ message: err.code === 'STALE_RECORD' ? 'This changed somewhere else since you opened it. The latest version is shown now.' : err.message });
        if (err.status === 409) await done(null);
      }
      return null;
    }
  }
}
