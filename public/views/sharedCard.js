import { apiFetch, esc } from '../api.js';
import { rememberCard, takeRememberedCard } from '../pendingSave.js';
import { renderCatCard } from './catCard.js';

export async function renderSharedCatCard({ root, state, navigate }, token) {
  let data;
  try {
    data = await apiFetch(`/api/shared/card/${encodeURIComponent(token)}`);
  } catch (err) {
    root.innerHTML = `
      <section class="section-block">
        <div class="container" style="max-width:600px;">
          <h1 class="section-heading" style="margin-bottom:14px;">Cat Card Unavailable</h1>
          <p class="muted" style="margin-bottom:24px;">
            ${esc(err.message || 'This shared cat card link is unavailable or has been revoked by the owner.')}
          </p>
        </div>
      </section>
    `;
    return;
  }

  root.innerHTML = `
    <section class="card-stage-section">
      <div class="container">
        ${renderCatCard(data.card)}
        <div class="cc-below-actions" id="card-actions"></div>
      </div>
    </section>
  `;

  const actions = document.getElementById('card-actions');
  const isVisitor = state.user?.role === 'visitor';
  let savedId = null;
  let message = '';

  async function save() {
    try {
      const res = await apiFetch('/api/visitor/cards', { method: 'POST', body: { token } });
      savedId = res.id;
      message = '';
    } catch (err) {
      message = err.message;
    }
    renderActions();
  }

  function renderActions() {
    const saveHtml = !state.user || isVisitor
      ? savedId
        ? '<a href="/collection" data-link="/collection" class="btn btn-outline">Saved. View My Cards</a>'
        : '<button type="button" class="btn btn-primary" id="save-card">Save to My Cards</button>'
      : '';
    actions.innerHTML = `
      ${message ? `<div class="notice notice-error" role="alert">${esc(message)}</div>` : ''}
      ${saveHtml}
      <a href="/terms?card=${esc(token)}" data-link="/terms?card=${esc(token)}" class="text-link">Meetup &amp; Delivery Terms</a>
      <p class="muted">${!state.user ? 'Saving needs a free visitor account. ' : ''}Ask the cattery about the price in chat.</p>
    `;
    document.getElementById('save-card')?.addEventListener('click', () => {
      if (isVisitor) {
        save();
        return;
      }
      rememberCard(token);
      navigate(`/login/visitor?next=${encodeURIComponent(`/card/${token}`)}`);
    });
  }

  if (isVisitor) {
    const { cards } = await apiFetch('/api/visitor/cards');
    savedId = cards.find((x) => x.share_token === token)?.id || null;
    if (!savedId && takeRememberedCard(token)) {
      await save();
      return;
    }
  }
  renderActions();
}
