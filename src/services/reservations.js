import { nowIso } from '../clock.js';
import { logAudit } from '../db.js';
import { fail, failField, positiveId } from '../errors.js';
import { formatCentavos, parseCentavos, sum, toCentavos, toPhp } from '../money.js';
import { addDaysIso, cleanText, daysBetween, isValidIsoDate, VALID_PAYMENT_KINDS, VALID_PAYMENT_METHODS } from '../validators.js';
import { openAccount } from './accounts.js';
import { anyAmount, createEntry, findEntry, markVoid, optionalDate, pastDate, positiveAmount, writeAllocations } from './entries.js';
import { checkVersion, findOwned, insertRow, updateVersioned } from './operations.js';
import { entryLinks } from './sources.js';

// Buyer money. A verified payment and its income entry are always written, linked and voided together.

const CATEGORY_OF = { 'Reservation Fee': 'Reservation Fee', Installment: 'Installment', 'Full Balance': 'Full Payment' };
export const CHECKLIST_KEYS = ['records_reviewed', 'instructions_prepared'];
const MATCH_WINDOW_DAYS = 3;

// ---------- Reading ----------

const SELECT = `
  SELECT r.*, c.name AS cat_name, c.birth_date AS cat_birth_date, c.status AS cat_status, c.breed_name, c.is_archived AS cat_archived
  FROM reservations r JOIN cats c ON c.id = r.cat_id
`;

