import { MONEY_INPUT, apiFetch, esc, parseMoney, plural, renderPhotoBox, todayLocal } from './api.js';
import { act, field, openForm, selectField, textField } from './forms.js';
import { askConfirm, showProblem, toast } from './layers.js';
import { openPhotoEditor } from './views/photoEditor.js';
import { openShareCard } from './views/shareModal.js';

// Fields that can be ticked as Unknown: [key, cat column, label, input attributes]
const UNKNOWN_FIELDS = {
  breed: ['breed_name', 'Breed', 'list="breed-options" maxlength="64" required'],
  price: ['price_php', 'Price (PHP)', MONEY_INPUT],
  color: ['color', 'Color', 'maxlength="80"'],
  mother: ['mother_label', 'Mother', 'list="cat-options" maxlength="80"'],
  father: ['father_label', 'Father', 'list="cat-options" maxlength="80"'],
  vaccination: ['vaccination_summary', 'Vaccination Status Summary', 'maxlength="240" required'],
  deworming: ['deworming_summary', 'Deworming Summary', 'maxlength="240"'],
  diet: ['diet', 'Current Diet', 'maxlength="240"'],
  pedigree: ['pedigree_info', 'Pedigree Info', 'maxlength="240"'],
  papers: ['registration_papers', 'Registration Papers', 'maxlength="160"']
};
export const LOG_TYPES = ['Vaccination', 'Deworming', 'Vet Checkup'];

/** Sends a changed photo. The profile itself is already saved by then, and stays saved if this fails. */
async function savePhoto(catId, photo) {
  for (;;) {
    try {
      await apiFetch(`/api/owner/cats/${catId}/photo`, photo === 'remove' ? { method: 'DELETE' } : { method: 'POST', body: photo });
      return;
    } catch (err) {
      const again = await showProblem({ title: 'Photo Not Saved', message: `The profile is saved, but its photo is not: ${err.message}`, retryLabel: 'Try Again' });
      if (!again) return;
    }
  }
}

