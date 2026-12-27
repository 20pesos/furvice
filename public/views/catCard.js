import { esc, formatDate, renderPhotoBox } from '../api.js';

// Only details the owner filled in are printed; unknown or blank ones are left off
function renderDetails(rows) {
  const known = rows.filter(([, value]) => value);
  return known.length === 0 ? '' : `
    <dl class="cc-dl">
      ${known.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}
    </dl>
  `;
}

const known = (value) => (value && value !== 'Unknown' ? value : '');

/** The card as someone with the link sees it. The owner's preview draws the same thing from the same data. */
export function renderCatCard(c, { heading = 'h1' } = {}) {
  const timeline = (c.public_health_timeline || []).slice(0, 4);
  const parents = [known(c.mother_label), known(c.father_label)];
  const parentRow = parents[0] && parents[1]
    ? ['Dam &times; Sire', `${parents[0]} × ${parents[1]}`]
    : [parents[0] ? 'Dam' : 'Sire', parents[0] || parents[1]];
  const health = renderDetails([['Vaccination', c.vaccination_summary], ['Deworming', c.deworming_summary], ['Diet', c.diet]]);
  const lineage = renderDetails([parentRow, ['Pedigree', c.pedigree_info], ['Papers', c.registration_papers]]);
  const contactLine = [c.contact_messenger, c.contact_phone].filter(Boolean).join(' · ') || c.fallback_contact || 'Ask the cattery for contact details';

  return `
    <article class="collectible-card" aria-label="Profile card of ${esc(c.name)}">
      <div class="collectible-card-inner">
        <header class="cc-header">
          <div class="cc-title-group">
            <span class="status-label status-${esc(c.status.toLowerCase())}">${esc(c.status)}</span>
            <${heading} class="cc-name">${esc(c.name)}</${heading}>
          </div>
          <div class="cc-stat-group">
            ${c.breed_name ? `<span class="flair-tag">${esc(c.breed_name)}</span>` : ''}
            <span class="cc-age-stat tabular">AGE ${esc(c.age_label.toUpperCase())}</span>
          </div>
        </header>

        <div class="cc-art-frame">
          ${renderPhotoBox(c)}
        </div>

        <div class="cc-caption-ribbon tabular">
          ${c.sex ? `<span>${esc(c.sex)}</span>` : ''}
          ${c.color ? `<span>${esc(c.color)}</span>` : ''}
          <span>Born ${esc(formatDate(c.birth_date))}</span>
        </div>

        <div class="cc-moves">
          ${c.personality ? `
            <div class="cc-block">
              <div class="cc-block-head"><span class="cc-block-title">Temperament</span></div>
              <p class="cc-block-copy">${esc(c.personality)}</p>
            </div>` : ''}

          ${health || timeline.length > 0 ? `
            <div class="cc-block">
              <div class="cc-block-head">
                <span class="cc-block-title">Health &amp; Diet</span>
                <span class="cc-block-tag tabular">${c.release_ready ? 'Old enough to go home' : `Goes home after ${esc(c.rehoming_min_days)} days`}</span>
              </div>
              ${health}
              ${timeline.length > 0 ? `
                <div class="cc-timeline">
                  ${timeline.map((t) => `<span class="cc-timeline-item tabular">${esc(t.log_type)}: ${esc(t.title)} (${esc(formatDate(t.administered_date))})</span>`).join('')}
                </div>` : ''}
            </div>` : ''}

          ${lineage ? `
            <div class="cc-block">
              <div class="cc-block-head"><span class="cc-block-title">Lineage &amp; Papers</span></div>
              ${lineage}
            </div>` : ''}
        </div>

        <footer class="cc-footer">
          <div class="cc-footer-brand">
            <img src="/assets/logo.jpg" alt="" class="cc-footer-logo" />
            <div>
              <div class="cc-footer-cattery">${esc(c.cattery_name)} &middot; ${esc(c.owner_display_name)}</div>
              <div class="cc-footer-contact">${esc(c.pickup_area_note ? `${c.pickup_area_note} — ` : '')}${esc(contactLine)}</div>
            </div>
          </div>
        </footer>
      </div>
    </article>`;
}
