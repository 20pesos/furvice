import { apiFetch, esc } from '../api.js';

export async function renderLoginView({ root, navigate, refreshAuth }) {
  const params = new URLSearchParams(window.location.search);
  let mode = params.get('mode') === 'visitor' ? 'visitor' : 'owner';
  let visitorRegister = false;
  const nextPath = params.get('next') || '';

  function render() {
    root.innerHTML = `
      <div class="login-wrap">
        <div class="login-brand">
          <img src="/assets/logo.jpg" alt="Furvice logo" />
          <div>
            <h1 style="font-size:32px;">${mode === 'visitor' ? 'Visitor Sign-In' : 'Owner Sign-In'}</h1>
            <p class="muted" style="margin:0; font-size:14px;">
              ${mode === 'visitor'
                ? 'Save and revisit shared collectible kitten cards.'
                : 'Furvice — Hannya Cattery Private Workspace'}
            </p>
          </div>
        </div>

        <div class="res-subtabs" style="margin-top:0; margin-bottom:20px;">
          <div class="res-subtab-list">
            <button type="button" class="res-subtab-btn ${mode === 'owner' ? 'active' : ''}" data-login-mode="owner">Breeder / Owner</button>
            <button type="button" class="res-subtab-btn ${mode === 'visitor' ? 'active' : ''}" data-login-mode="visitor">Visitor (Card Collector)</button>
          </div>
        </div>

        <div id="login-error"></div>

        ${mode === 'owner' ? `
          <form id="login-form" class="form-panel">
            <div class="field" style="margin-bottom:16px;">
              <label for="login-username">Username</label>
              <input type="text" id="login-username" required autocomplete="username" placeholder="hannah" />
            </div>
            <div class="field" style="margin-bottom:20px;">
              <label for="login-password">Password</label>
              <input type="password" id="login-password" required autocomplete="current-password" />
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;">Sign In as Owner</button>
          </form>

          <div style="border-top:1px solid var(--border-hairline); padding-top:20px; margin-top:20px;">
            <h2 style="font-size:18px; margin-bottom:8px;">Demo Accounts</h2>
            <p class="muted" style="font-size:13px; margin-bottom:12px;">
              Co-owners manage their own isolated cats and finances independently. You can also switch accounts anytime from the workspace bar.
            </p>
            <div class="table-wrap">
              <table style="font-size:13px;">
                <thead><tr><th>Role</th><th>Username</th><th>Password</th><th>Action</th></tr></thead>
                <tbody>
                  <tr>
                    <td>Co-Owner 1 (Hannah)</td>
                    <td class="tabular">hannah</td>
                    <td class="tabular">hannya2026</td>
                    <td><button type="button" class="btn btn-quiet btn-sm fill-demo" data-u="hannah" data-p="hannya2026">Use</button></td>
                  </tr>
                  <tr>
                    <td>Co-Owner 2 (Claire)</td>
                    <td class="tabular">claire</td>
                    <td class="tabular">hannya2026</td>
                    <td><button type="button" class="btn btn-quiet btn-sm fill-demo" data-u="claire" data-p="hannya2026">Use</button></td>
                  </tr>
                  <tr>
                    <td>Superuser (Admin)</td>
                    <td class="tabular">admin</td>
                    <td class="tabular">admin2026</td>
                    <td><button type="button" class="btn btn-quiet btn-sm fill-demo" data-u="admin" data-p="admin2026">Use</button></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        ` : `
          <form id="visitor-form" class="form-panel">
            ${visitorRegister ? `
              <div class="field" style="margin-bottom:14px;">
                <label for="vis-display">Display Name</label>
                <input type="text" id="vis-display" required placeholder="e.g., Alex" />
              </div>
            ` : ''}
            <div class="field" style="margin-bottom:14px;">
              <label for="vis-username">Visitor Username</label>
              <input type="text" id="vis-username" required autocomplete="username" placeholder="visitor" />
            </div>
            <div class="field" style="margin-bottom:18px;">
              <label for="vis-password">Password</label>
              <input type="password" id="vis-password" required autocomplete="${visitorRegister ? 'new-password' : 'current-password'}" />
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;">
              ${visitorRegister ? 'Create Visitor Account' : 'Sign In as Visitor'}
            </button>
            <div style="margin-top:14px; text-align:center; font-size:13px;">
              <button type="button" id="toggle-vis-reg" class="btn-text-link">
                ${visitorRegister ? 'Already have a visitor account? Sign in' : 'New visitor? Create a free collector account'}
              </button>
            </div>
          </form>

          <div style="border-top:1px solid var(--border-hairline); padding-top:18px; margin-top:18px; font-size:13px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
              <span class="muted">Demo Visitor: <strong class="tabular">visitor</strong> / <strong class="tabular">visitor2026</strong></span>
              <button type="button" class="btn btn-quiet btn-sm" id="fill-vis-demo">Use Demo Visitor</button>
            </div>
          </div>
        `}
      </div>
    `;

    root.querySelectorAll('[data-login-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.loginMode;
        visitorRegister = false;
        render();
      });
    });

    if (mode === 'owner') {
      root.querySelectorAll('.fill-demo').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.getElementById('login-username').value = btn.dataset.u;
          document.getElementById('login-password').value = btn.dataset.p;
        });
      });

      document.getElementById('login-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = document.getElementById('login-error');
        errEl.innerHTML = '';
        const username = document.getElementById('login-username').value.trim();
        const password = document.getElementById('login-password').value;

        try {
          const data = await apiFetch('/api/auth/login', {
            method: 'POST',
            body: { username, password }
          });
          await refreshAuth();
          if (data.user.role === 'superuser') {
            navigate('/admin');
          } else {
            navigate('/owner/finances');
          }
        } catch (err) {
          errEl.innerHTML = `<div class="notice notice-error">${esc(err.message)}</div>`;
        }
      });
    } else {
      document.getElementById('toggle-vis-reg').addEventListener('click', () => {
        visitorRegister = !visitorRegister;
        render();
      });
      const fillVis = document.getElementById('fill-vis-demo');
      if (fillVis) {
        fillVis.addEventListener('click', () => {
          visitorRegister = false;
          render();
          document.getElementById('vis-username').value = 'visitor';
          document.getElementById('vis-password').value = 'visitor2026';
        });
      }
      document.getElementById('visitor-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = document.getElementById('login-error');
        errEl.innerHTML = '';
        const username = document.getElementById('vis-username').value.trim();
        const password = document.getElementById('vis-password').value;
        const display_name = visitorRegister ? document.getElementById('vis-display').value.trim() : undefined;
        try {
          await apiFetch(visitorRegister ? '/api/visitor/register' : '/api/visitor/login', {
            method: 'POST',
            body: visitorRegister ? { username, password, display_name } : { username, password }
          });
          await refreshAuth();
          navigate(nextPath || '/visitor');
        } catch (err) {
          errEl.innerHTML = `<div class="notice notice-error">${esc(err.message)}</div>`;
        }
      });
    }
  }

  render();
}
