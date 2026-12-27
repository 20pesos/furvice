import { amountsHidden, apiFetch, esc, setCsrfToken, todayLocal, usePreferences } from './api.js';
import { closeFilterPanel } from './filterPanel.js';
import { icon } from './icons.js';
import { closeAllLayers, confirmLeave, hasUnsavedForm, showProblem } from './layers.js';
import { FINANCES, forgetCategoryLooks, loadCategoryLooks, showCurrentTab } from './money.js';
import { renderAdminConsole } from './views/adminConsole.js';
import { renderCatDetail } from './views/catDetail.js';
import { FINANCE_ROUTES } from './views/finances/index.js';
import { renderLoginView } from './views/login.js';
import { renderOwnerCats } from './views/ownerCats.js';
import { renderOwnerReminders } from './views/ownerReminders.js';
import { renderOwnerReservations } from './views/ownerReservations.js';
import { renderPublicCatalog } from './views/publicCatalog.js';
import { renderPublicTerms } from './views/publicTerms.js';
import { renderReservationDetail } from './views/reservationDetail.js';
import { renderSharedCatCard } from './views/sharedCard.js';
import { renderVisitorCollection } from './views/visitorCollection.js';

const state = {
  user: null,
  reminderCount: 0,
  settled: null, // what the last automatic recording did
  settledOn: null,
  screens: {} // search text and the like, kept while moving around but never in the address
};
let currentRenderSeq = 0;

// ---------- Moving around ----------

// Each entry in the browser history remembers its place in line, how far it was scrolled, and where it came from
window.history.scrollRestoration = 'manual';
if (window.history.state?.i === undefined) window.history.replaceState({ i: 0 }, '');
let place = window.history.state.i;

const hereUrl = () => window.location.pathname + window.location.search;

export async function navigate(toPath, { replace = false } = {}) {
  if (!(await confirmLeave())) return;
  if (hereUrl() !== toPath) {
    if (replace) window.history.replaceState({ ...window.history.state }, '', toPath);
    else {
      const from = hereUrl();
      window.history.replaceState({ ...window.history.state, scroll: window.scrollY }, '');
      place += 1;
      window.history.pushState({ i: place, from }, '', toPath);
    }
  }
  await renderApp();
  window.scrollTo(0, 0);
  focusHeading();
}

let returning = false;
window.addEventListener('popstate', async () => {
  const next = window.history.state?.i ?? 0;
  const steps = next - place;
  if (returning) {
    returning = false;
    return;
  }
  if (steps !== 0 && hasUnsavedForm()) {
    // The address has already changed. Go back to the open form first, then ask.
    returning = true;
    window.history.go(-steps);
    if (!(await confirmLeave())) return;
    closeAllLayers();
    window.history.go(steps);
    return;
  }
  place = next;
  await renderApp();
  window.scrollTo(0, window.history.state?.scroll || 0);
});

