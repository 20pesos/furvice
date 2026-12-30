import { apiFetch, esc, renderPhotoBox, statusKey } from '../api.js';
import { bindNotice, renderNotice } from '../notice.js';

export async function renderVisitorVault({ root, state, navigate }) {
  if (!state.visitor) {
    navigate('/login?mode=visitor');
    return;
  }

  let feedback = null;

  async function loadAndRender() {
    let cards = [];
    try {
      const res = await apiFetch('/api/visitor/cards');
      cards = res.cards || [];
    } catch (err) {
      feedback = { ok: false, msg: err.message };
    }

    root.innerHTML = `
      <div class="container section-compact">
        ${renderNotice(feedback)}

        <div class="res-verdict-row">
          <div>
            <div class="spec-label" style="margin-bottom:4px;">Visitor Collection</div>
            <h1 style="font-size:38px; line-height:1.1; margin:0;">${cards.length} Saved Collectible Card${cards.length === 1 ? '' : 's'}</h1>
            <div class="res-verdict-stats">
              <span>Signed in as <strong style="color:#244637;">${esc(state.visitor.display_name)}</strong> (@${esc(state.visitor.username)})</span>
              <span>&middot;</span>
              <span>Visitors can save &amp; revisit shared kitten cards anytime.</span>
            </div>
          </div>
          <a href="/terms" data-link="/terms" class="btn btn-outline">Meetup &amp; Delivery Terms</a>
        </div>

        <section style="padding:28px 0;">
          ${cards.length === 0 ? `
            <div style="padding:48px 24px; text-align:center; border-radius:18px; background:#FAF4E8; border:1px solid #EAE0CE;">
              <h2 style="font-family:var(--font-serif); font-size:26px; margin:0 0 8px;">Your collectible vault is empty</h2>
              <p class="muted" style="max-width:460px; margin:0 auto;">
                When a breeder sends you a Furvice collectible kitten card link (<code>/card/...</code>), click <strong>Save to My Collection</strong> and it will appear right here.
              </p>
            </div>
          ` : `
            <div class="litter-cat-grid">
              ${cards.map((c) => `
                <article class="cat-tile is-${statusKey(c.status)}">
                  <div class="cat-tile-photo" data-open-card="/card/${esc(c.share_token)}" title="Open collectible card">
                    ${c.photo_path
                      ? `<img src="${esc(c.photo_path)}" alt="${esc(c.name)}" />`
                      : renderPhotoBox(c)}
                    <span class="cat-tile-status-badge ${statusKey(c.status)}">${esc(c.status)}</span>
                  </div>
                  <div class="cat-tile-body">
                    <div class="cat-tile-top-line">
                      <h3 class="cat-tile-name">${esc(c.name)}</h3>
                      <span class="muted tabular" style="font-size:11.5px;">${esc(c.cat_code)}</span>
                    </div>
                    <div class="cat-tile-sub">${c.breed_name ? `${esc(c.breed_name)} &middot; ` : ''}${esc(c.cattery_name)}</div>
                  </div>
                  <div class="cat-tile-actions">
                    <a href="/card/${esc(c.share_token)}" data-link="/card/${esc(c.share_token)}" class="cat-tile-action-btn primary-action" style="text-decoration:none;">
                      Open Card &rarr;
                    </a>
                    <button type="button" class="cat-tile-action-btn remove-saved-card" data-cat-id="${c.cat_id}" style="color:var(--danger);">
                      Remove
                    </button>
                  </div>
                </article>
              `).join('')}
            </div>
          `}
        </section>
      </div>
    `;
    bindNotice(root, () => { feedback = null; });

    root.querySelectorAll('.cat-tile').forEach((tile, idx) => {
      if (typeof tile.animate === 'function') {
        tile.animate(
          [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'translateY(0)' }],
          { duration: 300, delay: idx * 50, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
        );
      }
    });

    root.querySelectorAll('[data-open-card]').forEach((el) => {
      el.addEventListener('click', () => navigate(el.dataset.openCard));
    });

    root.querySelectorAll('.remove-saved-card').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiFetch(`/api/visitor/cards/${btn.dataset.catId}`, { method: 'DELETE' });
          feedback = { ok: true, msg: 'Removed card from your collection.' };
        } catch (err) {
          feedback = { ok: false, msg: err.message };
        }
        await loadAndRender();
      });
    });
  }

  await loadAndRender();
}
