import { esc, renderThumb } from './api.js';
import { act, field, openForm, textField } from './forms.js';
import { openLayer } from './layers.js';

const catNote = (c) => [c.breed_name, c.status, c.is_archived ? 'Archived' : ''].filter(Boolean).join(', ');

/** Creates a group of cats, or edits `group`. Its cats are always listed, also those rehomed or archived. */
export function openGroupEditor({ group = null, cats, onSaved, onDeleted = null, reload = null }) {
  const chosen = new Set(group ? group.cats.map((c) => c.id) : []);
  const offered = [...cats, ...(group?.cats || []).filter((c) => !cats.some((other) => other.id === c.id))];
  openForm({
    title: group ? 'Edit Group' : 'New Group of Cats',
    submitLabel: group ? 'Save Group' : 'Create Group',
    record: group,
    reload,
    fields: `
      ${field('group_name', 'Group Name', 'type="text" required maxlength="100"', group?.group_name)}
      ${textField('notes', 'Notes (optional)', group?.notes, { max: 500 })}
      <fieldset class="field"><legend>Members</legend>
        ${group ? '<span class="field-hint">Changes count for new expenses. Expenses already recorded keep the cats they were shared with.</span>' : ''}
        ${offered.length === 0 ? '<p class="muted">You have no cats yet. You can add them to this group later.</p>' : `
          <div class="pick-list">${offered.map((c) => `
            <label class="pick-row"><input type="checkbox" name="cat_ids" value="${c.id}" ${chosen.has(c.id) ? 'checked' : ''} />
              ${renderThumb(c)}<span class="pick-name">${esc(c.name)}<small>${esc(catNote(c))}</small></span></label>`).join('')}</div>`}
      </fieldset>
      ${group && onDeleted ? '<button type="button" class="btn btn-danger btn-sm" data-delete>Delete Group</button>' : ''}`,
    onReady: (form, layer) => {
      form.querySelector('[data-delete]')?.addEventListener('click', () => act({
        url: `/api/owner/groups/${group.id}`, method: 'DELETE', record: group, message: 'Group deleted.',
        confirm: { title: `Delete ${group.group_name}?`, message: 'Only the group is deleted. Its cats stay, and past expenses keep the way they were split.', confirmLabel: 'Delete Group', danger: true },
        done: (result) => {
          if (result) layer.close();
          return onDeleted();
        }
      }));
    },
    onSubmit: async (data, { save }) => {
      const res = await save(`/api/owner/groups${group ? `/${group.id}` : ''}`, {
        method: group ? 'PATCH' : 'POST', body: { group_name: data.get('group_name').trim(), notes: data.get('notes').trim(), cat_ids: data.getAll('cat_ids').map(Number) }
      });
      onSaved(res.group);
      return group ? 'Group saved.' : 'Group created.';
    }
  });
}

/** One tap picks a cat. */
export function openCatPicker({ title, cats, emptyText = 'You have no cats yet.', onPick, extra = '' }) {
  const layer = openLayer({
    title,
    body: `
      ${extra}
      ${cats.length === 0 ? `<p class="muted">${esc(emptyText)}</p>` : `
        <ul class="pick-list">
          ${cats.map((c) => `
            <li><button type="button" class="pick-row" data-cat="${c.id}">
              ${renderThumb(c)}
              <span class="pick-name">${esc(c.name)}<small>${esc(catNote(c))}</small></span>
            </button></li>
          `).join('')}
        </ul>`}
    `
  });
  layer.body.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      layer.close();
      onPick(cats.find((c) => c.id === Number(btn.dataset.cat)));
    });
  });
  return layer;
}
