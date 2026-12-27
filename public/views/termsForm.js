import { esc } from '../api.js';
import { field, openForm, textField } from '../forms.js';

// The same terms are edited by an owner for their cattery and by the administrator as the default
const FIELDS = [
  ['meetup_hours', 'Meetup Hours'], ['meetup_days', 'Meetup Days'], ['service_areas', 'Service Areas'], ['delivery_fee_notes', 'Delivery Fees', true],
  ['rescheduling_policy', 'Rescheduling and Pickup by Someone Else', true], ['handover_checklist', 'Handover Checklist', true], ['off_platform_contact', 'Contact Outside Furvice']
];

export const renderTerms = (terms) => `
  <dl class="info-list">${FIELDS.map(([key, label]) => `<div><dt>${label}</dt><dd>${esc(terms[key] || 'Not filled in')}</dd></div>`).join('')}</dl>`;

export const openTermsForm = ({ terms, title, reload }) => openForm({
  title,
  submitLabel: 'Save Terms',
  record: terms,
  reload,
  fields: `<p class="muted">Anyone with a shared card can read these.</p><div class="form-grid">
    ${FIELDS.map(([key, label, long]) => (long ? textField(key, label, terms[key], { max: 500, required: true }) : field(key, label, 'type="text" required maxlength="500"', terms[key], '', true))).join('')}</div>`,
  onSubmit: async (data, { save }) => {
    await save('/api/terms', { method: 'PATCH', body: Object.fromEntries([...data].map(([k, v]) => [k, v.trim()])) });
    return 'Terms saved.';
  }
});
