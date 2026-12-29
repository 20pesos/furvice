import { apiFetch, esc } from './api.js';
import { renderAdminConsole } from './views/adminConsole.js';
import { renderLoginView } from './views/login.js';
import { renderOwnerCats } from './views/ownerCats.js';
import { renderOwnerFinances } from './views/ownerFinances.js';
import { renderOwnerReminders } from './views/ownerReminders.js';
import { renderOwnerReservations } from './views/ownerReservations.js';
import { renderPrivateLanding, renderPublicCatalog, renderPublicKittenDetail } from './views/publicCatalog.js';
import { renderPublicTerms } from './views/publicTerms.js';
import { renderSharedCatCard } from './views/sharedCard.js';
import { renderVisitorVault } from './views/visitorVault.js';

const state = {
  user: null,
  visitor: null,
  reminderCount: 0
};
let currentRenderSeq = 0;

export function navigate(toPath) {
  if (window.location.pathname + window.location.search !== toPath) {
    window.history.pushState({}, '', toPath);
  }
  renderApp();
}

export async function refreshAuth() {
  const res = await apiFetch('/api/auth/me');
  state.user = res.user || null;
  state.visitor = res.visitor || null;
  if (state.user && state.user.role === 'owner') {
    try {
      const rem = await apiFetch('/api/owner/reminders');
      state.reminderCount = rem.total_count || 0;
    } catch {
      state.reminderCount = 0;
    }
  } else {
    state.reminderCount = 0;
  }
}

function renderShell(pathname, contentHtml) {
  const isOwner = state.user && state.user.role === 'owner';
  const isAdmin = state.user && state.user.role === 'superuser';
  const inOwnerArea = pathname.startsWith('/owner');
  const inAdminArea = pathname.startsWith('/admin');
  const isCardView = pathname.startsWith('/card/');
  const isFullbleedLanding = pathname === '/' || pathname === '';

  if (isFullbleedLanding) {
    return `<main id="view-root" class="landing-root">${contentHtml}</main>`;
  }

  const headerHtml = `
    <header class="site-header">
      <div class="container header-inner">
        <a href="/" data-link="/" class="brand-link">
          <img src="/assets/logo.jpg" alt="Furvice Hannya Cattery logo" class="brand-logo" />
          <span class="brand-wordmark">
            <span class="brand-title">Furvice</span>
            <span class="brand-sub">Hannya Cattery</span>
          </span>
        </a>
        <nav class="main-nav">
          ${isOwner ? `<a href="/owner/catalog" data-link="/owner/catalog" class="nav-link ${pathname === '/' || pathname === '/owner/catalog' || pathname.startsWith('/kitten/') ? 'active' : ''}">Cat Catalog</a>` : ''}
          <a href="/terms" data-link="/terms" class="nav-link ${pathname === '/terms' ? 'active' : ''}">Meetup &amp; Delivery Terms</a>
          ${isOwner ? `<a href="/owner/finances" data-link="/owner/finances" class="nav-link ${inOwnerArea && pathname !== '/owner/catalog' ? 'active' : ''}">Owner Workspace</a>` : ''}
          ${isAdmin ? `<a href="/admin" data-link="/admin" class="nav-link ${inAdminArea ? 'active' : ''}">Admin Console</a>` : ''}
          ${state.visitor && !state.user ? `<a href="/visitor" data-link="/visitor" class="nav-link ${pathname === '/visitor' ? 'active' : ''}">My Saved Cards</a>` : ''}
          ${isCardView && !state.user && !state.visitor
            ? `<a href="/login?mode=visitor" data-link="/login?mode=visitor" class="nav-link">Visitor Sign-In</a>`
            : (state.user || state.visitor)
              ? `<button type="button" id="btn-logout" class="btn btn-quiet btn-sm">Sign Out</button>`
              : `<a href="/login" data-link="/login" class="nav-link ${pathname === '/login' ? 'active' : ''}">Sign In</a>`}
        </nav>
      </div>
    </header>
  `;

  let workspaceBarHtml = '';
  if (isOwner && (inOwnerArea || pathname === '/' || pathname.startsWith('/kitten/'))) {
    const remBadge = state.reminderCount > 0
      ? ` <span class="nav-count-badge">${state.reminderCount}</span>`
      : '';
    workspaceBarHtml = `
      <div class="workspace-bar">
        <div class="container workspace-bar-inner">
          <div class="workspace-tabs">
            <button type="button" data-link="/owner/finances" class="workspace-tab ${pathname === '/owner/finances' || pathname === '/owner' ? 'active' : ''}">Finances</button>
            <button type="button" data-link="/owner/catalog" class="workspace-tab ${pathname === '/owner/catalog' || pathname === '/owner/cats' || pathname.startsWith('/kitten/') ? 'active' : ''}">Catalog</button>
            <button type="button" data-link="/owner/reservations" class="workspace-tab ${pathname === '/owner/reservations' ? 'active' : ''}">Reservations</button>
            <button type="button" data-link="/owner/reminders" class="workspace-tab ${pathname === '/owner/reminders' ? 'active' : ''}">Reminders${remBadge}</button>
          </div>
          <div class="acct-switch-wrap">
            <button type="button" id="btn-acct-switcher" class="acct-switch-btn" title="Switch isolated cattery account">
              <span class="acct-switch-dot"></span>
              <span>${esc(state.user.display_name)} &mdash; ${esc(state.user.cattery_name)}</span>
              <span aria-hidden="true">&#9662;</span>
            </button>
            <div class="acct-switch-menu" id="acct-switch-menu" hidden></div>
          </div>
        </div>
      </div>
    `;
  } else if (isAdmin && inAdminArea) {
    workspaceBarHtml = `
      <div class="workspace-bar">
        <div class="container workspace-bar-inner">
          <div class="workspace-tabs">
            <button type="button" data-link="/admin" class="workspace-tab active">Co-Owner Provisioning &amp; Terms</button>
          </div>
          <div class="owner-identity">
            ${esc(state.user.display_name)} (Superuser — Zero Financial Access)
          </div>
        </div>
      </div>
    `;
  }

  const footerHtml = `
    <footer class="site-footer">
      <div class="container footer-inner">
        <span>Furvice Platform — Hosting Hannya Cattery</span>
      </div>
    </footer>
  `;

  return `${headerHtml}${workspaceBarHtml}<main id="view-root">${contentHtml}</main>${footerHtml}`;
}