/** Tells a screen reader which page it is on now. */
function focusHeading() {
  const heading = document.querySelector('#view-root h1');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

// ---------- Who is signed in ----------

/** Records automatic payments that have come due. Asked for once a day, never by opening a page of figures. */
export async function settleDue({ cursor = null } = {}) {
  try {
    state.settled = await apiFetch(`${FINANCES}/planned/settle`, { method: 'POST', body: { cursor } });
    state.settledOn = todayLocal();
  } catch (err) {
    state.settled = { error: err.message, processed: 0, failed: 0, remaining: 0 };
  }
  return state.settled;
}

async function refreshReminders() {
  if (state.user?.role !== 'owner') return;
  try {
    state.reminderCount = (await apiFetch('/api/owner/reminders')).total_count || 0;
  } catch {
    return; // the page itself reports problems
  }
  const badge = document.querySelector('[data-reminder-count]');
  if (badge) badge.textContent = state.reminderCount > 0 ? ` (${state.reminderCount})` : '';
  showCurrentTab(document, '.workspace-tabs');
}

export async function refreshAuth() {
  const res = await apiFetch('/api/auth/me');
  state.user = res.user || null;
  setCsrfToken(res.csrf_token);
  usePreferences(state.user?.preferences);
  if (state.user?.role !== 'owner') {
    forgetCategoryLooks();
    return;
  }
  await loadCategoryLooks();
  if (state.settledOn !== todayLocal()) await settleDue();
}

function homePath() {
  return { owner: '/owner/finances', superuser: '/admin', visitor: '/collection' }[state.user?.role] || '/login';
}

async function toggleAmounts() {
  const { preferences } = state.user;
  try {
    const res = await apiFetch('/api/owner/preferences', { method: 'PATCH', body: { hide_amounts: !preferences.hide_amounts } });
    state.user.preferences = res.preferences;
    usePreferences(res.preferences);
    await renderApp();
    document.getElementById('hide-amounts')?.focus();
  } catch (err) {
    await showProblem({ message: err.message });
  }
}

// ---------- The frame around every page ----------

function renderShell(pathname, contentHtml) {
  const isOwner = state.user && state.user.role === 'owner';
  const isAdmin = state.user && state.user.role === 'superuser';
  const isVisitor = state.user && state.user.role === 'visitor';
  const inOwnerArea = pathname.startsWith('/owner');
  const inAdminArea = pathname.startsWith('/admin');
  const isCardView = pathname.startsWith('/card/');

  const link = (path, label, active) => `<a href="${path}" data-link="${path}" class="nav-link ${active ? 'active' : ''}" ${active ? 'aria-current="true"' : ''}>${label}</a>`;
  const homeHref = isOwner ? '/owner/catalog' : homePath();
  const headerHtml = `
    <a class="skip-link" href="#view-root" data-skip>Skip to content</a>
    <header class="site-header">
      <div class="container header-inner">
        <a href="${homeHref}" data-link="${homeHref}" class="brand-link">
          <img src="/assets/logo.jpg" alt="" class="brand-logo" />
          <span class="brand-wordmark">
            <span class="brand-title">Furvice</span>
            ${isOwner && state.user.cattery_name ? `<span class="brand-sub">${esc(state.user.cattery_name)}</span>` : ''}
          </span>
        </a>
        <nav class="main-nav" aria-label="Main">
          ${isOwner ? link('/owner/catalog', 'Cat Catalog', pathname === '/owner/catalog' || pathname.startsWith('/kitten/')) : ''}
          ${isOwner || isAdmin ? link('/terms', 'Meetup &amp; Delivery Terms', pathname === '/terms') : ''}
          ${isOwner ? link('/owner/finances', 'Owner Workspace', inOwnerArea && pathname !== '/owner/catalog') : ''}
          ${isAdmin ? link('/admin', 'Admin Console', inAdminArea) : ''}
          ${isVisitor ? link('/collection', 'My Cards', pathname === '/collection') : ''}
          ${state.user
            ? '<button type="button" id="btn-logout" class="btn btn-quiet btn-sm">Log Out</button>'
            : isCardView ? '' : link('/login', 'Sign In', false)}
        </nav>
      </div>
    </header>
  `;

  let workspaceBarHtml = '';
  if (isOwner && (inOwnerArea || pathname.startsWith('/kitten/'))) {
    const tab = (path, label, active, extra = '') => `<a href="${path}" data-link="${path}" class="workspace-tab ${active ? 'active' : ''}" ${active ? 'aria-current="true"' : ''}>${label}${extra}</a>`;
    const count = state.reminderCount > 0 ? ` (${state.reminderCount})` : '';
    workspaceBarHtml = `
      <div class="workspace-bar" role="region" aria-label="Workspace">
        <div class="container workspace-bar-inner">
          <nav class="workspace-tabs" aria-label="Owner workspace">
            ${tab('/owner/finances', 'Finances', pathname.startsWith('/owner/finances') || pathname === '/owner')}
            ${tab('/owner/catalog', 'Catalog', pathname === '/owner/catalog' || pathname.startsWith('/kitten/'))}
            ${tab('/owner/cats', 'Cats &amp; Litters', pathname.startsWith('/owner/cats'))}
            ${tab('/owner/reservations', 'Reservations', pathname.startsWith('/owner/reservations'))}
            ${tab('/owner/reminders', 'Reminders &amp; Settings', pathname === '/owner/reminders', `<span data-reminder-count>${count}</span>`)}
          </nav>
          <div class="owner-identity">
            <button type="button" class="hide-amounts" id="hide-amounts" aria-pressed="${amountsHidden()}">${icon(amountsHidden() ? 'eyeOff' : 'eye')} Hide Amounts</button>
            <span>${esc(state.user.display_name)}</span>
          </div>
        </div>
      </div>
    `;
  } else if (isAdmin && inAdminArea) {
    workspaceBarHtml = `
      <div class="workspace-bar" role="region" aria-label="Workspace">
        <div class="container workspace-bar-inner">
          <div class="workspace-tabs">
            <a href="/admin" data-link="/admin" class="workspace-tab active" aria-current="page">Accounts &amp; Terms</a>
          </div>
          <div class="owner-identity">
            ${esc(state.user.display_name)} (Administrator)
          </div>
        </div>
      </div>
    `;
  }

  const footerHtml = `
    <footer class="site-footer">
      <div class="container footer-inner">
        <span>Furvice</span>
      </div>
    </footer>
  `;

  return `${headerHtml}${workspaceBarHtml}<main id="view-root" tabindex="-1">${contentHtml}</main>${footerHtml}`;
}

function bindDelegatedEventsOnce() {
  document.addEventListener('click', async (e) => {
    const linkEl = e.target.closest('[data-link]');
    if (linkEl) {
      // Opening in a new tab stays possible
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      const to = linkEl.getAttribute('data-link');
      // A link to the page this one was opened from goes back to it, with its filters and scroll position
      if (linkEl.hasAttribute('data-back') && window.history.state?.from?.split('?')[0] === to) {
        if (await confirmLeave()) {
          closeAllLayers();
          window.history.back();
        }
      } else navigate(to);
      return;
    }
    if (e.target.closest('[data-skip]')) {
      e.preventDefault();
      document.getElementById('view-root').focus();
    } else if (e.target.closest('#hide-amounts')) await toggleAmounts();
    else if (e.target.closest('#btn-logout')) {
      try {
        await apiFetch('/api/auth/logout', { method: 'POST' });
        // A fresh page keeps nothing of this owner: no drafts, chosen files or lists
        window.location.assign('/login');
      } catch (err) {
        await showProblem({ title: 'Still Signed In', message: err.message });
      }
    }
  });
}

// ---------- Routes ----------

const ROUTES = [
  ...FINANCE_ROUTES,
  ['/owner/catalog', renderPublicCatalog, 'Catalog'],
  ['/kitten/:id', renderCatDetail, 'Cat'],
  ['/owner/cats', renderOwnerCats, 'Cats & Litters'],
  ['/owner/cats/:id', renderCatDetail, 'Cat'],
  ['/owner/reservations', renderOwnerReservations, 'Reservations'],
  ['/owner/reservations/:id', renderReservationDetail, 'Reservation'],
  ['/owner/reminders', renderOwnerReminders, 'Reminders & Settings'],
  ['/admin', renderAdminConsole, 'Admin Console'],
  ['/collection', renderVisitorCollection, 'My Cards'],
  ['/card/:token', renderSharedCatCard, 'Cat Card'],
  ['/terms', renderPublicTerms, 'Meetup & Delivery Terms']
].map(([path, render, title]) => ({ pattern: new RegExp(`^${path.replace(/:\w+/g, '([^/]+)')}$`), render, title }));

/** Where someone has to be instead, or null when they may see the page. */
function redirectFor(pathname) {
  const role = state.user?.role;
  if (pathname === '/' || pathname === '') return homePath();
  if ((pathname === '/login' || pathname === '/login/visitor') && role) return homePath();
  if ((pathname.startsWith('/owner') || pathname.startsWith('/kitten/')) && role !== 'owner') return role ? homePath() : '/login';
  if (pathname.startsWith('/admin') && role !== 'superuser') return role ? homePath() : '/login';
  if (pathname === '/collection' && role !== 'visitor') return role ? homePath() : '/login/visitor';
  return null;
}

export async function renderApp() {
  const seq = ++currentRenderSeq;
  closeAllLayers();
  closeFilterPanel();
  for (let to = redirectFor(window.location.pathname); to; to = redirectFor(window.location.pathname)) {
    window.history.replaceState(window.history.state, '', to);
  }
  const { pathname } = window.location;
  const appEl = document.getElementById('app');
  const isLoginPage = pathname === '/login' || pathname === '/login/visitor';
  appEl.innerHTML = isLoginPage
    ? '<main id="view-root" tabindex="-1"></main>'
    : renderShell(pathname, '<div class="container section-compact"><p class="muted" role="status">Loading...</p></div>');

  showCurrentTab(appEl, '.workspace-tabs');
  const root = document.getElementById('view-root');
  const ctx = { root, state, navigate, refreshAuth, settleDue, isStale: () => seq !== currentRenderSeq };
  const route = ROUTES.map((r) => ({ ...r, match: pathname.match(r.pattern) })).find((r) => r.match);
  document.title = isLoginPage ? 'Sign In, Furvice' : `${route?.title || 'Page not found'}, Furvice`;
  try {
    if (isLoginPage) await renderLoginView(ctx, { visitor: pathname === '/login/visitor' });
    else if (route) await route.render(ctx, decodeURIComponent(route.match[1] || ''));
    else {
      root.innerHTML = `
        <div class="container section-block">
          <h1 class="section-heading">Page not found</h1>
          <p class="section-sub">The page you requested does not exist.</p>
          <a href="/" data-link="/" class="btn btn-primary">Go to the start page</a>
        </div>`;
    }
  } catch (err) {
    if (seq !== currentRenderSeq) return;
    if (err.status === 401) {
      state.user = null;
      await navigate('/login', { replace: true });
      return;
    }
    if (err.status === undefined) console.error(err);
    root.innerHTML = `
      <div class="container section-compact">
        <h1>${err.status === 404 ? 'Not found' : 'This page could not be loaded'}</h1>
        <p class="notice notice-error" role="alert">${esc(err.status ? err.message : 'The server could not be reached. Check your connection.')}</p>
        ${err.status === 404 ? '' : '<button type="button" class="btn btn-primary" id="try-again">Try Again</button>'}
      </div>`;
    document.getElementById('try-again')?.addEventListener('click', () => renderApp());
  }
  if (seq === currentRenderSeq) refreshReminders();
}

bindDelegatedEventsOnce();
(async () => {
  try {
    await refreshAuth();
  } catch (err) {
    document.getElementById('app').innerHTML = `
      <main class="container section-block"><h1>Furvice cannot be reached</h1><p>${esc(err.message)}</p>
      <button type="button" class="btn btn-primary" id="try-again">Try Again</button></main>`;
    document.getElementById('try-again').addEventListener('click', () => window.location.reload());
    return;
  }
  await renderApp();
})();
