import { fail } from '../errors.js';

// Where an entry came from is worked out from the records that point at it, never from its text
// and never from what a client sends.

/** Joins that find what an entry (alias t) is linked to. */
export const SOURCE_JOINS = `
  LEFT JOIN reservation_payments rp ON rp.linked_transaction_id = t.id
  LEFT JOIN reservation_refunds rf ON rf.linked_transaction_id = t.id
  LEFT JOIN planned_occurrences po ON po.transaction_id = t.id
  LEFT JOIN import_rows ir ON ir.transaction_id = COALESCE(t.split_parent_id, t.id)
`;

export const SOURCE_CASE = `
  CASE WHEN rp.id IS NOT NULL THEN 'Reservation Payment'
       WHEN rf.id IS NOT NULL THEN 'Reservation Refund'
       WHEN po.id IS NOT NULL OR t.planned_id IS NOT NULL THEN 'Planned'
       WHEN ir.id IS NOT NULL THEN 'Imported'
       ELSE 'Manual' END
`;

export const SOURCES = ['Manual', 'Imported', 'Planned', 'Reservation Payment', 'Reservation Refund', 'Transfer', 'Loan'];

/** Everything an entry is linked to. */
export function entryLinks(db, txId) {
  return db.prepare(`
    SELECT ${SOURCE_CASE} AS source,
      rp.id AS payment_id, COALESCE(rp.reservation_id, rf.reservation_id) AS reservation_id, rf.id AS refund_id,
      po.id AS occurrence_id, COALESCE(po.plan_id, t.planned_id) AS plan_id,
      ir.batch_id AS import_batch_id, ir.row_index AS import_row,
      (SELECT COUNT(*) FROM transactions c WHERE c.split_parent_id = t.id AND c.is_void = 0) AS active_children
    FROM transactions t ${SOURCE_JOINS} WHERE t.id = ?
  `).get(txId);
}

/** What the owner may do with an entry here. Reservation money is only changed in Reservations. */
export function entryCapabilities(tx, links) {
  const business = Boolean(links.payment_id || links.refund_id);
  const child = tx.split_parent_id !== null;
  const container = tx.void_kind === 'Split';
  const active = tx.is_void === 0;
  const manual = links.source === 'Manual' || links.source === 'Imported';
  return {
    edit: active && !business,
    void: active && !business && !child,
    restore: !active && !business && !child && !container && links.active_children === 0,
    split: active && manual && !child && tx.tx_type === 'Expense',
    undo_split: container,
    clone: manual && !child && !container,
    label: active && !business,
    bulk_void: active && manual && !child
  };
}

const MESSAGES = {
  payment: 'This income belongs to a reservation payment. Change or void the payment in Reservations.',
  refund: 'This refund belongs to a cancelled reservation, so it cannot be changed in Finances.',
  child: 'This is one line of a split expense. Edit the line, or undo the whole split.',
  container: 'This expense was replaced by a split. Undo the split to bring it back.'
};

/** Stops a general Finances action on an entry that something else is responsible for. */
export function assertNotBusinessLinked(links) {
  if (links.payment_id) fail(MESSAGES.payment, 409, 'SOURCE_PROTECTED');
  if (links.refund_id) fail(MESSAGES.refund, 409, 'SOURCE_PROTECTED');
}

export function assertNotInSplit(tx, links) {
  if (tx.split_parent_id !== null) fail(MESSAGES.child, 409, 'SOURCE_PROTECTED');
  if (tx.void_kind === 'Split' || links.active_children > 0) fail(MESSAGES.container, 409, 'SOURCE_PROTECTED');
}
