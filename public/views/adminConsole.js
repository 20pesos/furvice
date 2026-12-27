import { apiFetch, esc } from '../api.js';
import { act, field, openForm } from '../forms.js';
import { redraw } from '../layers.js';
import { openPasswordForm } from './passwordForm.js';
import { openTermsForm, renderTerms } from './termsForm.js';

export async function renderAdminConsole({ root, state, isStale }) {
  const accountForm = () => openForm({
    title: 'Add a Cattery Account',
    submitLabel: 'Create Account',
    reload: load,
    fields: `<div class="form-grid">
      ${field('username', 'Username', 'type="text" required minlength="3" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false"', '', 'Letters, numbers, dot, underscore or hyphen.')}
      ${field('display_name', 'Name', 'type="text" required maxlength="100" autocomplete="off"')}
      ${field('cattery_name', 'Cattery Name', 'type="text" required maxlength="100" autocomplete="off"')}
      ${field('password', 'First Password', 'type="password" required minlength="8" maxlength="200" autocomplete="new-password"', '', 'At least 8 characters. They can change it after signing in.')}
      ${field('pickup_area_note', 'Pickup Area (optional)', 'type="text" maxlength="160" autocomplete="off"', '', 'For example Pasig or Ortigas.')}
    </div>`,
    onSubmit: async (data) => {
      const body = Object.fromEntries([...data].map(([k, v]) => [k, k === 'password' ? v : v.trim()]));
      await apiFetch('/api/admin/owners', { method: 'POST', body });
      return 'Account created.';
    }
  });

  async function load() {
    const [{ accounts }, { terms }] = await Promise.all([apiFetch('/api/admin/owners'), apiFetch('/api/public/terms')]);
    if (isStale()) return;
    redraw(root, `
      <div class="container settings-page">
        <header class="page-head"><h1>Accounts</h1><button type="button" class="btn btn-primary" data-new>Add Account</button>
          <p class="muted">Cattery accounts and the default meetup terms. A cattery's cats, reservations and finances are never shown here.</p></header>
        <ul class="ruled-list">${accounts.map((a) => `
          <li class="ruled-row"><div class="ruled-main"><strong>${esc(a.display_name)}</strong>
            <span class="ruled-note">${esc([a.username.startsWith('google:') ? 'Signs in with Google' : a.username, a.cattery_name, a.google_email].filter(Boolean).join(', '))}</span></div>
            <span class="status-word ${a.is_active ? '' : 'negative'}">${a.role === 'superuser' ? 'Administrator' : a.is_active ? 'Active' : 'Inactive'}</span>
            ${a.role === 'owner' ? `<button type="button" class="btn btn-quiet btn-sm" data-toggle="${a.id}" aria-label="${a.is_active ? 'Deactivate' : 'Activate'} ${esc(a.display_name)}">${a.is_active ? 'Deactivate' : 'Activate'}</button>` : ''}</li>`).join('')}</ul>
        <section class="finance-section">
          <div class="section-row"><h2>Default Meetup &amp; Delivery Terms</h2><button type="button" class="btn btn-outline btn-sm" data-terms>Edit</button></div>
          <p class="muted">A new cattery starts with these and can change its own.</p>
          ${renderTerms(terms)}
        </section>
        <section class="finance-section"><h2>Your Password</h2><button type="button" class="btn btn-outline btn-sm" data-password>Change Password</button></section>
      </div>`);
    root.querySelector('[data-new]').addEventListener('click', accountForm);
    root.querySelector('[data-password]').addEventListener('click', () => openPasswordForm({ user: state.user }));
    root.querySelector('[data-terms]').addEventListener('click', () => openTermsForm({ terms, title: 'Default Meetup & Delivery Terms', reload: load }));
    root.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => {
      const a = accounts.find((x) => x.id === Number(b.dataset.toggle));
      act({
        url: `/api/admin/owners/${a.id}`, method: 'PATCH', body: { is_active: !a.is_active }, message: a.is_active ? 'Account deactivated.' : 'Account is active again.', done: load,
        confirm: a.is_active ? { title: `Deactivate ${a.display_name}?`, message: 'They are signed out and cannot sign in, and their shared cards stop working. Nothing is deleted.', confirmLabel: 'Deactivate', danger: true } : null
      });
    }));
  }
  await load();
}