function bindDelegatedEventsOnce() {
  document.addEventListener('click', async (e) => {
    const linkEl = e.target.closest('[data-link]');
    if (linkEl) {
      e.preventDefault();
      navigate(linkEl.getAttribute('data-link'));
      return;
    }

    const logoutBtn = e.target.closest('#btn-logout');
    if (logoutBtn) {
      e.preventDefault();
      await apiFetch('/api/auth/logout', { method: 'POST', body: {} });
      state.user = null;
      state.visitor = null;
      state.reminderCount = 0;
      navigate('/');
      return;
    }

    const acctBtn = e.target.closest('#btn-acct-switcher');
    if (acctBtn) {
      e.preventDefault();
      e.stopPropagation();
      const menu = document.getElementById('acct-switch-menu');
      if (!menu) return;
      if (!menu.hidden) {
        menu.hidden = true;
        return;
      }
      menu.hidden = false;
      if (typeof menu.animate === 'function') {
        menu.animate(
          [{ opacity: 0, transform: 'translateY(-6px) scale(0.97)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }],
          { duration: 170, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
        );
      }
      menu.innerHTML = '<div class="muted" style="padding:12px; font-size:12.5px;">Loading accounts...</div>';
      try {
        const res = await apiFetch('/api/auth/accounts');
        const accounts = res.accounts || [];
        menu.innerHTML = `
          <div class="acct-menu-head">
            <span>Switch Isolated Account</span>
            <small>Cats &amp; finances never mix</small>
          </div>
          <div class="acct-menu-list">
            ${accounts.map((a) => `
              <button type="button" class="acct-menu-item ${a.is_current ? 'active' : ''}" data-switch-uid="${a.id}">
                <div>
                  <strong>${esc(a.display_name)}</strong>
                  <div class="muted" style="font-size:11.5px;">${esc(a.cattery_name)} &middot; ${a.cat_count} cat${a.cat_count === 1 ? '' : 's'}</div>
                </div>
                <span class="acct-menu-tag">${a.is_current ? '✓ Current' : 'Switch'}</span>
              </button>
            `).join('')}
          </div>
          <div class="acct-menu-foot">
            <button type="button" id="btn-create-isolated-acct" class="btn btn-outline btn-sm" style="width:100%;">+ New Isolated Account</button>
          </div>
        `;
        menu.querySelectorAll('[data-switch-uid]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const uid = Number(btn.dataset.switchUid);
            if (uid === state.user?.id) {
              menu.hidden = true;
              return;
            }
            await apiFetch('/api/auth/switch-account', { method: 'POST', body: { user_id: uid } });
            await refreshAuth();
            menu.hidden = true;
            renderApp();
          });
        });
        const createBtn = document.getElementById('btn-create-isolated-acct');
        if (createBtn) {
          createBtn.addEventListener('click', async () => {
            const display_name = window.prompt('New Account Display Name (e.g., Marco):');
            if (!display_name) return;
            const username = window.prompt('Username (letters/numbers, e.g., marco):', display_name.toLowerCase().replace(/[^a-z0-9]/g, ''));
            if (!username) return;
            const cattery_name = window.prompt('Cattery Name:', `${display_name}'s Cattery`) || 'My Cattery';
            try {
              await apiFetch('/api/auth/create-account', {
                method: 'POST',
                body: { username, display_name, cattery_name }
              });
              await refreshAuth();
              menu.hidden = true;
              navigate('/owner/finances');
            } catch (err) {
              window.alert(err.message);
            }
          });
        }
      } catch (err) {
        menu.innerHTML = `<div class="muted" style="padding:12px; font-size:12.5px;">${esc(err.message)}</div>`;
      }
      return;
    }

    const openMenu = document.getElementById('acct-switch-menu');
    if (openMenu && !openMenu.hidden && !e.target.closest('.acct-switch-wrap')) {
      openMenu.hidden = true;
    }
  });
}

