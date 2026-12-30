import { apiFetch, esc, formatPhp, todayLocal } from '../api.js';
import { formatEditorialDate, mountEditorialCalendar, renderEditorialDateField } from '../calendarPicker.js';
import { bindNotice, renderNotice } from '../notice.js';
import { openPopup, savePopup } from '../popup.js';

const REMINDER_TYPES = [
  {
    key: 'deworming',
    label: 'Deworming',
    color: '#244637',
    bg: '#E8F0EC',
    icon: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/></svg>`
  },
  {
    key: 'vaccine',
    label: 'Vaccine',
    color: '#AE5932',
    bg: '#F8EAE3',
    icon: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 2 4 4"/><path d="m17 7 3-3"/><path d="M19 9 8.7 19.3c-1 1-2.5 1-3.4 0l-.6-.6c-1-1-1-2.5 0-3.4L15 5"/><path d="m9 11 4 4"/><path d="m5 19-3 3"/><path d="m14 4 6 6"/></svg>`
  },
  {
    key: 'meetup',
    label: 'Meet-up',
    color: '#3B6E57',
    bg: '#E6F2EC',
    icon: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`
  },
  {
    key: 'vet',
    label: 'Vet Visit',
    color: '#9F3A3A',
    bg: '#FBEAEA',
    icon: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 2a2 2 0 0 0-2 2v5H4a2 2 0 0 0-2 2v2c0 1.1.9 2 2 2h5v5c0 1.1.9 2 2 2h2a2 2 0 0 0 2-2v-5h5a2 2 0 0 0 2-2v-2a2 2 0 0 0-2-2h-5V4a2 2 0 0 0-2-2h-2z"/></svg>`
  },
  {
    key: 'payment',
    label: 'Payment',
    color: '#B68328',
    bg: '#FBF3E2',
    icon: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/></svg>`
  },
  {
    key: 'others',
    label: 'Others',
    color: '#5A554E',
    bg: '#F0ECE4',
    icon: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`
  }
];

function getTypeMeta(key) {
  return REMINDER_TYPES.find((t) => t.key === key) || REMINDER_TYPES[REMINDER_TYPES.length - 1];
}

function isoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// "14:30" -> "2:30 PM"
function clockTime(hhmm) {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':');
  return `${Number(h) % 12 || 12}:${m} ${Number(h) < 12 ? 'AM' : 'PM'}`;
}