/** Edit Profile, or a new profile when `cat` is null. `groupIds` preselects groups for a new cat. */
export function openCatProfile({ cat = null, cats, groups, groupIds = [], onSaved }) {
  const isReserved = cat?.status === 'Reserved';
  const inGroups = new Set(cat ? cat.group_ids : groupIds);
  const breeds = [...new Set(cats.map((c) => c.breed_name).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const others = cats.filter((c) => c.id !== cat?.id);
  let photo = null; // null keeps the current one, 'remove', or { filename, data_base64 }

  const unknownField = (key) => {
    const [column, label, attrs] = UNKNOWN_FIELDS[key];
    const raw = cat?.[column] ?? '';
    const unknown = Boolean(cat) && (cat.unknown_fields.includes(key) || raw === 'Unknown');
    const locked = key === 'price' && isReserved;
    const typed = attrs.includes('type=') ? attrs : `type="text" ${attrs}`;
    return `
      <div class="field">
        <div class="label-row">
          <label for="cat-${key}">${label}${locked ? ' (locked while reserved)' : ''}</label>
          <label class="check-label"><input type="checkbox" name="unknown" value="${key}" aria-label="${label} is unknown" ${unknown ? 'checked' : ''} ${locked ? 'disabled' : ''} /> Unknown</label>
        </div>
        <input id="cat-${key}" name="${column}" ${typed} value="${unknown ? '' : esc(raw)}" ${unknown || locked ? 'disabled' : ''} />
      </div>`;
  };

  openForm({
    title: cat ? 'Edit Profile' : 'New Cat / Kitten',
    submitLabel: cat ? 'Save Profile' : 'Create Profile',
    className: 'layer-wide',
    record: cat,
    reload: onSaved,
    fields: `
      <div class="profile-photo">
        <div data-photo></div>
        <div class="profile-photo-actions">
          <label class="btn btn-outline btn-sm file-button">
            <span data-photo-label></span>
            <input type="file" accept="image/jpeg,image/png,image/webp" class="visually-hidden" data-photo-input />
          </label>
          <button type="button" class="btn btn-quiet btn-sm" data-photo-crop>Crop or Rotate</button>
          <button type="button" class="btn btn-quiet btn-sm" data-photo-remove>Remove Photo</button>
          <span class="muted small" data-photo-note role="status"></span>
          <input type="hidden" name="photo_changed" />
        </div>
      </div>
      <div class="form-grid">
        ${field('name', 'Name', 'type="text" required maxlength="80"', cat?.name)}
        ${unknownField('breed')}
        ${field('birth_date', 'Birth Date', `type="date" required max="${todayLocal()}"`, cat?.birth_date || todayLocal())}
        ${selectField('status', 'Status', (isReserved ? ['Reserved'] : ['Available', 'Adult', 'Rehomed']).map((s) => [s, s]), cat?.status || 'Available',
          { attrs: isReserved ? 'disabled' : '', hint: isReserved ? 'Follows the reservation.' : '' })}
        ${selectField('sex', 'Sex', [['', 'Not set'], ['Male', 'Male'], ['Female', 'Female']], cat?.sex)}
        ${['color', 'mother', 'father', 'vaccination', 'deworming', 'diet', 'pedigree', 'papers', 'price'].map(unknownField).join('')}
        <fieldset class="field full"><legend>Groups</legend>
          ${groups.length === 0 ? '<span class="muted">No groups yet.</span>' : `
            <div class="check-row">${groups.map((g) => `<label class="check-label"><input type="checkbox" name="group_ids" value="${g.id}" ${inGroups.has(g.id) ? 'checked' : ''} /> ${esc(g.group_name)}</label>`).join('')}</div>`}
        </fieldset>
        ${textField('personality', 'Description', cat?.personality, { max: 300 })}
        ${textField('medical_notes', 'Private Medical Notes', cat?.medical_notes, { max: 600, hint: 'Only you can see these.' })}
      </div>
      <datalist id="breed-options">${breeds.map((b) => `<option value="${esc(b)}"></option>`).join('')}</datalist>
      <datalist id="cat-options">${others.map((c) => `<option value="${esc(c.name)}"></option>`).join('')}</datalist>`,

    onReady: (form) => {
      const $ = (selector) => form.querySelector(selector);
      const renderPhoto = () => {
        const src = photo === 'remove' ? null : photo?.data_base64 || cat?.photo_path || null;
        $('[data-photo]').innerHTML = renderPhotoBox({ name: cat?.name || 'New cat', photo_path: src, placeholder_label: 'No photo yet' });
        $('[data-photo-label]').textContent = src ? 'Change Photo' : 'Upload Photo';
        $('[data-photo-crop]').hidden = !src;
        $('[data-photo-remove]').hidden = !src;
        // Counts as a change, so closing the form asks first
        form.elements.photo_changed.value = photo ? '1' : '';
        $('[data-photo-note]').textContent = photo ? 'Kept when you save the profile.' : '';
        return src;
      };
      const editPhoto = (source, filename) => openPhotoEditor({
        source, filename, catName: form.elements.name.value || 'cat',
        onConfirm: (result) => {
          photo = result;
          renderPhoto();
        }
      });
      renderPhoto();
      $('[data-photo-input]').addEventListener('change', (e) => {
        const [file] = e.target.files;
        e.target.value = '';
        if (file) editPhoto(file, file.name);
      });
      $('[data-photo-crop]').addEventListener('click', () => editPhoto(renderPhoto(), `${form.elements.name.value || 'cat'}.jpg`));
      $('[data-photo-remove]').addEventListener('click', () => {
        photo = cat?.photo_path ? 'remove' : null;
        renderPhoto();
      });
      form.querySelectorAll('[name="unknown"]').forEach((box) => box.addEventListener('change', () => {
        const input = $(`#cat-${box.value}`);
        input.disabled = box.checked;
        if (box.checked) {
          input.dataset.previous = input.value;
          input.value = '';
        } else {
          input.value = input.dataset.previous || '';
          input.focus();
        }
      }));
    },

    onSubmit: async (data, { save }) => {
      const body = { group_ids: data.getAll('group_ids').map(Number), unknown_fields: data.getAll('unknown') };
      for (const [key, value] of data) if (!['group_ids', 'unknown', 'photo_changed'].includes(key) && typeof value === 'string') body[key] = value.trim();
      if (body.price_php !== undefined) body.price_php = parseMoney(body.price_php);
      // A price that is locked by a reservation keeps the mark it has
      if (isReserved && cat.unknown_fields.includes('price')) body.unknown_fields.push('price');
      for (const role of ['mother', 'father']) {
        const label = body[`${role}_label`];
        if (label === undefined || label === cat?.[`${role}_label`]) continue;
        // Link the parent's own profile when the name matches exactly one cat
        const matches = others.filter((c) => c.name.toLowerCase() === label.toLowerCase());
        body[`${role}_id`] = matches.length === 1 ? matches[0].id : null;
      }
      const res = await save(`/api/owner/cats${cat ? `/${cat.id}` : ''}`, { method: cat ? 'PATCH' : 'POST', body });
      if (photo) await savePhoto(res.cat.id, photo);
      return cat ? `${body.name} updated.` : `${body.name} added.`;
    }
  });
}

/** Records care that was given, or corrects a record. `preset` fills in what a reminder was about. */
export const openHealthForm = ({ cat, log = null, preset = {}, reload }) => openForm({
  title: log ? 'Edit Health Log' : `Add Health Log, ${cat.name}`,
  submitLabel: log ? 'Save Log' : 'Add Log',
  record: log,
  reload,
  fields: `
    ${preset.title ? '<p class="muted">Enter what was really given, and when. The reminder goes away once a newer record is saved.</p>' : ''}
    <div class="form-grid">
      ${selectField('log_type', 'Type', LOG_TYPES.map((t) => [t, t]), log?.log_type || preset.log_type)}
      ${field('title', 'What Was Done', 'type="text" required maxlength="120"', log?.title || preset.title)}
      ${field('administered_date', 'Date Given', `type="date" required min="${esc(cat.birth_date)}" max="${todayLocal()}"`, log?.administered_date || todayLocal())}
      ${field('next_due_date', 'Next Due Date (optional)', 'type="date"', log?.next_due_date, 'As your vet told you. Furvice does not work it out.')}
      ${textField('notes', 'Notes (optional)', log?.notes, { max: 400 })}
    </div>`,
  onSubmit: async (data, { save }) => {
    await save(`/api/owner/cats/${cat.id}/health${log ? `/${log.id}` : ''}`, {
      method: log ? 'PATCH' : 'POST',
      body: { log_type: data.get('log_type'), title: data.get('title').trim(), administered_date: data.get('administered_date'), next_due_date: data.get('next_due_date') || null, notes: data.get('notes').trim() }
    });
    return log ? 'Health log saved.' : 'Health log added.';
  }
});

const ARCHIVE_TEXT = 'It leaves your lists and its shared link stops working. Its costs, reservations, care history and kittens stay as they are.';

export const archiveCat = (cat, done) => act({
  url: `/api/owner/cats/${cat.id}/archive`, record: cat, message: `${cat.name} archived.`, done,
  confirm: { title: `Archive ${cat.name}?`, message: ARCHIVE_TEXT, confirmLabel: 'Archive Cat' }
});
export const bringBackCat = (cat, done) => act({ url: `/api/owner/cats/${cat.id}/unarchive`, record: cat, message: `${cat.name} is back in your lists.`, done });
export const deleteCat = (cat, done) => act({
  url: `/api/owner/cats/${cat.id}`, method: 'DELETE', record: cat, message: `${cat.name} deleted.`, done,
  confirm: { title: `Delete ${cat.name}?`, message: 'The profile and its photo are removed for good. This is only possible because nothing else is recorded for this cat.', confirmLabel: 'Delete Cat', danger: true }
});

/** Archives several cats after one question, and says which ones could not be. */
export async function archiveCats(list, done) {
  const ok = await askConfirm({ title: `Archive ${plural(list.length, 'cat')}?`, message: `${list.map((c) => c.name).join(', ')}. ${ARCHIVE_TEXT}`, confirmLabel: 'Archive' });
  if (!ok) return;
  const failed = [];
  for (const cat of list) {
    try {
      await apiFetch(`/api/owner/cats/${cat.id}/archive`, { method: 'POST', body: { expected_version: cat.row_version } });
    } catch (err) {
      failed.push(`${cat.name}: ${err.message}`);
    }
  }
  const count = list.length - failed.length;
  if (count > 0) toast(`${plural(count, 'cat')} archived.`);
  if (failed.length > 0) await showProblem({ title: `${plural(failed.length, 'Cat')} Not Archived`, message: failed.join(' ') });
  done();
}

/** Wires every [data-act] button inside `container`. The button carries the cat's id in data-id. */
export function bindCatActions(container, { cats, groups, reload }) {
  container.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', () => {
    const cat = cats.find((c) => c.id === Number(btn.dataset.id));
    const { act: action } = btn.dataset;
    if (action === 'share') openShareCard({ cat, onUpdated: (patch) => Object.assign(cat, patch) });
    if (action === 'edit') openCatProfile({ cat, cats, groups, onSaved: reload });
    if (action === 'archive') archiveCat(cat, reload);
    if (action === 'unarchive') bringBackCat(cat, reload);
  }));
}

/** Health logs, the export sheet and archiving, shared by the catalog and the cats page. */
export const renderRecordButtons = (cat) => `
  <a class="btn btn-quiet btn-sm" href="/owner/cats/${cat.id}?section=care" data-link="/owner/cats/${cat.id}?section=care">Health Logs</a>
  <a class="btn btn-quiet btn-sm" href="/api/owner/cats/${cat.id}/export?format=html" target="_blank" rel="noopener">Export Sheet</a>
  ${cat.is_archived ? `<button type="button" class="btn btn-quiet btn-sm" data-act="unarchive" data-id="${cat.id}">Bring Back</button>`
    : cat.status === 'Reserved' ? '' : `<button type="button" class="btn btn-quiet btn-sm" data-act="archive" data-id="${cat.id}">Archive</button>`}`;
