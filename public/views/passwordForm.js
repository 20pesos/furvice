import { apiFetch, plural } from '../api.js';
import { field, openForm } from '../forms.js';

/** Google accounts have no password of their own. */
export const hasPassword = (user) => !user.username.startsWith('google:');

export function openPasswordForm({ user, reload = null }) {
  const min = user.role === 'superuser' ? 12 : 8;
  openForm({
    title: 'Change Password',
    submitLabel: 'Change Password',
    reload,
    fields: `
      <p class="muted">Every other device signed in to this account is signed out.</p>
      ${field('current_password', 'Current Password', 'type="password" required autocomplete="current-password"')}
      ${field('new_password', 'New Password', `type="password" required minlength="${min}" maxlength="200" autocomplete="new-password"`, '', `At least ${min} characters.`)}
      ${field('repeat', 'New Password Again', 'type="password" required autocomplete="new-password"')}`,
    onSubmit: async (data, { save }) => {
      const body = { current_password: data.get('current_password'), new_password: data.get('new_password') };
      if (data.get('repeat') !== body.new_password) throw Object.assign(new Error('The two new passwords differ.'), { status: 400, fields: { repeat: 'This differs from the new password above.' } });
      const { signed_out: n } = await save('/api/auth/password', { body });
      return n > 0 ? `Password changed. ${plural(n, 'other device')} signed out.` : 'Password changed.';
    }
  });
}
