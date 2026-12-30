import { apiFetch, esc } from '../api.js';
import { showErrorNotice } from '../notice.js';

const LOGIN_CATS = [
  { src: '/assets/hero-cats/whimsy-wave.jpg', breed: 'Domestic Shorthair', ratio: 'wide', cutout: false },
  { src: '/assets/hero-cats/maine-coon.jpg', breed: 'Maine Coon', ratio: 'square', cutout: true },
  { src: '/assets/hero-cats/whimsy-basket.jpg', breed: 'Himalayan', ratio: 'wide', cutout: false },
  { src: '/assets/hero-cats/tuxedo.jpg', breed: 'Tuxedo', ratio: 'tall', cutout: true },
  { src: '/assets/hero-cats/whimsy-reach.jpg', breed: 'Lynx Point Siamese', ratio: 'tall', cutout: false },
  { src: '/assets/hero-cats/sphynx.jpg', breed: 'Sphynx', ratio: 'square', cutout: true },
  { src: '/assets/hero-cats/scottish-fold.jpg', breed: 'Scottish Fold', ratio: 'tall', cutout: false },
  { src: '/assets/hero-cats/munchkin.jpg', breed: 'Munchkin', ratio: 'wide', cutout: false },
  { src: '/assets/hero-cats/russian-blue.jpg', breed: 'Russian Blue', ratio: 'tall', cutout: true },
  { src: '/assets/hero-cats/tabby.jpg', breed: 'Orange Tabby', ratio: 'wide', cutout: false },
  { src: '/assets/hero-cats/british-shorthair.jpg', breed: 'British Shorthair', ratio: 'tall', cutout: false },
  { src: '/assets/hero-cats/ragdoll.jpg', breed: 'Ragdoll', ratio: 'square', cutout: false },
  { src: '/assets/hero-cats/bengal.jpg', breed: 'Bengal', ratio: 'tall', cutout: false },
  { src: '/assets/hero-cats/persian.jpg', breed: 'Persian', ratio: 'wide', cutout: false },
  { src: '/assets/hero-cats/siamese.jpg', breed: 'Siamese', ratio: 'tall', cutout: false },
  { src: '/assets/hero-cats/abyssinian.jpg', breed: 'Abyssinian', ratio: 'wide', cutout: false },
  { src: '/assets/hero-cats/calico.jpg', breed: 'Calico', ratio: 'square', cutout: false },
  { src: '/assets/hero-cats/whimsy-box.jpg', breed: 'Tabby Kitten', ratio: 'wide', cutout: false }
];

const LOGIN_COLUMNS = [
  { dir: -1, speed: 22, items: [0, 1, 9, 13] },
  { dir: 1, speed: 18, items: [2, 3, 11, 16] },
  { dir: -1, speed: 24, items: [4, 5, 17, 14] },
  { dir: 1, speed: 20, items: [6, 8, 7, 15] },
  { dir: -1, speed: 23, items: [10, 12, 0, 1] },
  { dir: 1, speed: 19, items: [13, 17, 4, 9] },
  { dir: -1, speed: 21, items: [14, 7, 3, 11] },
  { dir: 1, speed: 17, items: [15, 2, 5, 6] }
];

let loginWallCleanup = null;