export async function renderOwnerReminders({ root, refreshAuth }) {
  let feedback = null;
  let activeSubtab = 'calendar'; // 'calendar' | 'alerts' | 'settings'
  const today = new Date();
  let viewYear = today.getFullYear();
  let viewMonth = today.getMonth();
  let selectedDate = isoDate(today);

  async function loadAndRender() {
    const [rem, customRes, settingsRes, termsRes] = await Promise.all([
      apiFetch('/api/owner/reminders'),
      apiFetch('/api/owner/custom-reminders').catch(() => ({ reminders: [] })),
      apiFetch('/api/owner/settings'),
      apiFetch('/api/public/terms')
    ]);

    const s = settingsRes.settings;
    const t = termsRes.terms;
    const customReminders = customRes.reminders || [];

    // Combine automated & custom reminders indexed by YYYY-MM-DD
    const eventsByDate = {};
    function pushEvent(dateStr, ev) {
      if (!dateStr || dateStr.length < 10) return;
      const key = dateStr.slice(0, 10);
      if (!eventsByDate[key]) eventsByDate[key] = [];
      eventsByDate[key].push(ev);
    }

    (rem.health || []).forEach((h) => {
      const isDeworm = String(h.log_type || '').toLowerCase().includes('deworm');
      pushEvent(h.next_due_date, {
        source: 'auto',
        type: isDeworm ? 'deworming' : 'vaccine',
        title: `${h.cat_name} — ${h.title}`,
        time: '',
        note: `${h.log_type} (${h.urgency})`,
        healthId: h.id,
        urgency: h.urgency
      });
    });

    (rem.upcoming_releases || []).forEach((rel) => {
      pushEvent(rel.release_date, {
        source: 'auto',
        type: 'meetup',
        title: `Handover: ${rel.cat_name} → ${rel.buyer_name}`,
        time: rel.release_time || '',
        note: rel.meetup_location || 'Scheduled release',
        urgency: rel.urgency
      });
    });

    (rem.unpaid_reservations || []).forEach((u) => {
      pushEvent(u.reserved_at, {
        source: 'auto',
        type: 'payment',
        title: `Unpaid: ${u.cat_name} (${formatPhp(u.remaining_balance_php)})`,
        time: '',
        note: `Buyer: ${u.buyer_name} · Week ${u.week_number}`,
        urgency: 'Overdue'
      });
    });

    customReminders.forEach((cr) => {
      pushEvent(cr.reminder_date, {
        source: 'custom',
        id: cr.id,
        type: cr.icon_type || 'others',
        title: cr.title,
        time: clockTime(cr.reminder_time),
        note: cr.notes || ''
      });
    });

    const totalAutoAlerts =
      (rem.health || []).length +
      (rem.unpaid_reservations || []).length +
      (rem.supply_refills || []).length +
      (rem.upcoming_releases || []).length;

    root.innerHTML = `
      <div class="container section-compact">
        ${renderNotice(feedback)}

        <div class="rem-page-head">
          <div>
            <h1 style="font-size:32px; margin:0 0 4px 0;">Reminders &amp; Cattery Settings</h1>
            <p class="muted" style="margin:0;">
              Drag-and-drop scheduling calendar paired with live health, refill, and reservation alerts.
            </p>
          </div>
          <div class="fin-subtabs" role="tablist">
            <button type="button" class="fin-subtab ${activeSubtab === 'calendar' ? 'active' : ''}" data-rem-tab="calendar">Calendar &amp; Planner</button>
            <button type="button" class="fin-subtab ${activeSubtab === 'alerts' ? 'active' : ''}" data-rem-tab="alerts">Automated Alerts (${totalAutoAlerts})</button>
            <button type="button" class="fin-subtab ${activeSubtab === 'settings' ? 'active' : ''}" data-rem-tab="settings">Cattery Settings</button>
          </div>
        </div>

        ${activeSubtab === 'calendar' ? renderCalendarView(eventsByDate, rem, customReminders) : ''}
        ${activeSubtab === 'alerts' ? renderAlertsView(rem) : ''}
        ${activeSubtab === 'settings' ? renderSettingsView(s, t) : ''}
        <div id="rem-popup-slot"></div>
      </div>
    `;
    bindNotice(root, () => { feedback = null; });

    // Bind subtabs
    root.querySelectorAll('[data-rem-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeSubtab = btn.dataset.remTab;
        loadAndRender();
      });
    });

    root.querySelectorAll('[data-health-done]').forEach((btn) => {
      btn.addEventListener('click', () => openDoneForm(rem.health.find((h) => h.id === Number(btn.dataset.healthDone))));
    });

    if (activeSubtab === 'calendar') {
      bindCalendarEvents(customReminders);
      runRemindersAnimations();
    } else if (activeSubtab === 'settings') {
      bindSettingsEvents();
      runRemindersAnimations();
    } else {
      runRemindersAnimations();
    }
  }

  function runRemindersAnimations() {
    root.querySelectorAll('.rem-drag-chip').forEach((chip, idx) => {
      if (typeof chip.animate === 'function') {
        chip.animate(
          [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }],
          { duration: 240, delay: idx * 35, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
        );
      }
    });

    const calCard = root.querySelector('.rem-cal-card');
    if (calCard && typeof calCard.animate === 'function') {
      calCard.animate(
        [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
      );
    }

    root.querySelectorAll('.rem-day-item').forEach((item, idx) => {
      if (typeof item.animate === 'function') {
        item.animate(
          [{ opacity: 0, transform: 'translateX(8px)' }, { opacity: 1, transform: 'translateX(0)' }],
          { duration: 240, delay: idx * 45, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
        );
      }
    });
  }

  function renderCalendarView(eventsByDate, rem, customReminders) {
    const monthStart = new Date(viewYear, viewMonth, 1);
    const monthName = monthStart.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const startWeekday = monthStart.getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const todayIso = isoDate(today);

    const cells = [];
    for (let i = 0; i < startWeekday; i++) {
      cells.push('<div class="rem-cal-cell is-pad"></div>');
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const dateKey = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const dayEvents = eventsByDate[dateKey] || [];
      const isToday = dateKey === todayIso;
      const isSelected = dateKey === selectedDate;

      cells.push(`
        <div
          class="rem-cal-cell ${isToday ? 'is-today' : ''} ${isSelected ? 'is-selected' : ''}"
          data-cal-date="${dateKey}"
        >
          <div class="rem-cal-cell-head">
            <span class="rem-cal-day-num">${d}</span>
            ${dayEvents.length ? `<span class="rem-cal-count">${dayEvents.length}</span>` : ''}
          </div>
          <div class="rem-cal-events">
            ${dayEvents.slice(0, 3).map((ev) => {
              const meta = getTypeMeta(ev.type);
              return `
                <div class="rem-cal-chip" style="background:${meta.bg}; color:${meta.color}; border-left:2.5px solid ${meta.color};" title="${esc(ev.title)}">
                  <span class="rem-cal-chip-ico">${meta.icon}</span>
                  <span class="rem-cal-chip-txt">${esc(ev.title)}</span>
                </div>
              `;
            }).join('')}
            ${dayEvents.length > 3 ? `<div class="rem-cal-more">+${dayEvents.length - 3} more</div>` : ''}
          </div>
        </div>
      `);
    }

    const selectedEvents = eventsByDate[selectedDate] || [];
    const selectedLabel = new Date(`${selectedDate}T00:00:00`).toLocaleDateString('en-US', {
      weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
    });

    return `
      <div class="rem-palette-bar">
        <div class="rem-palette-label">
          <strong>Drag onto Calendar</strong>
          <span class="muted">Hold-click &amp; drop an icon on any date, or click to add</span>
        </div>
        <div class="rem-palette-chips">
          ${REMINDER_TYPES.map((rt) => `
            <button
              type="button"
              class="rem-drag-chip"
              draggable="true"
              data-drag-type="${rt.key}"
              style="--chip-color:${rt.color}; --chip-bg:${rt.bg};"
              title="Drag ${rt.label} onto a date or click to schedule"
            >
              <span class="rem-drag-chip-icon">${rt.icon}</span>
              <span>${esc(rt.label)}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <div class="rem-workbench">
        <div class="rem-cal-card">
          <div class="rem-cal-toolbar">
            <h2 class="rem-cal-month">${esc(monthName)}</h2>
            <div class="rem-cal-nav">
              <button type="button" class="btn btn-outline btn-sm" id="rem-prev-month">&lsaquo; Prev</button>
              <button type="button" class="btn btn-outline btn-sm" id="rem-today-btn">Today</button>
              <button type="button" class="btn btn-outline btn-sm" id="rem-next-month">Next &rsaquo;</button>
            </div>
          </div>

          <div class="rem-cal-weekdays">
            <span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span>
          </div>
          <div class="rem-cal-grid">
            ${cells.join('')}
          </div>
        </div>

        <aside class="rem-day-panel">
          <div class="rem-day-head">
            <div>
              <div class="rem-day-kicker">SELECTED DAY</div>
              <h3 class="rem-day-title">${esc(selectedLabel)}</h3>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="rem-quick-add-btn">+ Add</button>
          </div>

          <div class="rem-day-list">
            ${selectedEvents.length ? selectedEvents.map((ev) => {
              const meta = getTypeMeta(ev.type);
              return `
                <div class="rem-day-item">
                  <span class="rem-day-item-ico" style="background:${meta.bg}; color:${meta.color};">${meta.icon}</span>
                  <div class="rem-day-item-body">
                    <div class="rem-day-item-title">${esc(ev.title)}</div>
                    <div class="rem-day-item-meta">
                      <span>${esc(meta.label)}</span>
                      ${ev.time ? `<span>&middot; ${esc(ev.time)}</span>` : ''}
                      ${ev.source === 'auto' ? `<span class="rem-auto-tag">Auto</span>` : ''}
                    </div>
                    ${ev.note ? `<div class="rem-day-item-note">${esc(ev.note)}</div>` : ''}
                  </div>
                  ${ev.healthId ? `<button type="button" class="btn btn-outline btn-sm rem-done-btn" data-health-done="${ev.healthId}">Done</button>` : ''}
                  ${ev.source === 'custom' ? `
                    <button type="button" class="rem-edit-btn" data-edit-rem="${ev.id}" title="Edit reminder" aria-label="Edit reminder">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16Z"/></svg>
                    </button>
                    <button type="button" class="rem-del-btn" data-del-rem="${ev.id}" title="Remove reminder">&times;</button>
                  ` : ''}
                </div>
              `;
            }).join('') : `
              <div class="rem-day-empty">
                <p>No reminders scheduled for this day.</p>
                <p class="muted" style="font-size:12.5px;">Drag any icon from the top bar onto this date to schedule one.</p>
              </div>
            `}
          </div>

          ${(rem.supply_refills || []).length ? `
            <div class="rem-supply-box">
              <div class="rem-day-kicker">SUPPLY REFILL WATCH</div>
              ${(rem.supply_refills || []).map((sr) => `
                <div class="rem-supply-row">
                  <strong>${esc(sr.supply)}</strong>
                  <span class="${sr.urgency === 'Overdue' ? 'negative' : 'muted'}">${esc(sr.message)}</span>
                </div>
              `).join('')}
            </div>
          ` : ''}

          <div class="rem-day-foot muted">
            ${customReminders.length} custom reminder${customReminders.length === 1 ? '' : 's'} saved across calendar
          </div>
        </aside>
      </div>
    `;
  }

  function bindCalendarEvents(customReminders) {
    document.getElementById('rem-prev-month')?.addEventListener('click', () => {
      viewMonth -= 1;
      if (viewMonth < 0) { viewMonth = 11; viewYear -= 1; }
      loadAndRender();
    });
    document.getElementById('rem-next-month')?.addEventListener('click', () => {
      viewMonth += 1;
      if (viewMonth > 11) { viewMonth = 0; viewYear += 1; }
      loadAndRender();
    });
    document.getElementById('rem-today-btn')?.addEventListener('click', () => {
      viewYear = today.getFullYear();
      viewMonth = today.getMonth();
      selectedDate = isoDate(today);
      loadAndRender();
    });

    document.getElementById('rem-quick-add-btn')?.addEventListener('click', () => {
      openReminderModal('others', selectedDate);
    });

    // Click date cell to select
    root.querySelectorAll('.rem-cal-cell[data-cal-date]').forEach((cell) => {
      cell.addEventListener('click', () => {
        selectedDate = cell.dataset.calDate;
        loadAndRender();
      });

      // Drag-and-drop targets
      cell.addEventListener('dragover', (e) => {
        e.preventDefault();
        cell.classList.add('is-drop-hover');
      });
      cell.addEventListener('dragleave', () => {
        cell.classList.remove('is-drop-hover');
      });
      cell.addEventListener('drop', (e) => {
        e.preventDefault();
        cell.classList.remove('is-drop-hover');
        const iconType = e.dataTransfer.getData('text/plain') || 'others';
        selectedDate = cell.dataset.calDate;
        openReminderModal(iconType, selectedDate);
      });
    });

    // Draggable palette chips
    root.querySelectorAll('.rem-drag-chip[data-drag-type]').forEach((chip) => {
      chip.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', chip.dataset.dragType);
        e.dataTransfer.effectAllowed = 'copy';
        chip.classList.add('is-dragging');
      });
      chip.addEventListener('dragend', () => {
        chip.classList.remove('is-dragging');
        root.querySelectorAll('.rem-cal-cell.is-drop-hover').forEach((c) => c.classList.remove('is-drop-hover'));
      });
      chip.addEventListener('click', () => {
        openReminderModal(chip.dataset.dragType, selectedDate);
      });
    });

    root.querySelectorAll('[data-edit-rem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const reminder = customReminders.find((r) => r.id === Number(btn.dataset.editRem));
        openReminderModal(reminder.icon_type, reminder.reminder_date, reminder);
      });
    });

    // Delete custom reminder
    root.querySelectorAll('[data-del-rem]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiFetch(`/api/owner/custom-reminders/${btn.dataset.delRem}`, { method: 'DELETE' });
          feedback = { ok: true, msg: 'Reminder removed.' };
        } catch (err) {
          feedback = { ok: false, msg: err.message };
        }
        await loadAndRender();
      });
    });
  }

  // The vaccine or deworming was given
  function openDoneForm(h) {
    const slotEl = document.getElementById('rem-popup-slot');
    const $ = openPopup(slotEl, `${h.log_type} Done`, `
      <form id="health-done-form">
        <p class="bal-hint"><strong>${esc(h.cat_name)}</strong> &middot; ${esc(h.title)}, due ${esc(formatEditorialDate(h.next_due_date))}. This is added to the cat's health records and the alert goes away.</p>
        <div class="form-grid" style="margin-top:16px;">
          <div class="field"><label>Date Given</label>${renderEditorialDateField({ id: 'hd-given', value: todayLocal() })}</div>
          <div class="field"><label>Next Due Date <span class="muted" style="font-weight:400;">(Optional)</span></label>${renderEditorialDateField({ id: 'hd-next', placeholder: 'No next date' })}</div>
        </div>
        <div class="bal-error"></div>
        <div class="bud-form-foot"><button type="submit" class="btn btn-primary">Save</button></div>
      </form>
    `);
    mountEditorialCalendar({ id: 'hd-given', maxIso: todayLocal() });
    mountEditorialCalendar({ id: 'hd-next', minIso: todayLocal(), allowClear: true, placeholder: 'No next date' });
    $('#health-done-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const body = { administered_date: $('#hd-given').value, next_due_date: $('#hd-next').value };
      savePopup({
        slotEl,
        button: $('[type="submit"]'),
        request: () => apiFetch(`/api/owner/cats/${h.cat_id}/health/${h.id}/done`, { method: 'POST', body }),
        msg: `${h.title} for ${h.cat_name} is saved in the health records.`,
        onChanged: async (result) => {
          feedback = result;
          await refreshAuth();
          await loadAndRender();
        }
      });
    });
  }

  // Adds a reminder, or edits the one given
  function openReminderModal(defaultType, dateStr, reminder = null) {
    const existing = document.getElementById('rem-add-modal');
    if (existing) existing.remove();

    const meta = getTypeMeta(defaultType);
    const modal = document.createElement('div');
    modal.id = 'rem-add-modal';
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal-card" style="max-width:460px;">
        <div class="modal-head">
          <div style="display:flex; align-items:center; gap:10px;">
            <span class="rem-day-item-ico" style="background:${meta.bg}; color:${meta.color};">${meta.icon}</span>
            <h2 style="margin:0; font-size:21px;">${reminder ? 'Edit Reminder' : `Schedule ${esc(meta.label)}`}</h2>
          </div>
          <button type="button" class="modal-close" id="rem-modal-close">&times;</button>
        </div>
        <form id="rem-add-form" class="form-grid" style="margin-top:14px;">
          <div class="field full">
            <label>Category</label>
            <div class="rem-modal-type-row">
              ${REMINDER_TYPES.map((rt) => `
                <button type="button" class="rem-modal-type-pill ${rt.key === defaultType ? 'active' : ''}" data-pick-type="${rt.key}">
                  ${rt.icon} <span>${esc(rt.label)}</span>
                </button>
              `).join('')}
            </div>
            <input type="hidden" id="rem-m-type" value="${esc(defaultType)}" />
          </div>
          <div class="field full">
            <label>Reminder Title</label>
            <input type="text" id="rem-m-title" required placeholder="e.g., Deworming dose for Mochi & Matcha" value="${reminder ? esc(reminder.title) : `${esc(meta.label)} — `}" />
          </div>
          <div class="field">
            <label>Date</label>
            <input type="date" id="rem-m-date" required value="${esc(dateStr)}" />
          </div>
          <div class="field">
            <label>Time (optional)</label>
            <input type="time" id="rem-m-time" value="${esc(reminder?.reminder_time || '')}" />
          </div>
          <div class="field full">
            <label>Notes (optional)</label>
            <textarea id="rem-m-notes" rows="2" placeholder="Clinic name, kitten code, or buyer contact...">${esc(reminder?.notes || '')}</textarea>
          </div>
          <div class="field full" style="display:flex; justify-content:flex-end; gap:10px; margin-top:6px;">
            <button type="button" class="btn btn-outline btn-sm" id="rem-modal-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary btn-sm">${reminder ? 'Save Changes' : 'Save to Calendar'}</button>
          </div>
        </form>
      </div>
    `;
    document.body.appendChild(modal);

    const card = modal.querySelector('.modal-card');
    if (card && typeof card.animate === 'function') {
      card.animate(
        [{ opacity: 0, transform: 'translateY(10px) scale(0.96)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }],
        { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
      );
    }

    const titleInput = modal.querySelector('#rem-m-title');
    titleInput.focus();
    titleInput.setSelectionRange(titleInput.value.length, titleInput.value.length);

    modal.querySelectorAll('[data-pick-type]').forEach((b) => {
      b.addEventListener('click', () => {
        modal.querySelectorAll('[data-pick-type]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        modal.querySelector('#rem-m-type').value = b.dataset.pickType;
      });
    });

    const close = () => modal.remove();
    modal.querySelector('#rem-modal-close').addEventListener('click', close);
    modal.querySelector('#rem-modal-cancel').addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

    modal.querySelector('#rem-add-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const chosenDate = modal.querySelector('#rem-m-date').value;
        await apiFetch(`/api/owner/custom-reminders${reminder ? `/${reminder.id}` : ''}`, {
          method: reminder ? 'PATCH' : 'POST',
          body: {
            icon_type: modal.querySelector('#rem-m-type').value,
            title: modal.querySelector('#rem-m-title').value.trim(),
            reminder_date: chosenDate,
            reminder_time: modal.querySelector('#rem-m-time').value,
            notes: modal.querySelector('#rem-m-notes').value.trim()
          }
        });
        selectedDate = chosenDate;
        const parsed = new Date(`${chosenDate}T00:00:00`);
        if (!Number.isNaN(parsed.getTime())) {
          viewYear = parsed.getFullYear();
          viewMonth = parsed.getMonth();
        }
        feedback = { ok: true, msg: reminder ? 'Reminder updated.' : 'Reminder pinned to calendar.' };
        close();
        await loadAndRender();
      } catch (err) {
        feedback = { ok: false, msg: err.message };
        close();
        await loadAndRender();
      }
    });
  }

  function renderAlertsView(rem) {
    return `
      <section style="padding:24px 0;">
        <div class="split-50-50">
          <div>
            <h2 style="font-size:22px; margin-bottom:12px;">Health &amp; Vaccination Schedules</h2>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Cat</th><th>Treatment</th><th>Due Date</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  ${(rem.health || []).map((h) => `
                    <tr>
                      <td><strong>${esc(h.cat_name)}</strong> (${esc(h.cat_code)})</td>
                      <td>${esc(h.log_type)}: ${esc(h.title)}</td>
                      <td class="tabular">${esc(h.next_due_date)}</td>
                      <td class="${h.urgency === 'Overdue' ? 'negative' : ''}"><strong>${esc(h.urgency)}</strong></td>
                      <td><button type="button" class="btn btn-outline btn-sm rem-done-btn" data-health-done="${h.id}">Done</button></td>
                    </tr>
                  `).join('') || '<tr><td colspan="5" class="muted">No vaccinations or dewormings due within 7 days.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h2 style="font-size:22px; margin-bottom:12px;">Weekly Unpaid Reservations (Day 7+)</h2>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Kitten &amp; Buyer</th><th>Reserved</th><th>Age</th><th class="num-col">Unpaid Balance</th></tr></thead>
                <tbody>
                  ${(rem.unpaid_reservations || []).map((u) => `
                    <tr>
                      <td><strong>${esc(u.cat_name)}</strong> &rarr; ${esc(u.buyer_name)}</td>
                      <td class="tabular">${esc(u.reserved_at)}</td>
                      <td class="negative">Week ${u.week_number} (${u.days_elapsed}d)</td>
                      <td class="num-col negative"><strong>${esc(formatPhp(u.remaining_balance_php))}</strong></td>
                    </tr>
                  `).join('') || '<tr><td colspan="4" class="muted">No unpaid reservations aged 7+ days.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="split-50-50" style="margin-top:32px;">
          <div>
            <h2 style="font-size:22px; margin-bottom:12px;">Food &amp; Potty Litter Refill Alerts</h2>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Supply</th><th>Interval</th><th>Details</th></tr></thead>
                <tbody>
                  ${(rem.supply_refills || []).map((sr) => `
                    <tr>
                      <td><strong>${esc(sr.supply)}</strong></td>
                      <td class="tabular">${sr.interval_days}d</td>
                      <td class="${sr.urgency === 'Overdue' ? 'negative' : ''}">${esc(sr.message)}</td>
                    </tr>
                  `).join('') || '<tr><td colspan="3" class="muted">Food and potty litter refills are within schedule.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h2 style="font-size:22px; margin-bottom:12px;">Upcoming Meetup &amp; Release Dates</h2>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Kitten &amp; Buyer</th><th>Release Date</th><th>Location</th></tr></thead>
                <tbody>
                  ${(rem.upcoming_releases || []).map((rel) => `
                    <tr>
                      <td><strong>${esc(rel.cat_name)}</strong> &rarr; ${esc(rel.buyer_name)}</td>
                      <td class="tabular ${rel.urgency === 'Overdue' ? 'negative' : ''}">${esc(rel.release_date)} ${esc(rel.release_time)}</td>
                      <td>${esc(rel.meetup_location || '—')}</td>
                    </tr>
                  `).join('') || '<tr><td colspan="3" class="muted">No handovers scheduled within the next 7 days.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  function renderSettingsView(s, t) {
    return `
      <section style="padding:24px 0;">
        <div class="split-50-50">
          <form id="owner-settings-form" class="form-panel">
            <h2 style="font-size:22px; margin-bottom:14px;">Your Co-Owner Settings</h2>
            <div class="form-grid">
              <div class="field">
                <label>Display Name</label>
                <input type="text" id="set-display" required value="${esc(s.display_name)}" />
              </div>
              <div class="field">
                <label>Pickup Area Note</label>
                <input type="text" id="set-area" value="${esc(s.pickup_area_note)}" />
              </div>
              <div class="field">
                <label>Messenger Contact</label>
                <input type="text" id="set-msg" value="${esc(s.contact_messenger)}" />
              </div>
              <div class="field">
                <label>Phone Contact</label>
                <input type="text" id="set-phone" value="${esc(s.contact_phone)}" />
              </div>
              <div class="field">
                <label>Min Rehoming Age (Days)</label>
                <input type="number" min="30" max="365" id="set-rehome" value="${s.rehoming_min_days}" />
              </div>
              <div class="field">
                <label>Food / Litter Refill Alert (Days)</label>
                <div style="display:flex; gap:8px;">
                  <input type="number" min="1" max="180" id="set-food" value="${s.food_refill_days}" title="Food interval" />
                  <input type="number" min="1" max="180" id="set-litter" value="${s.litter_refill_days}" title="Potty litter interval" />
                </div>
              </div>
              <div class="field full">
                <label style="display:inline-flex; align-items:center; gap:8px; font-weight:500;">
                  <input type="checkbox" id="set-strict" style="width:auto;" ${s.strict_rehoming_age ? 'checked' : ''} />
                  Strictly block scheduling/completing handovers before minimum rehoming age
                </label>
              </div>
            </div>
            <button type="submit" class="btn btn-primary btn-sm" style="margin-top:14px;">Save Owner Settings</button>
          </form>

          <form id="terms-form" class="form-panel">
            <h2 style="font-size:22px; margin-bottom:14px;">Shared Meetup &amp; Delivery Terms</h2>
            <div class="form-grid">
              <div class="field full">
                <label>Meetup Hours</label>
                <input type="text" id="trm-hours" required value="${esc(t.meetup_hours)}" />
              </div>
              <div class="field full">
                <label>Meetup Days</label>
                <input type="text" id="trm-days" required value="${esc(t.meetup_days)}" />
              </div>
              <div class="field full">
                <label>Service Areas</label>
                <input type="text" id="trm-areas" required value="${esc(t.service_areas)}" />
              </div>
              <div class="field full">
                <label>Delivery Fee Notes</label>
                <textarea id="trm-fees" required>${esc(t.delivery_fee_notes)}</textarea>
              </div>
              <div class="field full">
                <label>Rescheduling &amp; Third-Party Pickup</label>
                <textarea id="trm-resched" required>${esc(t.rescheduling_policy)}</textarea>
              </div>
              <div class="field full">
                <label>Handover Checklist</label>
                <textarea id="trm-check" required>${esc(t.handover_checklist)}</textarea>
              </div>
            </div>
            <button type="submit" class="btn btn-outline btn-sm" style="margin-top:14px;">Update Public Terms</button>
          </form>
        </div>
      </section>
    `;
  }

  function bindSettingsEvents() {
    document.getElementById('owner-settings-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiFetch('/api/owner/settings', {
          method: 'PATCH',
          body: {
            display_name: document.getElementById('set-display').value.trim(),
            pickup_area_note: document.getElementById('set-area').value.trim(),
            contact_messenger: document.getElementById('set-msg').value.trim(),
            contact_phone: document.getElementById('set-phone').value.trim(),
            rehoming_min_days: Number(document.getElementById('set-rehome').value),
            food_refill_days: Number(document.getElementById('set-food').value),
            litter_refill_days: Number(document.getElementById('set-litter').value),
            strict_rehoming_age: document.getElementById('set-strict').checked
          }
        });
        await refreshAuth();
        feedback = { ok: true, msg: 'Owner settings updated.' };
      } catch (err) {
        feedback = { ok: false, msg: err.message };
      }
      await loadAndRender();
    });

    document.getElementById('terms-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiFetch('/api/terms', {
          method: 'PATCH',
          body: {
            meetup_hours: document.getElementById('trm-hours').value.trim(),
            meetup_days: document.getElementById('trm-days').value.trim(),
            service_areas: document.getElementById('trm-areas').value.trim(),
            delivery_fee_notes: document.getElementById('trm-fees').value.trim(),
            rescheduling_policy: document.getElementById('trm-resched').value.trim(),
            handover_checklist: document.getElementById('trm-check').value.trim()
          }
        });
        feedback = { ok: true, msg: 'Public meetup & delivery terms updated.' };
      } catch (err) {
        feedback = { ok: false, msg: err.message };
      }
      await loadAndRender();
    });
  }

  await loadAndRender();
}