export async function renderApp() {
  const seq = ++currentRenderSeq;
  const pathname = window.location.pathname;
  const appEl = document.getElementById('app');

  // Guard private routes (including owner-only catalog and /kitten/:id)
  if (pathname.startsWith('/owner') || pathname.startsWith('/kitten/')) {
    if (!state.user) {
      navigate('/login');
      return;
    }
    if (state.user.role === 'superuser') {
      navigate('/admin');
      return;
    }
  }
  if (pathname.startsWith('/admin')) {
    if (!state.user) {
      navigate('/login');
      return;
    }
    if (state.user.role !== 'superuser') {
      navigate('/owner/finances');
      return;
    }
  }

  appEl.innerHTML = renderShell(pathname, '<div class="container section-compact"><p class="muted">Loading...</p></div>');

  const root = document.getElementById('view-root');
  const ctx = { root, state, navigate, refreshAuth, isStale: () => seq !== currentRenderSeq };

  if (pathname === '/' || pathname === '') {
    renderPrivateLanding(ctx);
  } else if (pathname.startsWith('/card/')) {
    const token = pathname.slice('/card/'.length);
    await renderSharedCatCard(ctx, token);
  } else if (pathname.startsWith('/kitten/')) {
    const id = pathname.slice('/kitten/'.length);
    await renderPublicKittenDetail(ctx, id);
  } else if (pathname === '/terms') {
    await renderPublicTerms(ctx);
  } else if (pathname === '/login') {
    await renderLoginView(ctx);
  } else if (pathname === '/visitor') {
    await renderVisitorVault(ctx);
  } else if (pathname === '/owner' || pathname === '/owner/finances') {
    await renderOwnerFinances(ctx);
  } else if (pathname === '/owner/catalog' || pathname === '/owner/cats') {
    await renderOwnerCats(ctx);
  } else if (pathname === '/owner/reservations') {
    await renderOwnerReservations(ctx);
  } else if (pathname === '/owner/reminders') {
    await renderOwnerReminders(ctx);
  } else if (pathname === '/admin') {
    await renderAdminConsole(ctx);
  } else {
    root.innerHTML = `
      <div class="container section-block">
        <h1 class="section-heading">Page not found</h1>
        <p class="section-sub">The page you requested does not exist.</p>
        <a href="/" data-link="/" class="btn btn-primary">Return to Public Catalog</a>
      </div>
    `;
  }
}

window.addEventListener('popstate', () => renderApp());
bindDelegatedEventsOnce();

(async () => {
  await refreshAuth();
  await renderApp();
})();
