import { apiFetch, esc } from '../api.js';
import { askConfirm, openLayer } from '../layers.js';

/** Lets the owner make a card link, copy it, replace it or turn it off. Nothing is shared until they choose to. */
export function openShareCard({ cat, onUpdated, onClose = null }) {
  const layer = openLayer({ title: `Share ${cat.name}`, onClose });
  const endpoint = `/api/owner/cats/${cat.id}/share`;
  let token = cat.share_enabled === 1 ? cat.share_token : null;
  let feedback = null;

  async function run(request, message) {
    try {
      const res = await request();
      token = res.share_token || null;
      feedback = message ? { ok: true, msg: message } : null;
      onUpdated({ share_token: token, share_enabled: token ? 1 : 0 });
    } catch (err) {
      feedback = { ok: false, msg: err.message };
    }
    render();
  }
  const create = (message, regenerate = false) => run(() => apiFetch(endpoint, { method: 'POST', body: { regenerate } }), message);

  function render() {
    if (!layer.isOpen) return;
    const url = token ? `${window.location.origin}/card/${token}` : '';
    layer.body.innerHTML = `
      ${feedback ? `<div class="notice ${feedback.ok ? 'notice-success' : 'notice-error'}" role="status">${esc(feedback.msg)}</div>` : ''}
      ${token ? `
        <p class="muted">Anyone with this link can see ${esc(cat.name)}'s card. The price, private notes and anything marked Unknown are left out.</p>
        <div class="field">
          <label for="share-url">Card link</label>
          <div class="share-link">
            <input type="text" id="share-url" readonly value="${esc(url)}" />
            <button type="button" class="btn btn-primary" data-copy>Copy Link</button>
          </div>
        </div>
        <div class="layer-buttons">
          <a href="${esc(url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">Open Card</a>
          <button type="button" class="btn btn-quiet btn-sm" data-renew>Replace Link</button>
          <button type="button" class="btn btn-danger btn-sm" data-revoke>Stop Sharing</button>
        </div>
      ` : `
        <p>${esc(cat.name)}'s card is not shared. A link lets anyone who has it see the card, without the price, private notes or anything marked Unknown.</p>
        <div class="layer-buttons"><button type="button" class="btn btn-primary" data-create>Create Link</button></div>
      `}
    `;
    const on = (name, handler) => layer.body.querySelector(`[data-${name}]`)?.addEventListener('click', handler);
    on('create', () => create('Link created.'));
    on('renew', async () => {
      if (await askConfirm({ title: 'Replace the link?', message: 'The link you sent before stops working at once, also for visitors who saved the card.', confirmLabel: 'Replace Link', danger: true })) {
        create('New link created. The old one no longer works.', true);
      }
    });
    on('revoke', async () => {
      if (await askConfirm({ title: 'Stop sharing?', message: 'The link stops working at once, also for visitors who saved the card.', confirmLabel: 'Stop Sharing', danger: true })) {
        run(() => apiFetch(endpoint, { method: 'DELETE' }), 'Sharing is off. The old link no longer works.');
      }
    });
    on('copy', async () => {
      const input = layer.body.querySelector('#share-url');
      input.select();
      try {
        await navigator.clipboard.writeText(url);
        feedback = { ok: true, msg: 'Link copied.' };
      } catch {
        feedback = { ok: true, msg: 'Link selected. Press Ctrl+C to copy it.' };
      }
      render();
      layer.body.querySelector('#share-url').select();
    });
  }

  render();
}