export async function renderLoginView({ root, navigate, refreshAuth }) {
  const params = new URLSearchParams(window.location.search);
  let mode = params.get('mode') === 'visitor' ? 'visitor' : 'owner';
  let visitorRegister = false;
  const nextPath = params.get('next') || '';

  const renderTile = (idx) => {
    const c = LOGIN_CATS[idx];
    return `
      <figure class="cat-wall-tile cat-tile-${c.ratio} ${c.cutout ? 'cat-tile-cutout' : ''}">
        <img src="${c.src}" alt="${esc(c.breed)} cat" loading="eager" />
      </figure>
    `;
  };

  function mountMovingWall() {
    if (loginWallCleanup) {
      loginWallCleanup();
      loginWallCleanup = null;
    }
    const stageEl = document.getElementById('login-wall-stage');
    const gridEl = document.getElementById('login-wall-grid');
    const toggleBtn = document.getElementById('btn-login-wall-motion');
    const iconEl = document.getElementById('login-wall-motion-icon');
    const labelEl = document.getElementById('login-wall-motion-label');
    if (!stageEl) return;

    const tracks = [...stageEl.querySelectorAll('.cat-wall-track')].map((el) => ({
      el,
      firstSet: el.querySelector('.cat-wall-set'),
      dir: Number(el.dataset.dir) || -1,
      speed: Number(el.dataset.speed) || 20,
      offset: 0,
      initialized: false
    }));

    let isPaused = false;
    let lastTs = 0;
    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;
    let rafId = null;

    const onMouseMove = (e) => {
      targetX = (e.clientX / window.innerWidth - 0.5) * 2;
      targetY = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    const onMouseLeave = () => {
      targetX = 0;
      targetY = 0;
    };
    window.addEventListener('mousemove', onMouseMove, { passive: true });
    document.addEventListener('mouseleave', onMouseLeave);

    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        isPaused = !isPaused;
        toggleBtn.setAttribute('aria-pressed', isPaused ? 'true' : 'false');
        if (iconEl) iconEl.innerHTML = isPaused ? '&#9654;' : '&#10074;&#10074;';
        if (labelEl) labelEl.textContent = isPaused ? 'Play motion' : 'Pause motion';
      });
    }

    const tick = (ts) => {
      if (!document.body.contains(stageEl)) {
        if (loginWallCleanup) {
          loginWallCleanup();
          loginWallCleanup = null;
        }
        return;
      }
      const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0;
      lastTs = ts;

      curX += (targetX - curX) * 0.05;
      curY += (targetY - curY) * 0.05;
      if (gridEl) {
        gridEl.style.transform = `translate3d(${(-curX * 26).toFixed(2)}px, ${(-curY * 16).toFixed(2)}px, 0)`;
      }

      if (!isPaused) {
        for (const t of tracks) {
          const setH = t.firstSet ? t.firstSet.offsetHeight : 0;
          if (setH <= 0) continue;
          if (!t.initialized) {
            t.offset = t.dir > 0 ? -setH * 0.5 : 0;
            t.initialized = true;
          }
          t.offset += t.dir * t.speed * dt;
          if (t.dir < 0 && t.offset <= -setH) {
            t.offset += setH;
          } else if (t.dir > 0 && t.offset >= 0) {
            t.offset -= setH;
          }
          t.el.style.transform = `translate3d(0, ${t.offset.toFixed(2)}px, 0)`;
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);

    loginWallCleanup = () => {
      window.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseleave', onMouseLeave);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }

  function render({ animateCard = false } = {}) {
    root.innerHTML = `
      <section class="cat-wall-stage login-wall-stage" id="login-wall-stage">
        <div class="cat-wall-viewport">
          <div class="cat-wall-grid" id="login-wall-grid" aria-hidden="true">
            ${LOGIN_COLUMNS.map((col, colIdx) => {
              const cardsHtml = col.items.map(renderTile).join('');
              return `
                <div class="cat-wall-col cat-col-${colIdx}">
                  <div class="cat-wall-track" data-dir="${col.dir}" data-speed="${col.speed}">
                    <div class="cat-wall-set">${cardsHtml}</div>
                    <div class="cat-wall-set" aria-hidden="true">${cardsHtml}</div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <div class="cat-wall-frost-halo login-frost-halo" aria-hidden="true"></div>

        <header class="cat-wall-header">
          <div class="cat-wall-header-inner">
            <a href="/" data-link="/" class="cat-wall-brand" aria-label="Furvice Home">
              <img src="/assets/logo-mark.png" alt="Furvice logo" class="cat-wall-brand-mark" />
              <span class="cat-wall-brand-word">Furvice</span>
            </a>
            <nav class="cat-wall-header-nav">
              <a href="/" data-link="/" class="nav-link">&larr; Back to Home</a>
              <a href="/terms" data-link="/terms" class="nav-link">Meetup &amp; Delivery Terms</a>
            </nav>
          </div>
        </header>

        <div class="login-stage-center">
          <div class="login-editorial-card" id="login-editorial-card">
            <div class="login-card-roof" aria-hidden="true">
              <svg viewBox="0 0 280 42" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M12 36 L128 8 Q140 5 152 8 L268 36" stroke="#AE5932" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" />
                <path d="M202 20 V9 H212 V23" stroke="#AE5932" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </div>

            <div class="login-card-head">
              <h1 class="login-card-title">${mode === 'visitor' ? 'Visitor Sign-In' : 'Welcome back.'}</h1>
              <p class="login-card-sub">
                ${mode === 'visitor'
                  ? 'Save and revisit shared collectible kitten cards anytime.'
                  : 'Sign in to Hannya Cattery’s private workspace.'}
              </p>
            </div>

            <div class="login-mode-pills" role="tablist">
              <button type="button" class="login-mode-pill ${mode === 'owner' ? 'active' : ''}" data-login-mode="owner">Breeder / Owner</button>
              <button type="button" class="login-mode-pill ${mode === 'visitor' ? 'active' : ''}" data-login-mode="visitor">Visitor (Card Collector)</button>
            </div>

            <div id="login-error"></div>

            ${mode === 'owner' ? `
              <form id="login-form" class="login-editorial-form">
                <div class="field">
                  <label for="login-username">Username</label>
                  <input type="text" id="login-username" required autocomplete="username" placeholder="hannah" />
                </div>
                <div class="field">
                  <label for="login-password">Password</label>
                  <input type="password" id="login-password" required autocomplete="current-password" placeholder="Enter your password" />
                </div>
                <button type="submit" class="btn btn-primary login-submit-btn">Sign In to Workspace &rarr;</button>
              </form>

              <div class="login-demo-strip">
                <div class="login-demo-label">Quick-fill demo account</div>
                <div class="login-demo-pills">
                  <button type="button" class="login-demo-chip fill-demo" data-u="hannah" data-p="hannya2026">
                    <strong>Hannah</strong><span>Co-Owner 1</span>
                  </button>
                  <button type="button" class="login-demo-chip fill-demo" data-u="claire" data-p="hannya2026">
                    <strong>Claire</strong><span>Co-Owner 2</span>
                  </button>
                  <button type="button" class="login-demo-chip fill-demo" data-u="admin" data-p="admin2026">
                    <strong>Admin</strong><span>Superuser</span>
                  </button>
                </div>
              </div>
            ` : `
              <form id="visitor-form" class="login-editorial-form">
                ${visitorRegister ? `
                  <div class="field">
                    <label for="vis-display">Display Name</label>
                    <input type="text" id="vis-display" required placeholder="e.g., Alex" />
                  </div>
                ` : ''}
                <div class="field">
                  <label for="vis-username">Visitor Username</label>
                  <input type="text" id="vis-username" required autocomplete="username" placeholder="visitor" />
                </div>
                <div class="field">
                  <label for="vis-password">Password</label>
                  <input type="password" id="vis-password" required autocomplete="${visitorRegister ? 'new-password' : 'current-password'}" placeholder="Enter your password" />
                </div>
                <button type="submit" class="btn btn-primary login-submit-btn">
                  ${visitorRegister ? 'Create Collector Account' : 'Sign In as Visitor'} &rarr;
                </button>
                <div style="text-align:center; font-size:13px; margin-top:4px;">
                  <button type="button" id="toggle-vis-reg" class="btn-text-link">
                    ${visitorRegister ? 'Already have a visitor account? Sign in' : 'New visitor? Create a free collector account'}
                  </button>
                </div>
              </form>

              <div class="login-demo-strip">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
                  <span class="muted" style="font-size:12.5px;">Demo Visitor: <strong class="tabular">visitor</strong> / <strong class="tabular">visitor2026</strong></span>
                  <button type="button" class="login-demo-chip" id="fill-vis-demo" style="padding:5px 11px;"><strong>Use Demo</strong></button>
                </div>
              </div>
            `}
          </div>
        </div>

        <div class="cat-wall-bottom-left">
          <button type="button" id="btn-login-wall-motion" class="cat-wall-mini-pill" aria-pressed="false">
            <span id="login-wall-motion-icon" aria-hidden="true">&#10074;&#10074;</span>
            <span id="login-wall-motion-label">Pause motion</span>
          </button>
        </div>
      </section>
    `;

    mountMovingWall();

    if (animateCard) {
      const card = document.getElementById('login-editorial-card');
      if (card && typeof card.animate === 'function') {
        card.animate(
          [{ opacity: 0, transform: 'translateY(14px) scale(0.98)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }],
          { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
        );
      }
    }

    root.querySelectorAll('[data-login-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.loginMode;
        visitorRegister = false;
        render({ animateCard: false });
      });
    });

    if (mode === 'owner') {
      root.querySelectorAll('.fill-demo').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.getElementById('login-username').value = btn.dataset.u;
          document.getElementById('login-password').value = btn.dataset.p;
          document.getElementById('login-username').focus();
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
          if (loginWallCleanup) { loginWallCleanup(); loginWallCleanup = null; }
          await refreshAuth();
          if (data.user.role === 'superuser') {
            navigate('/admin');
          } else {
            navigate('/owner/finances');
          }
        } catch (err) {
          showErrorNotice(errEl, err.message);
        }
      });
    } else {
      document.getElementById('toggle-vis-reg').addEventListener('click', () => {
        visitorRegister = !visitorRegister;
        render({ animateCard: false });
      });
      const fillVis = document.getElementById('fill-vis-demo');
      if (fillVis) {
        fillVis.addEventListener('click', () => {
          visitorRegister = false;
          render({ animateCard: false });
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
          if (loginWallCleanup) { loginWallCleanup(); loginWallCleanup = null; }
          await refreshAuth();
          navigate(nextPath || '/visitor');
        } catch (err) {
          showErrorNotice(errEl, err.message);
        }
      });
    }
  }

  render({ animateCard: true });
}
