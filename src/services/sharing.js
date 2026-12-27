import { getTermsRow } from '../terms.js';
import { UNKNOWN_FIELD_COLUMNS, computeAge, parseUnknownFields } from '../validators.js';

// The one place that decides what a shared card shows. The owner's preview and the public link both
// use it, so the preview can never show something else than the link does.

export const CAT_COLUMNS = `
  c.id, c.owner_id, c.name, c.breed_name, c.color, c.sex, c.birth_date, c.status, c.is_archived,
  c.mother_label, c.father_label, c.pedigree_info, c.personality,
  c.vaccination_summary, c.deworming_summary, c.diet, c.registration_papers, c.unknown_fields,
  c.photo_path, c.placeholder_label, c.share_token, c.share_enabled, c.shared_at,
  u.display_name AS owner_display_name, u.cattery_name, u.pickup_area_note,
  u.contact_messenger, u.contact_phone, u.rehoming_min_days
`;

/** The fields a card may have. Prices, private medical notes, buyers and ids are never among them. */
export function catFields(row, today) {
  const age = computeAge(row.birth_date, today);
  return {
    name: row.name,
    breed_name: row.breed_name,
    color: row.color,
    sex: row.sex,
    birth_date: row.birth_date,
    age_days: age.days,
    age_label: age.label,
    status: row.status,
    mother_label: row.mother_label || 'Unknown',
    father_label: row.father_label || 'Unknown',
    pedigree_info: row.pedigree_info,
    personality: row.personality,
    vaccination_summary: row.vaccination_summary,
    deworming_summary: row.deworming_summary,
    diet: row.diet,
    registration_papers: row.registration_papers,
    photo_path: row.photo_path,
    placeholder_label: row.placeholder_label,
    owner_display_name: row.owner_display_name,
    cattery_name: row.cattery_name,
    pickup_area_note: row.pickup_area_note,
    contact_messenger: row.contact_messenger,
    contact_phone: row.contact_phone,
    rehoming_min_days: row.rehoming_min_days,
    release_ready: age.days >= row.rehoming_min_days
  };
}

export const publicHealth = (db, catId) => db.prepare(`
  SELECT log_type, title, administered_date FROM health_logs
  WHERE cat_id = ? AND log_type IN ('Vaccination', 'Deworming') ORDER BY administered_date DESC, id DESC
`).all(catId);

/** Exactly what someone with the link sees. */
export function sharedCard(db, row, today) {
  const card = catFields(row, today);
  const unknown = parseUnknownFields(row.unknown_fields);
  // Anything the owner marked Unknown is left off the card entirely
  for (const key of unknown) delete card[UNKNOWN_FIELD_COLUMNS[key]];
  card.public_health_timeline = publicHealth(db, row.id).filter((h) => !unknown.includes(h.log_type.toLowerCase()));
  card.fallback_contact = getTermsRow(db, row.owner_id)?.off_platform_contact || '';
  return card;
}

export const findCard = (db, where, ...args) => db.prepare(`
  SELECT ${CAT_COLUMNS} FROM cats c JOIN users u ON u.id = c.owner_id WHERE u.is_active = 1 AND ${where}
`).get(...args);
