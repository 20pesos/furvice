import { apiFetch, esc, newKey, plural, readFileAsDataUrl } from './api.js';
import { act } from './forms.js';
import { icon } from './icons.js';
import { openLayer, toast } from './layers.js';
import { FINANCES } from './money.js';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES = 10;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** Checks chosen images. Returns { files, problems }; each file has its own slot, so a retry never adds it twice. */
export function readFiles(list, used = 0) {
  const files = [];
  const problems = [];
  for (const file of list) {
    if (!TYPES.includes(file.type)) problems.push(`${file.name} is not a JPEG, PNG or WebP image.`);
    else if (file.size > MAX_FILE_BYTES) problems.push(`${file.name} is larger than 10 MB.`);
    else if (used + files.length >= MAX_FILES) problems.push(`An entry can have up to ${MAX_FILES} images, so ${file.name} was left out.`);
    else files.push({ file, slot: newKey(), key: newKey(), url: URL.createObjectURL(file) });
  }
  return { files, problems };
}

const upload = async (entryId, { file, slot, key }) => apiFetch(`${FINANCES}/transactions/${entryId}/attachments`, {
  method: 'POST', key, body: { filename: file.name, slot_key: slot, data_base64: await readFileAsDataUrl(file) }
});

/** Attaches images to an entry that is already saved. Whatever fails can be tried again on its own. */
export async function uploadReceipts(entryId, files, onChanged) {
  let left = [];
  for (const item of files) {
    try {
      await upload(entryId, item);
      URL.revokeObjectURL(item.url);
    } catch (err) {
      left.push({ ...item, error: err.message });
    }
  }
  if (files.length > left.length) onChanged();
  if (left.length === 0) return;

  const layer = openLayer({ title: 'Entry Saved, Images Missing', className: 'layer-narrow', isDirty: () => left.length > 0 });
  const draw = () => {
    layer.body.innerHTML = `
      <p role="alert">The entry is saved. ${plural(left.length, 'image')} could not be attached.</p>
      <ul class="ruled-list">
        ${left.map((f, i) => `
          <li class="ruled-row"><div class="ruled-main"><strong>${esc(f.file.name)}</strong><span class="ruled-note negative">${esc(f.error)}</span></div>
            <button type="button" class="btn btn-primary btn-sm" data-retry="${i}">Retry Image</button></li>`).join('')}
      </ul>
      <div class="layer-buttons"><button type="button" class="btn btn-quiet" data-leave>Continue Without ${left.length === 1 ? 'It' : 'Them'}</button></div>`;
    layer.body.querySelector('[data-leave]').addEventListener('click', layer.close);
    layer.body.querySelectorAll('[data-retry]').forEach((btn) => btn.addEventListener('click', async () => {
      const item = left[Number(btn.dataset.retry)];
      btn.disabled = true;
      btn.textContent = 'Trying...';
      try {
        await upload(entryId, item);
        left = left.filter((f) => f !== item);
        toast(`${item.file.name} attached.`);
        onChanged();
      } catch (err) {
        item.error = err.message;
      }
      if (left.length === 0) layer.close();
      else if (layer.isOpen) draw();
    }));
  };
  draw();
}

/** Receipts of a saved entry: small previews that open the full picture, with an optional Remove. */
export function renderReceipts(attachments, { removable = false } = {}) {
  if (attachments.length === 0) return '';
  return `<div class="attachments">${attachments.map((a) => `
    <figure>
      <a href="${FINANCES}/attachments/${a.id}" target="_blank" rel="noopener"><img src="${FINANCES}/attachments/${a.id}" alt="Receipt ${esc(a.original_name)}" loading="lazy" /></a>
      <figcaption>${esc(a.original_name)} <a href="${FINANCES}/attachments/${a.id}?original=1" target="_blank" rel="noopener">Original</a></figcaption>
      ${removable ? `<button type="button" class="text-link" data-remove-receipt="${a.id}" aria-label="Remove ${esc(a.original_name)}">Remove</button>` : ''}
    </figure>`).join('')}</div>`;
}

export function bindReceipts(root, attachments, onChanged) {
  root.querySelectorAll('[data-remove-receipt]').forEach((btn) => btn.addEventListener('click', () => {
    const receipt = attachments.find((a) => a.id === Number(btn.dataset.removeReceipt));
    act({
      url: `${FINANCES}/attachments/${receipt.id}`, method: 'DELETE', message: 'Image removed.', done: onChanged,
      confirm: { title: 'Remove this image?', message: `${receipt.original_name} is deleted for good. The entry stays.`, confirmLabel: 'Remove Image', danger: true }
    });
  }));
}

export const attachButton = (label = 'Attach Images') => `
  <label class="btn btn-outline btn-sm file-button">${icon('clip')} ${label}
    <input type="file" class="visually-hidden" data-files accept="image/jpeg,image/png,image/webp" multiple />
  </label>`;