const parseChecklist = (raw) => {
  try {
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
};

/** Totals always come from the payment rows. Pending money is shown, but is not collected yet. */
export function paymentTotals(reservation, payments) {
  const active = payments.filter((p) => p.is_void === 0);
  const price = toCentavos(reservation.agreed_price_php);
  const verified = sum(active.filter((p) => p.verified === 1), (p) => toCentavos(p.amount_php));
  const pending = sum(active.filter((p) => p.verified === 0), (p) => toCentavos(p.amount_php));
  return { price, verified, pending, remaining: Math.max(0, price - verified), unallocated: Math.max(0, price - verified - pending) };
}

function view(r, payments, refund, user, today) {
  const t = paymentTotals(r, payments);
  const knownAge = isValidIsoDate(r.cat_birth_date);
  const ageDays = knownAge ? daysBetween(r.cat_birth_date, today) : null;
  const releaseAge = knownAge ? daysBetween(r.cat_birth_date, r.release_date && r.release_date > today ? r.release_date : today) : null;
  const strict = user.strict_rehoming_age === 1;
  const oldEnough = releaseAge !== null && releaseAge >= user.rehoming_min_days;
  const ticks = parseChecklist(r.checklist);
  const paid = t.remaining === 0;
  const open = r.status === 'Confirmed';
  const daysSince = Math.max(0, daysBetween(r.reserved_at, today));
  return {
    ...r,
    payments,
    refund,
    verified_paid_php: toPhp(t.verified),
    pending_paid_php: toPhp(t.pending),
    total_active_logged_php: toPhp(t.verified + t.pending),
    remaining_balance_php: toPhp(t.remaining),
    unallocated_php: toPhp(t.unallocated),
    paid_in_full: paid,
    days_since_reserved: daysSince,
    cat_age_days: ageDays,
    release_ready: ageDays !== null && ageDays >= user.rehoming_min_days,
    checklist: {
      paid: { done: paid, computed: true, remaining_php: toPhp(t.remaining), pending_php: toPhp(t.pending) },
      age: { state: !knownAge ? 'Unknown' : oldEnough ? 'Ready' : strict ? 'Too young' : 'Younger than your setting', done: oldEnough, computed: true, age_days: ageDays, min_days: user.rehoming_min_days, strict },
      release: { done: Boolean(r.release_date && r.release_time && r.meetup_location), computed: true },
      ...Object.fromEntries(CHECKLIST_KEYS.map((key) => [key, { done: Boolean(ticks[key]), computed: false, confirmed_at: ticks[key] || null }]))
    },
    flags: {
      needs_payment: open && t.remaining > 0 && daysSince >= 7,
      awaiting_verification: open && t.pending > 0,
      ready_for_handover: open && paid && (oldEnough || (!strict && knownAge)),
      release_next_7: open && Boolean(r.release_date) && r.release_date <= addDaysIso(today, 7),
      follow_up_due: open && Boolean(r.next_follow_up_date) && r.next_follow_up_date <= today
    }
  };
}

function loadPayments(db, ownerId, reservationId = null) {
  const map = new Map();
  for (const p of db.prepare(`
    SELECT p.*, a.name AS account_name, a.is_archived AS account_archived, t.is_void AS transaction_void,
      EXISTS (SELECT 1 FROM import_rows ir WHERE ir.transaction_id = p.linked_transaction_id) AS was_imported
    FROM reservation_payments p LEFT JOIN accounts a ON a.id = p.account_id LEFT JOIN transactions t ON t.id = p.linked_transaction_id
    WHERE p.owner_id = ? ${reservationId ? 'AND p.reservation_id = ?' : ''} ORDER BY p.paid_date, p.id
  `).all(...[ownerId, reservationId].filter(Boolean))) {
    if (!map.has(p.reservation_id)) map.set(p.reservation_id, []);
    map.get(p.reservation_id).push(p);
  }
  return map;
}

function loadRefunds(db, ownerId) {
  return new Map(db.prepare(`
    SELECT f.reservation_id, f.linked_transaction_id, f.amount_centavos, f.refund_date, f.reason, a.name AS account_name
    FROM reservation_refunds f JOIN accounts a ON a.id = f.account_id WHERE f.owner_id = ?
  `).all(ownerId).map(({ amount_centavos: cents, reservation_id: id, ...f }) => [id, { ...f, amount_php: toPhp(cents) }]));
}

export function listReservations(db, user, today) {
  const payments = loadPayments(db, user.id);
  const refunds = loadRefunds(db, user.id);
  return db.prepare(`
    ${SELECT} WHERE r.owner_id = ? ORDER BY CASE r.status WHEN 'Confirmed' THEN 0 WHEN 'Completed' THEN 1 ELSE 2 END, r.id DESC
  `).all(user.id).map((r) => view(r, payments.get(r.id) || [], refunds.get(r.id) || null, user, today));
}

function findReservation(db, ownerId, id) {
  return db.prepare(`${SELECT} WHERE r.id = ? AND r.owner_id = ?`).get(id, ownerId) || fail('Reservation not found.', 404);
}

export function reservationDetail(db, user, id, today) {
  const r = findReservation(db, user.id, id);
  return view(r, loadPayments(db, user.id, id).get(id) || [], loadRefunds(db, user.id).get(id) || null, user, today);
}

// ---------- Checks ----------

const STATUS_CONFLICT = (r, what) => fail(`This reservation is ${r.status}, so ${what}.`, 409, 'STATE_CONFLICT');

/** A release date must respect the birth date, the reservation date and, in strict mode, the minimum age. */
function checkReleaseDate(user, r, date) {
  if (!isValidIsoDate(date)) failField('release_date', 'Choose a valid release date.');
  if (date < r.reserved_at) failField('release_date', 'Release date cannot be before birth date or reservation date.');
  if (isValidIsoDate(r.cat_birth_date)) {
    if (date < r.cat_birth_date) failField('release_date', 'Release date cannot be before birth date or reservation date.');
    if (user.strict_rehoming_age === 1 && daysBetween(r.cat_birth_date, date) < user.rehoming_min_days) {
      failField('release_date', `Release date is before the ${user.rehoming_min_days}-day minimum rehoming age.`);
    }
  } else if (user.strict_rehoming_age === 1) failField('release_date', 'The birth date is unknown, so the minimum rehoming age cannot be checked.');
  return date;
}

/** The exact account the money went to. Older clients send only a method, which means its default account. */
function paymentAccount(db, ownerId, body) {
  if (body.account_id !== undefined && body.account_id !== null && body.account_id !== '') return openAccount(db, ownerId, body.account_id);
  const method = cleanText(body.payment_method, 32) || 'GCash';
  if (!VALID_PAYMENT_METHODS.includes(method)) failField('payment_method', 'Invalid payment method.');
  return db.prepare('SELECT * FROM accounts WHERE owner_id = ? AND kind = ? AND is_default = 1').get(ownerId, method);
}

const activePayments = (db, reservationId) => db.prepare('SELECT * FROM reservation_payments WHERE reservation_id = ? AND is_void = 0').all(reservationId);

/** Moves the reservation on, so a form opened before this change is told about it. */
const touch = (db, r, changes = {}) => updateVersioned(db, 'reservations', { id: r.id, ownerId: r.owner_id, version: r.row_version }, { ...changes, updated_at: nowIso(db) });

function setCat(db, r, changes) {
  const keys = Object.keys(changes);
  db.prepare(`UPDATE cats SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ?, row_version = row_version + 1 WHERE id = ? AND owner_id = ?`)
    .run(...Object.values(changes), nowIso(db), r.cat_id, r.owner_id);
}

const money = (raw, field, message) => anyAmount(raw, field, message);
const given = (value) => value !== undefined && value !== null && value !== '';

// ---------- Making and editing ----------

export function createReservation(db, user, body, today) {
  const ownerId = user.id;
  const buyer = cleanText(body.buyer_name, 100) || failField('buyer_name', 'An available kitten and buyer name are required.');
  const cat = db.prepare('SELECT * FROM cats WHERE id = ? AND owner_id = ?').get(positiveId(body.cat_id), ownerId);
  if (!cat) fail(body.cat_id ? 'Cat profile not found in your records.' : 'An available kitten and buyer name are required.', body.cat_id ? 404 : 400, null, { fields: { cat_id: 'Choose a kitten.' } });
  if (cat.is_archived) fail(`${cat.name} is archived. Bring the profile back first.`, 409, 'STATE_CONFLICT');
  if (cat.status !== 'Available') fail(`Cannot reserve "${cat.name}" because status is ${cat.status}.`, 409, 'STATE_CONFLICT');
  if (db.prepare("SELECT 1 FROM reservations WHERE cat_id = ? AND status = 'Confirmed'").get(cat.id)) {
    fail('This kitten already has an active confirmed reservation.', 409, 'STATE_CONFLICT');
  }
  const reservedAt = given(body.reserved_at) ? body.reserved_at : today;
  if (!isValidIsoDate(reservedAt) || reservedAt > today) failField('reserved_at', 'Reserved date must be a valid date on or before today.');

  if (!given(body.agreed_price_php) && cat.price_php === null) failField('agreed_price_php', 'Enter the agreed price. This kitten has no saved price.');
  const price = money(given(body.agreed_price_php) ? body.agreed_price_php : cat.price_php, 'agreed_price_php', 'Agreed price must be zero or positive.');
  const fee = given(body.reservation_fee_php) ? money(body.reservation_fee_php, 'reservation_fee_php', 'Reservation fee must be between ₱0 and the agreed price.') : Math.min(300000, price);
  if (fee > price) failField('reservation_fee_php', 'Reservation fee must be between ₱0 and the agreed price.');

  const releaseDate = given(body.release_date)
    ? checkReleaseDate(user, { cat_birth_date: cat.birth_date, reserved_at: reservedAt }, body.release_date) : null;
  const now = nowIso(db);
  const row = {
    owner_id: ownerId, cat_id: cat.id, buyer_name: buyer, buyer_contact: cleanText(body.buyer_contact, 120),
    agreed_price_php: toPhp(price), reservation_fee_php: toPhp(fee), payment_plan: body.payment_plan === 'Full' ? 'Full' : 'Installment',
    status: 'Confirmed', reserved_at: reservedAt, release_date: releaseDate, release_time: cleanText(body.release_time, 40),
    meetup_location: cleanText(body.meetup_location, 160), meetup_notes: cleanText(body.meetup_notes, 400), ...followUp(body, {}), created_at: now, updated_at: now
  };
  const id = insertRow(db, 'reservations', row);
  setCat(db, row, { status: 'Reserved', price_php: toPhp(price) });
  logAudit(db, {
    ownerId, entityType: 'reservation', entityId: id, action: 'CREATE',
    afterObj: { cat_id: cat.id, buyer_name: buyer, agreed_price_php: toPhp(price), reservation_fee_php: toPhp(fee) }
  });
  if (body.log_initial_fee_paid && fee > 0) {
    addPayment(db, user, findReservation(db, ownerId, id), {
      payment_kind: 'Reservation Fee', amount_php: toPhp(fee), account_id: body.account_id, payment_method: body.payment_method,
      paid_date: reservedAt, notes: 'Initial reservation fee', verify_now: body.verify_initial_fee
    }, today);
  }
  return { reservation: reservationDetail(db, user, id, today) };
}

function followUp(body, r) {
  return {
    next_follow_up_date: body.next_follow_up_date !== undefined
      ? optionalDate(body.next_follow_up_date, 'next_follow_up_date', 'Choose a valid follow-up date.') : r.next_follow_up_date ?? null,
    follow_up_note: body.follow_up_note !== undefined ? cleanText(body.follow_up_note, 240) : r.follow_up_note ?? ''
  };
}

const EDIT_FIELDS = ['buyer_name', 'buyer_contact', 'agreed_price_php', 'reservation_fee_php', 'payment_plan', 'release_date', 'release_time',
  'meetup_location', 'meetup_notes', 'next_follow_up_date', 'follow_up_note'];

export function updateReservation(db, user, id, body, today) {
  const r = findReservation(db, user.id, id);
  if (r.status === 'Cancelled') STATUS_CONFLICT(r, 'it cannot be edited');
  checkVersion(r, body.expected_version);
  const text = (field, max) => (body[field] !== undefined ? cleanText(body[field], max) : r[field]);
  const price = body.agreed_price_php !== undefined ? money(body.agreed_price_php, 'agreed_price_php', 'Agreed price must be zero or positive.') : toCentavos(r.agreed_price_php);
  const logged = sum(activePayments(db, id), (p) => toCentavos(p.amount_php));
  if (price < logged) {
    failField('agreed_price_php', `Agreed price cannot be lower than already logged active payments (${formatCentavos(logged)}). Void excess payments first.`);
  }
  const fee = body.reservation_fee_php !== undefined
    ? money(body.reservation_fee_php, 'reservation_fee_php', 'Reservation fee must be between ₱0 and the agreed price.') : Math.min(toCentavos(r.reservation_fee_php), price);
  if (fee > price) failField('reservation_fee_php', 'Reservation fee must be between ₱0 and the agreed price.');

  let releaseDate = r.release_date;
  if (body.release_date !== undefined && (body.release_date || null) !== r.release_date) {
    releaseDate = body.release_date ? checkReleaseDate(user, r, body.release_date) : null;
    if (r.status === 'Completed' && releaseDate > today) failField('release_date', 'The handover already happened, so its date cannot be in the future.');
  }
  if (r.status === 'Completed' && !releaseDate) failField('release_date', 'Completed reservations require a valid release date.');

  const changes = {
    buyer_name: text('buyer_name', 100) || failField('buyer_name', 'Buyer name cannot be blank.'),
    buyer_contact: text('buyer_contact', 120),
    agreed_price_php: toPhp(price),
    reservation_fee_php: toPhp(fee),
    payment_plan: body.payment_plan !== undefined ? (body.payment_plan === 'Full' ? 'Full' : 'Installment') : r.payment_plan,
    release_date: releaseDate,
    release_time: text('release_time', 40),
    meetup_location: text('meetup_location', 160),
    meetup_notes: text('meetup_notes', 400),
    ...followUp(body, r)
  };
  touch(db, r, changes);
  if (price !== toCentavos(r.agreed_price_php)) setCat(db, r, { price_php: toPhp(price) });
  const only = (source) => Object.fromEntries(EDIT_FIELDS.filter((k) => changes[k] !== r[k]).map((k) => [k, source[k]]));
  logAudit(db, { ownerId: user.id, entityType: 'reservation', entityId: id, action: 'UPDATE', beforeObj: only(r), afterObj: only(changes), note: 'Owner edited reservation details' });
  return { reservation: reservationDetail(db, user, id, today) };
}

export function scheduleHandover(db, user, id, body, today) {
  const r = findReservation(db, user.id, id);
  if (r.status !== 'Confirmed') STATUS_CONFLICT(r, 'its handover cannot be scheduled');
  if (!body.release_date) failField('release_date', 'A valid release date (YYYY-MM-DD) is required when scheduling handover.');
  const { expected_version, release_date, release_time, meetup_location, meetup_notes } = body;
  return updateReservation(db, user, id, { expected_version, release_date, release_time, meetup_location, meetup_notes }, today);
}

/** The owner's own confirmations. Payment and age are worked out, so they cannot be ticked. */
export function updateChecklist(db, user, id, body, today) {
  const r = findReservation(db, user.id, id);
  if (r.status !== 'Confirmed') STATUS_CONFLICT(r, 'its handover checklist is closed');
  checkVersion(r, body.expected_version);
  const ticks = parseChecklist(r.checklist);
  const sent = body.checklist && typeof body.checklist === 'object' ? body.checklist : {};
  for (const [key, value] of Object.entries(sent)) {
    if (!CHECKLIST_KEYS.includes(key)) fail('Payment, age and release details are worked out from your records. They cannot be ticked.', 400, 'COMPUTED_ITEM');
    if (value) ticks[key] ||= nowIso(db);
    else delete ticks[key];
  }
  touch(db, r, { checklist: JSON.stringify(ticks) });
  logAudit(db, { ownerId: user.id, entityType: 'reservation', entityId: id, action: 'UPDATE', beforeObj: parseChecklist(r.checklist), afterObj: ticks, note: 'Handover checklist' });
  return { reservation: reservationDetail(db, user, id, today) };
}

// ---------- Payments ----------

/** Writes the one income entry a verified payment stands for, and links the two. */
function verify(db, r, payment) {
  const cents = toCentavos(payment.amount_php);
  const account = openAccount(db, r.owner_id, payment.account_id);
  const txId = createEntry(db, r.owner_id, {
    cents,
    catIds: [r.cat_id],
    labelIds: [],
    value: {
      tx_type: 'Income', amount_php: payment.amount_php, category: CATEGORY_OF[payment.payment_kind], payment_method: account.kind, account_id: account.id,
      payee: r.buyer_name, tx_date: payment.paid_date, tx_time: '', place: '',
      description: `${payment.payment_kind} for ${r.cat_name} (${r.buyer_name})`, grouping_mode: 'One Cat', group_id: null
    }
  }, { note: `Reservation payment ${payment.id}` });
  linkPayment(db, r, payment, { linked_transaction_id: txId });
  logAudit(db, {
    ownerId: r.owner_id, entityType: 'reservation_payment', entityId: payment.id, action: 'VERIFY_PAYMENT',
    afterObj: { reservation_id: r.id, amount_php: payment.amount_php, linked_transaction_id: txId }
  });
  return txId;
}

const linkPayment = (db, r, payment, changes) => updateVersioned(db, 'reservation_payments',
  { id: payment.id, ownerId: r.owner_id, version: payment.row_version }, { verified: 1, verified_at: nowIso(db), ...changes });

function insertPayment(db, r, { kind, cents, account, paidDate, notes }) {
  const { unallocated } = paymentTotals(r, activePayments(db, r.id));
  if (cents > unallocated) failField('amount_php', `Payment exceeds remaining balance (${formatCentavos(unallocated)} left).`);
  return insertRow(db, 'reservation_payments', {
    reservation_id: r.id, owner_id: r.owner_id, payment_kind: kind, amount_php: toPhp(cents), payment_method: account.kind, account_id: account.id,
    paid_date: paidDate, verified: 0, notes, created_at: nowIso(db)
  });
}

const parseKind = (raw, fallback) => {
  const kind = cleanText(raw, 32) || fallback;
  return VALID_PAYMENT_KINDS.includes(kind) ? kind : failField('payment_kind', 'Invalid payment kind.');
};

function addPayment(db, user, r, body, today) {
  const id = insertPayment(db, r, {
    kind: parseKind(body.payment_kind, 'Installment'),
    cents: positiveAmount(body.amount_php, 'amount_php', 'Payment amount must be strictly greater than zero, with at most two decimals.'),
    account: paymentAccount(db, user.id, body),
    paidDate: pastDate(body.paid_date, today, 'paid_date'),
    notes: cleanText(body.notes, 240)
  });
  const payment = findOwned(db, 'reservation_payments', user.id, id, 'payment');
  logAudit(db, {
    ownerId: user.id, entityType: 'reservation_payment', entityId: id, action: 'CREATE',
    afterObj: { reservation_id: r.id, amount_php: payment.amount_php, payment_kind: payment.payment_kind, account_id: payment.account_id, paid_date: payment.paid_date }
  });
  if (body.verify_now) verify(db, r, payment);
  return id;
}

export function logPayment(db, user, id, body, today) {
  const r = findReservation(db, user.id, id);
  if (r.status !== 'Confirmed') STATUS_CONFLICT(r, 'payments cannot be logged');
  checkVersion(r, body.expected_version);
  const paymentId = addPayment(db, user, r, body, today);
  touch(db, r);
  return { payment_id: paymentId, reservation: reservationDetail(db, user, id, today) };
}

/** Loads a payment for an action, comparing the versions of both the reservation and the payment. */
function paymentFor(db, user, id, paymentId, body, what) {
  const r = findReservation(db, user.id, id);
  const payment = db.prepare('SELECT * FROM reservation_payments WHERE id = ? AND reservation_id = ? AND owner_id = ?').get(paymentId, id, user.id)
    || fail('Payment entry not found.', 404);
  if (r.status !== 'Confirmed') STATUS_CONFLICT(r, what);
  if (payment.is_void === 1) fail('This payment is already voided.', 409, 'STATE_CONFLICT');
  return { r, payment, check: () => {
    checkVersion(r, body.expected_version);
    checkVersion(payment, body.expected_payment_version);
  } };
}

export function verifyPayment(db, user, id, paymentId, body, today) {
  const { r, payment, check } = paymentFor(db, user, id, paymentId, body, 'its payments cannot be verified');
  if (payment.verified === 1) fail('Payment is already verified.', 409, 'ALREADY_VERIFIED');
  check();
  const txId = verify(db, r, payment);
  touch(db, r);
  return { linked_transaction_id: txId, reservation: reservationDetail(db, user, id, today) };
}

export function voidPayment(db, user, id, paymentId, body, today) {
  const { r, payment, check } = paymentFor(db, user, id, paymentId, body, 'its payments cannot be voided');
  check();
  const reason = cleanText(body.reason, 200) || 'Voided by owner in Reservations';
  if (payment.linked_transaction_id) {
    const tx = findEntry(db, user.id, payment.linked_transaction_id);
    if (tx.is_void === 0) markVoid(db, tx, reason, 'Payment', `Voided together with reservation payment ${paymentId}`);
  }
  updateVersioned(db, 'reservation_payments', { id: paymentId, ownerId: user.id, version: payment.row_version }, { is_void: 1, void_reason: reason });
  touch(db, r);
  logAudit(db, {
    ownerId: user.id, entityType: 'reservation_payment', entityId: paymentId, action: 'VOID_PAYMENT',
    beforeObj: { amount_php: payment.amount_php, verified: payment.verified }, afterObj: { is_void: 1, void_reason: reason }
  });
  return { reservation: reservationDetail(db, user, id, today) };
}

// ---------- Matching income that is already recorded ----------

/** Why an entry cannot stand for this payment, or null when it can. */
function matchProblem(db, r, tx, { cents, accountId }) {
  const links = entryLinks(db, tx.id);
  if (links.payment_id || links.refund_id) return { message: 'That income is already linked to a reservation.', code: 'ALREADY_LINKED' };
  if (tx.is_void === 1) return { message: 'That entry is void.' };
  if (tx.tx_type !== 'Income') return { message: 'Only income can be matched to a buyer payment.' };
  if (tx.split_parent_id !== null || links.active_children > 0) return { message: 'A split entry cannot be matched.' };
  if (links.plan_id) return { message: 'That income came from a planned payment, so it cannot be matched.' };
  if (toCentavos(tx.amount_php) !== cents) return { message: 'The amounts are not the same.' };
  if (tx.account_id !== accountId) return { message: 'That income went to a different account.' };
  const cats = db.prepare('SELECT cat_id FROM transaction_allocations WHERE transaction_id = ?').all(tx.id).map((a) => a.cat_id);
  const unassigned = tx.grouping_mode === 'Unassigned' && cats.length === 0;
  if (!unassigned && !(cats.length === 1 && cats[0] === r.cat_id)) return { message: 'That income is already assigned to another cat.' };
  return null;
}

/** What the match is for: a pending payment, or an amount and account the owner just entered. */
function matchTarget(db, user, r, { paymentId, amount, accountId, method, date }, today) {
  if (paymentId) {
    const p = db.prepare('SELECT * FROM reservation_payments WHERE id = ? AND reservation_id = ? AND owner_id = ?').get(paymentId, r.id, user.id) || fail('Payment entry not found.', 404);
    if (p.is_void === 1 || p.verified === 1) fail('Only a pending payment can be matched.', 409, 'STATE_CONFLICT');
    return { cents: toCentavos(p.amount_php), accountId: p.account_id, date: p.paid_date };
  }
  const cents = parseCentavos(amount);
  if (!(cents > 0)) failField('amount_php', 'Enter the amount the buyer paid.');
  return { cents, accountId: paymentAccount(db, user.id, { account_id: accountId, payment_method: method }).id, date: isValidIsoDate(date) ? date : today };
}

/** Suggestions only. Nothing is linked until the owner confirms one. */
export function matchCandidates(db, user, id, query, today) {
  const r = findReservation(db, user.id, id);
  if (r.status !== 'Confirmed') STATUS_CONFLICT(r, 'payments cannot be matched');
  const target = matchTarget(db, user, r, {
    paymentId: positiveId(query.get('payment_id')), amount: query.get('amount_php'), accountId: query.get('account_id'), method: query.get('payment_method'), date: query.get('paid_date')
  }, today);
  const days = Number(query.get('days') ?? MATCH_WINDOW_DAYS);
  if (!Number.isInteger(days) || days < 0 || days > 366) fail('Look within 0 to 366 days.');
  const rows = db.prepare(`
    SELECT t.*, a.name AS account_name FROM transactions t JOIN accounts a ON a.id = t.account_id
    WHERE t.owner_id = ? AND t.is_void = 0 AND t.tx_type = 'Income' AND t.account_id = ? AND t.tx_date BETWEEN ? AND ?
    ORDER BY t.tx_date DESC, t.id DESC
  `).all(user.id, target.accountId, addDaysIso(target.date, -days), addDaysIso(target.date, days));
  const candidates = rows.filter((t) => matchProblem(db, r, t, target) === null).map((t) => ({
    id: t.id, row_version: t.row_version, amount_php: t.amount_php, account_name: t.account_name, tx_date: t.tx_date, category: t.category,
    payee: t.payee, description: t.description, source: entryLinks(db, t.id).source,
    cats: db.prepare('SELECT c.name FROM transaction_allocations a JOIN cats c ON c.id = a.cat_id WHERE a.transaction_id = ?').all(t.id).map((c) => c.name),
    days_apart: daysBetween(target.date, t.tx_date)
  })).sort((a, b) => Math.abs(a.days_apart) - Math.abs(b.days_apart));
  return {
    candidates: candidates.slice(0, 50), days,
    target: { amount_php: toPhp(target.cents), account_id: target.accountId, paid_date: target.date, buyer_name: r.buyer_name, cat_name: r.cat_name }
  };
}

/** Links a recorded income entry as this buyer payment. No new income is created. */
export function matchPayment(db, user, id, paymentId, body, today) {
  const r = findReservation(db, user.id, id);
  if (r.status !== 'Confirmed') STATUS_CONFLICT(r, 'payments cannot be matched');
  const tx = findEntry(db, user.id, positiveId(body.transaction_id));
  const target = matchTarget(db, user, r, { paymentId, amount: body.amount_php, accountId: body.account_id, method: body.payment_method }, today);
  const problem = matchProblem(db, r, tx, target);
  if (problem) fail(problem.message, 409, problem.code || 'NOT_A_MATCH');
  checkVersion(r, body.expected_version);
  checkVersion(tx, body.expected_transaction_version);

  const kind = parseKind(body.payment_kind, '');
  let pid = paymentId;
  if (pid) checkVersion(findOwned(db, 'reservation_payments', user.id, pid, 'payment'), body.expected_payment_version);
  else {
    const account = findOwned(db, 'accounts', user.id, tx.account_id, 'account');
    pid = insertPayment(db, r, { kind, cents: target.cents, account, paidDate: tx.tx_date, notes: cleanText(body.notes, 240) });
  }
  const { verified } = paymentTotals(r, activePayments(db, r.id));
  if (target.cents > toCentavos(r.agreed_price_php) - verified) failField('amount_php', 'This is more than what is left to pay.');

  const now = nowIso(db);
  const changes = { category: CATEGORY_OF[kind], grouping_mode: 'One Cat', group_id: null, updated_at: now };
  updateVersioned(db, 'transactions', { id: tx.id, ownerId: user.id, version: tx.row_version }, changes);
  writeAllocations(db, tx.id, target.cents, [r.cat_id]);
  const payment = findOwned(db, 'reservation_payments', user.id, pid, 'payment');
  linkPayment(db, r, payment, { linked_transaction_id: tx.id, payment_kind: kind, paid_date: tx.tx_date, payment_method: tx.payment_method, account_id: tx.account_id });
  touch(db, r);
  logAudit(db, { ownerId: user.id, entityType: 'transaction', entityId: tx.id, action: 'UPDATE', beforeObj: tx, afterObj: { ...tx, ...changes }, note: `Matched to reservation payment ${pid}` });
  logAudit(db, {
    ownerId: user.id, entityType: 'reservation_payment', entityId: pid, action: 'MATCH_PAYMENT',
    beforeObj: paymentId ? { payment_kind: payment.payment_kind, paid_date: payment.paid_date, verified: 0 } : null,
    afterObj: { reservation_id: r.id, linked_transaction_id: tx.id, payment_kind: kind, paid_date: tx.tx_date, amount_php: tx.amount_php, verified: 1 }
  });
  return { payment_id: pid, linked_transaction_id: tx.id, reservation: reservationDetail(db, user, id, today) };
}

// ---------- Closing ----------

export function completeHandover(db, user, id, body, today) {
  const r = findReservation(db, user.id, id);
  if (r.status !== 'Confirmed') STATUS_CONFLICT(r, 'its handover cannot be completed');
  checkVersion(r, body.expected_version);
  const date = given(body.release_date) ? body.release_date : r.release_date;
  if (!date) failField('release_date', 'A valid release date is required before completing handover.');
  checkReleaseDate(user, r, date);
  if (date > today) failField('release_date', 'Enter the day the handover actually happened, today or earlier.');
  const { remaining, pending } = paymentTotals(r, activePayments(db, id));
  touch(db, r, { status: 'Completed', release_date: date });
  setCat(db, r, { status: 'Rehomed' });
  logAudit(db, {
    ownerId: user.id, entityType: 'reservation', entityId: id, action: 'COMPLETE_HANDOVER',
    beforeObj: { status: 'Confirmed', release_date: r.release_date },
    afterObj: { status: 'Completed', cat_status: 'Rehomed', release_date: date, unpaid_php: toPhp(remaining), pending_php: toPhp(pending) }
  });
  return { reservation: reservationDetail(db, user, id, today) };
}

export function reopenReservation(db, user, id, body, today) {
  const r = findReservation(db, user.id, id);
  if (r.status !== 'Completed') fail('Only Completed handovers can be reopened.', 409, 'STATE_CONFLICT');
  if (db.prepare("SELECT 1 FROM reservations WHERE cat_id = ? AND status = 'Confirmed' AND id != ?").get(r.cat_id, id)) {
    fail('This kitten already has another active reservation.', 409, 'STATE_CONFLICT');
  }
  if (r.cat_archived) fail(`${r.cat_name} is archived. Bring the profile back first.`, 409, 'STATE_CONFLICT');
  checkVersion(r, body.expected_version);
  touch(db, r, { status: 'Confirmed' });
  setCat(db, r, { status: 'Reserved' });
  logAudit(db, {
    ownerId: user.id, entityType: 'reservation', entityId: id, action: 'REOPEN',
    beforeObj: { status: 'Completed', cat_status: r.cat_status }, afterObj: { status: 'Confirmed', cat_status: 'Reserved' }, note: 'Undo handover: reopened reservation'
  });
  return { reservation: reservationDetail(db, user, id, today) };
}

/** Pays back everything verified as one Refund expense and closes the reservation. Pending money is not refunded. */
export function refundCancel(db, user, id, body, today) {
  const r = findReservation(db, user.id, id);
  if (r.status !== 'Confirmed') STATUS_CONFLICT(r, 'it cannot be cancelled and refunded');
  checkVersion(r, body.expected_version);
  const reason = cleanText(body.reason, 240) || 'Owner cancelled and refunded reservation';
  const { verified, pending } = paymentTotals(r, activePayments(db, id));
  const now = nowIso(db);
  let txId = null;
  if (verified > 0) {
    const account = paymentAccount(db, user.id, body);
    const date = pastDate(body.refund_date, today, 'refund_date');
    txId = createEntry(db, user.id, {
      cents: verified,
      catIds: [r.cat_id],
      labelIds: [],
      value: {
        tx_type: 'Expense', amount_php: toPhp(verified), category: 'Refund', payment_method: account.kind, account_id: account.id, payee: r.buyer_name,
        tx_date: date, tx_time: '', place: '', description: `Reservation refund for ${r.cat_name} (${r.buyer_name})`, grouping_mode: 'One Cat', group_id: null
      }
    }, { note: `Refund for reservation ${id}` });
    insertRow(db, 'reservation_refunds', {
      owner_id: user.id, reservation_id: id, linked_transaction_id: txId, amount_centavos: verified, account_id: account.id, refund_date: date, reason, created_at: now
    });
  }
  touch(db, r, { status: 'Cancelled', cancelled_at: now, cancellation_reason: reason, refunded_amount_php: toPhp(verified) });
  setCat(db, r, { status: 'Available' });
  logAudit(db, {
    ownerId: user.id, entityType: 'reservation', entityId: id, action: 'REFUND_CANCEL',
    beforeObj: { status: 'Confirmed', cat_status: 'Reserved' },
    afterObj: { status: 'Cancelled', cat_status: 'Available', refunded_amount_php: toPhp(verified), refund_tx_id: txId, pending_not_refunded_php: toPhp(pending) },
    note: reason
  });
  return { refunded_amount_php: toPhp(verified), reservation: reservationDetail(db, user, id, today) };
}
