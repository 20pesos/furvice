import { dateIn, DEFAULT_TIME_ZONE, nowFor, nowIso } from '../clock.js';
import { sqlCentavos, toCentavos } from '../money.js';
import { dateNumber } from '../schedule.js';
import { addOccurrenceEvent, horizonFrom, materializeOccurrences } from '../services/occurrences.js';

// v3 -> v4. Everything is added next to the existing data; ids and amounts do not change.
// Four tables are rebuilt because SQLite cannot alter a constraint in place:
//  - audit_logs accepts the new actions
//  - transaction_allocations, money_moves and reservation_payments no longer lose rows when a
//    cat, a debt or a reservation is deleted

const VERSIONED = [
  'users', 'cats', 'cat_groups', 'health_logs', 'reservations', 'transactions', 'accounts', 'labels',
  'templates', 'planned_payments', 'budgets', 'goals', 'debts', 'cattery_terms'
];

const NEW_COLUMNS = {
  cats: ['is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0, 1))'],
  labels: ['is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0, 1))'],
  transactions: [
    'split_parent_id INTEGER DEFAULT NULL REFERENCES transactions(id)',
    // Why it is void: Manual, Payment, Split, SplitUndone or ImportUndo. Empty when active.
    "void_kind TEXT NOT NULL DEFAULT ''",
    'voided_at TEXT DEFAULT NULL'
  ],
  templates: ['position INTEGER NOT NULL DEFAULT 0'],
  planned_payments: [
    'is_paused INTEGER NOT NULL DEFAULT 0 CHECK(is_paused IN (0, 1))',
    'retired_at TEXT DEFAULT NULL',
    'updated_at TEXT DEFAULT NULL'
  ],
  budgets: [
    "purpose TEXT NOT NULL DEFAULT ''",
    "account_ids TEXT NOT NULL DEFAULT '[]'",
    'warn_at_75 INTEGER NOT NULL DEFAULT 0 CHECK(warn_at_75 IN (0, 1))'
  ],
  goals: ["note TEXT NOT NULL DEFAULT ''"],
  goal_savings: ["note TEXT NOT NULL DEFAULT ''"],
  debts: ['is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0, 1))', 'archived_at TEXT DEFAULT NULL'],
  reservations: [
    'next_follow_up_date TEXT DEFAULT NULL',
    "follow_up_note TEXT NOT NULL DEFAULT ''",
    // What the owner ticked themselves. Paid-in-full and age are always worked out instead.
    "checklist TEXT NOT NULL DEFAULT '{}'"
  ],
  transaction_attachments: [
    'slot_key TEXT DEFAULT NULL',
    'preview_name TEXT DEFAULT NULL',
    'width INTEGER DEFAULT NULL',
    'height INTEGER DEFAULT NULL'
  ],
  sessions: ['last_seen_at TEXT DEFAULT NULL', "device TEXT NOT NULL DEFAULT ''"]
};

const REBUILT = {
  audit_logs: `
    CREATE TABLE audit_logs_v4 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      action TEXT NOT NULL CHECK(action IN (
        'CREATE', 'UPDATE', 'VOID', 'DELETE', 'RESTORE', 'ARCHIVE', 'UNARCHIVE',
        'REFUND_CANCEL', 'VERIFY_PAYMENT', 'VOID_PAYMENT', 'MATCH_PAYMENT', 'COMPLETE_HANDOVER', 'REOPEN',
        'SPLIT', 'UNDO_SPLIT', 'RECORD', 'SKIP', 'POSTPONE', 'PAUSE', 'RESUME', 'RETIRE', 'IMPORT', 'UNDO_IMPORT', 'REVIEW', 'ADJUST'
      )),
      before_json TEXT DEFAULT NULL,
      after_json TEXT DEFAULT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );`,
  transaction_allocations: `
    CREATE TABLE transaction_allocations_v4 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      cat_id INTEGER NOT NULL REFERENCES cats(id) ON DELETE RESTRICT,
      allocated_amount_php REAL NOT NULL CHECK(allocated_amount_php >= 0),
      UNIQUE(transaction_id, cat_id)
    );`,
  money_moves: `
    CREATE TABLE money_moves_v4 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('Transfer', 'Debt')),
      amount_php REAL NOT NULL CHECK(amount_php > 0),
      from_account_id INTEGER REFERENCES accounts(id),
      to_account_id INTEGER REFERENCES accounts(id),
      debt_id INTEGER REFERENCES debts(id) ON DELETE RESTRICT,
      debt_effect TEXT DEFAULT NULL CHECK(debt_effect IN ('Increase', 'Repay')),
      tx_date TEXT NOT NULL,
      tx_time TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      is_void INTEGER NOT NULL DEFAULT 0 CHECK(is_void IN (0, 1)),
      void_reason TEXT NOT NULL DEFAULT '',
      voided_at TEXT DEFAULT NULL,
      updated_at TEXT DEFAULT NULL,
      row_version INTEGER NOT NULL DEFAULT 1
    );`,
  reservation_payments: `
    CREATE TABLE reservation_payments_v4 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE RESTRICT,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      payment_kind TEXT NOT NULL CHECK(payment_kind IN ('Reservation Fee', 'Installment', 'Full Balance')),
      amount_php REAL NOT NULL CHECK(amount_php > 0),
      payment_method TEXT NOT NULL CHECK(payment_method IN ('GCash', 'Bank Transfer', 'Cash')),
      paid_date TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0, 1)),
      verified_at TEXT DEFAULT NULL,
      linked_transaction_id INTEGER UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT,
      is_void INTEGER NOT NULL DEFAULT 0 CHECK(is_void IN (0, 1)),
      void_reason TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      account_id INTEGER REFERENCES accounts(id),
      row_version INTEGER NOT NULL DEFAULT 1
    );`
};

const NEW_TABLES = `
  -- One row per successful save. A repeated request gets the stored answer instead of a second save.
  CREATE TABLE operation_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    operation TEXT NOT NULL,
    operation_key TEXT NOT NULL,
    payload_fingerprint TEXT NOT NULL,
    response_status INTEGER NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(owner_id, operation, operation_key)
  );

  CREATE TABLE saved_views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    screen TEXT NOT NULL CHECK(screen IN ('ledger', 'cats', 'reservations')),
    name TEXT NOT NULL CHECK(LENGTH(name) BETWEEN 1 AND 80),
    normalized_name TEXT NOT NULL,
    filter_version INTEGER NOT NULL DEFAULT 1,
    filters_json TEXT NOT NULL DEFAULT '{}',
    sort_json TEXT NOT NULL DEFAULT '{}',
    position INTEGER NOT NULL DEFAULT 0,
    row_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    UNIQUE(owner_id, screen, normalized_name)
  );

  CREATE TABLE owner_preferences (
    owner_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    timezone TEXT NOT NULL DEFAULT '${DEFAULT_TIME_ZONE}',
    hide_amounts INTEGER NOT NULL DEFAULT 0 CHECK(hide_amounts IN (0, 1)),
    reminder_prefs TEXT NOT NULL DEFAULT '{}',
    last_account_id INTEGER DEFAULT NULL REFERENCES accounts(id) ON DELETE SET NULL,
    row_version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  -- How a built-in category looks. Its meaning and stored name never change.
  CREATE TABLE category_presentation (
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stable_category_key TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    icon_key TEXT NOT NULL DEFAULT '',
    approved_color TEXT NOT NULL DEFAULT '',
    row_version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(owner_id, stable_category_key)
  );

  CREATE TABLE reservation_refunds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reservation_id INTEGER NOT NULL UNIQUE REFERENCES reservations(id) ON DELETE RESTRICT,
    linked_transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT,
    amount_centavos INTEGER NOT NULL CHECK(amount_centavos > 0),
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
    refund_date TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  -- Each version of a plan's schedule. first_unhandled_ordinal is where it took over; next_ordinal is
  -- the first date that has no occurrence row yet.
  CREATE TABLE plan_schedule_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL REFERENCES planned_payments(id) ON DELETE RESTRICT,
    revision INTEGER NOT NULL,
    anchor_date TEXT NOT NULL,
    frequency TEXT NOT NULL CHECK(frequency IN ('Once', 'Daily', 'Weekly', 'Monthly', 'Yearly')),
    every INTEGER NOT NULL CHECK(every BETWEEN 1 AND 99),
    end_date TEXT DEFAULT NULL,
    end_count INTEGER DEFAULT NULL,
    first_unhandled_ordinal INTEGER NOT NULL DEFAULT 0,
    next_ordinal INTEGER NOT NULL DEFAULT 0,
    effective_from TEXT NOT NULL,
    created_at TEXT NOT NULL,
    retired_at TEXT DEFAULT NULL,
    UNIQUE(plan_id, revision)
  );

  CREATE TABLE planned_occurrences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id INTEGER NOT NULL REFERENCES planned_payments(id) ON DELETE RESTRICT,
    revision INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    original_due_date TEXT NOT NULL,
    effective_due_date TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'Pending' CHECK(state IN ('Pending', 'Recorded', 'Skipped', 'Cancelled')),
    transaction_id INTEGER DEFAULT NULL UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT,
    -- 1 = counted as handled before occurrences existed, with nothing to say whether it was paid
    is_legacy INTEGER NOT NULL DEFAULT 0 CHECK(is_legacy IN (0, 1)),
    last_error TEXT NOT NULL DEFAULT '',
    last_error_code TEXT NOT NULL DEFAULT '',
    handled_at TEXT DEFAULT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    row_version INTEGER NOT NULL DEFAULT 1,
    UNIQUE(plan_id, original_due_date)
  );

  CREATE TABLE occurrence_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id INTEGER NOT NULL REFERENCES planned_payments(id) ON DELETE RESTRICT,
    occurrence_id INTEGER DEFAULT NULL REFERENCES planned_occurrences(id) ON DELETE RESTRICT,
    event TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    transaction_id INTEGER DEFAULT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
    created_at TEXT NOT NULL
  );

  -- budgets.amount_php stays as the original limit. These two say what changed, and from when.
  CREATE TABLE budget_default_limits (
    budget_id INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
    effective_period_start TEXT NOT NULL,
    amount_centavos INTEGER NOT NULL CHECK(amount_centavos > 0),
    created_at TEXT NOT NULL,
    UNIQUE(budget_id, effective_period_start)
  );
  CREATE TABLE budget_period_overrides (
    budget_id INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
    period_start TEXT NOT NULL,
    amount_centavos INTEGER NOT NULL CHECK(amount_centavos > 0),
    created_at TEXT NOT NULL,
    UNIQUE(budget_id, period_start)
  );

  CREATE TABLE reminder_state (
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stable_key TEXT NOT NULL,
    snoozed_until TEXT DEFAULT NULL,
    read_at TEXT DEFAULT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(owner_id, stable_key)
  );

  CREATE TABLE import_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'Staged' CHECK(status IN ('Staged', 'Committed', 'Undone', 'Expired')),
    file_name TEXT NOT NULL DEFAULT '',
    file_bytes INTEGER NOT NULL DEFAULT 0,
    mapping_json TEXT NOT NULL DEFAULT '{}',
    operation_key TEXT DEFAULT NULL,
    created_at TEXT NOT NULL,
    committed_at TEXT DEFAULT NULL,
    undone_at TEXT DEFAULT NULL,
    row_version INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE import_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
    row_index INTEGER NOT NULL,
    raw_json TEXT NOT NULL DEFAULT '{}',
    normalized_payload TEXT DEFAULT NULL,
    validation_state TEXT NOT NULL CHECK(validation_state IN ('Valid', 'Invalid')),
    errors_json TEXT NOT NULL DEFAULT '[]',
    warnings_json TEXT NOT NULL DEFAULT '[]',
    duplicate_json TEXT NOT NULL DEFAULT '[]',
    decision TEXT NOT NULL DEFAULT 'Import' CHECK(decision IN ('Import', 'Skip')),
    decision_reason TEXT NOT NULL DEFAULT '',
    transaction_id INTEGER DEFAULT NULL UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT,
    created_version INTEGER DEFAULT NULL,
    UNIQUE(batch_id, row_index)
  );

  -- Old records an upgrade could not settle by itself. The owner looks at them and marks them reviewed.
  CREATE TABLE review_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL,
    resolved_at TEXT DEFAULT NULL,
    row_version INTEGER NOT NULL DEFAULT 1,
    UNIQUE(owner_id, kind, entity_type, entity_id)
  );

  CREATE TABLE worker_status (
    name TEXT PRIMARY KEY,
    interval_seconds INTEGER NOT NULL,
    last_started_at TEXT DEFAULT NULL,
    last_success_at TEXT DEFAULT NULL,
    last_error TEXT NOT NULL DEFAULT ''
  );
`;

const INDEXES = `
  CREATE INDEX idx_transactions_owner_date ON transactions(owner_id, tx_date, id);
  CREATE INDEX idx_transactions_owner_account ON transactions(owner_id, account_id, tx_date);
  CREATE INDEX idx_transactions_split ON transactions(split_parent_id) WHERE split_parent_id IS NOT NULL;
  CREATE INDEX idx_transactions_group ON transactions(owner_id, group_id) WHERE group_id IS NOT NULL;
  CREATE INDEX idx_transactions_planned ON transactions(planned_id) WHERE planned_id IS NOT NULL;
  CREATE INDEX idx_allocations_cat ON transaction_allocations(cat_id, transaction_id);
  CREATE INDEX idx_transaction_labels_label ON transaction_labels(label_id, transaction_id);
  CREATE INDEX idx_attachments_transaction ON transaction_attachments(transaction_id);
  CREATE UNIQUE INDEX idx_attachments_slot ON transaction_attachments(owner_id, slot_key) WHERE slot_key IS NOT NULL;
  CREATE INDEX idx_moves_owner_date ON money_moves(owner_id, tx_date, id);
  CREATE INDEX idx_moves_debt ON money_moves(debt_id) WHERE debt_id IS NOT NULL;
  CREATE INDEX idx_reservations_owner_status ON reservations(owner_id, status);
  CREATE INDEX idx_reservations_cat ON reservations(cat_id);
  CREATE INDEX idx_payments_reservation ON reservation_payments(reservation_id);
  CREATE INDEX idx_health_owner_due ON health_logs(owner_id, next_due_date);
  CREATE INDEX idx_health_cat ON health_logs(cat_id);
  CREATE INDEX idx_groups_owner ON cat_groups(owner_id);
  CREATE INDEX idx_group_members_cat ON cat_group_members(cat_id);
  CREATE INDEX idx_occurrences_due ON planned_occurrences(owner_id, state, effective_due_date);
  CREATE INDEX idx_audit_owner ON audit_logs(owner_id, id);
  CREATE INDEX idx_audit_entity ON audit_logs(owner_id, entity_type, entity_id);
  CREATE INDEX idx_import_batches_owner ON import_batches(owner_id, id);
`;

function rebuild(db, table) {
  db.exec(REBUILT[table]);
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name).join(', ');
  const kept = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(table);
  db.exec(`
    INSERT INTO ${table}_v4 (${cols}) SELECT ${cols} FROM ${table} ORDER BY id;
    DROP TABLE ${table};
    ALTER TABLE ${table}_v4 RENAME TO ${table};
  `);
  // Keep the counter, so an id that was used and removed is never handed out again
  if (kept) {
    db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(table);
    db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(table, kept.seq);
  }
}

/** What must be exactly the same before and after: row counts, and per-owner money in centavos. */
export function totalsSnapshot(db) {
  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  const rows = (sql) => db.prepare(sql).all().map((r) => ({ ...r }));
  return {
    counts: Object.fromEntries([
      'users', 'cats', 'cat_groups', 'cat_group_members', 'health_logs', 'reservations', 'reservation_payments', 'transactions',
      'transaction_allocations', 'transaction_labels', 'transaction_attachments', 'accounts', 'labels', 'templates',
      'planned_payments', 'budgets', 'goals', 'goal_savings', 'debts', 'money_moves', 'audit_logs', 'saved_cards'
    ].map((t) => [t, count(t)])),
    entries: rows(`SELECT owner_id, account_id, tx_type, is_void, COUNT(*) AS n, SUM(${sqlCentavos('amount_php')}) AS cents
      FROM transactions GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4`),
    allocations: rows(`SELECT cat_id, COUNT(*) AS n, SUM(${sqlCentavos('allocated_amount_php')}) AS cents
      FROM transaction_allocations GROUP BY 1 ORDER BY 1`),
    moves: rows(`SELECT owner_id, from_account_id, to_account_id, debt_id, debt_effect, COUNT(*) AS n, SUM(${sqlCentavos('amount_php')}) AS cents
      FROM money_moves GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3, 4, 5`),
    openings: rows(`SELECT id, ${sqlCentavos('opening_php')} AS cents FROM accounts ORDER BY id`),
    payments: rows(`SELECT reservation_id, verified, is_void, COUNT(*) AS n, SUM(${sqlCentavos('amount_php')}) AS cents
      FROM reservation_payments GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`)
  };
}

function addReview(db, ownerId, kind, entityType, entityId, message) {
  db.prepare(`
    INSERT INTO review_items (owner_id, kind, entity_type, entity_id, message, created_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT DO NOTHING
  `).run(ownerId, kind, entityType, entityId, message, nowIso(db));
}

/** Payments remember their account: the linked entry's, else the default for the payment method. */
function backfillPaymentAccounts(db) {
  db.exec(`
    UPDATE reservation_payments SET account_id = COALESCE(
      (SELECT t.account_id FROM transactions t WHERE t.id = reservation_payments.linked_transaction_id AND t.owner_id = reservation_payments.owner_id),
      (SELECT a.id FROM accounts a WHERE a.owner_id = reservation_payments.owner_id AND a.kind = reservation_payments.payment_method AND a.is_default = 1)
    ) WHERE account_id IS NULL;
  `);
}

/**
 * Links a cancellation to its refund entry, only when the audit log names that entry and the entry
 * agrees on owner, type, category and amount. Anything else is left alone and listed for review.
 */
function backfillRefundLinks(db) {
  const cancelled = db.prepare(`
    SELECT r.* FROM reservations r
    WHERE r.status = 'Cancelled' AND r.refunded_amount_php > 0
      AND NOT EXISTS (SELECT 1 FROM reservation_refunds f WHERE f.reservation_id = r.id)
  `).all();
  for (const r of cancelled) {
    const logs = db.prepare(`
      SELECT after_json FROM audit_logs WHERE owner_id = ? AND entity_type = 'reservation' AND entity_id = ? AND action = 'REFUND_CANCEL'
    `).all(r.owner_id, r.id);
    const ids = [...new Set(logs.map((l) => {
      try {
        return JSON.parse(l.after_json).refund_tx_id;
      } catch {
        return null;
      }
    }).filter(Number.isInteger))];
    const tx = ids.length === 1 ? db.prepare('SELECT * FROM transactions WHERE id = ?').get(ids[0]) : null;
    const matches = tx && tx.owner_id === r.owner_id && tx.tx_type === 'Expense' && tx.category === 'Refund' && tx.is_void === 0
      && toCentavos(tx.amount_php) === toCentavos(r.refunded_amount_php)
      && !db.prepare('SELECT 1 FROM reservation_refunds WHERE linked_transaction_id = ?').get(tx.id)
      && !db.prepare('SELECT 1 FROM reservation_payments WHERE linked_transaction_id = ?').get(tx.id);
    if (!matches) {
      addReview(db, r.owner_id, 'refund-link', 'reservation', r.id,
        `The refund for ${r.buyer_name}'s cancelled reservation could not be matched to one entry. Your totals are unchanged. Check the Refund entries in your ledger.`);
      continue;
    }
    db.prepare(`
      INSERT INTO reservation_refunds (owner_id, reservation_id, linked_transaction_id, amount_centavos, account_id, refund_date, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(r.owner_id, r.id, tx.id, toCentavos(tx.amount_php), tx.account_id, tx.tx_date, r.cancellation_reason, tx.created_at);
  }
}

/**
 * Gives every plan its first schedule revision. Counting continues from the original start date and
 * the number already handled, so month-end dates do not drift and nothing is recorded twice.
 */
function backfillPlans(db, today) {
  const plans = db.prepare(`
    SELECT p.* FROM planned_payments p WHERE NOT EXISTS (SELECT 1 FROM plan_schedule_revisions s WHERE s.plan_id = p.id)
  `).all();
  const now = nowIso(db);
  for (const plan of plans) {
    db.prepare(`
      INSERT INTO plan_schedule_revisions (plan_id, revision, anchor_date, frequency, every, end_date, end_count,
        first_unhandled_ordinal, next_ordinal, effective_from, created_at)
      VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(plan.id, plan.start_date, plan.frequency, plan.every, plan.end_date, plan.end_count,
      plan.done_count, plan.done_count, dateNumber(plan, plan.done_count) || plan.start_date, now);

    const onDate = db.prepare('SELECT id FROM transactions WHERE planned_id = ? AND owner_id = ? AND tx_date = ?');
    const add = db.prepare(`
      INSERT INTO planned_occurrences (owner_id, plan_id, revision, ordinal, original_due_date, effective_due_date, state,
        transaction_id, is_legacy, handled_at, created_at, updated_at)
      VALUES (?, ?, 1, ?, ?, ?, 'Recorded', ?, ?, ?, ?, ?)
    `);
    let matched = 0;
    for (let n = 0; n < plan.done_count; n++) {
      const due = dateNumber(plan, n);
      if (!due) break;
      // Only an entry dated exactly on the due date, and the only one there, is certainly this payment
      const found = onDate.all(plan.id, plan.owner_id, due);
      const txId = found.length === 1 ? found[0].id : null;
      if (txId) matched += 1;
      add.run(plan.owner_id, plan.id, n, due, due, txId, txId ? 0 : 1, now, now, now);
    }
    if (plan.done_count > 0) {
      addOccurrenceEvent(db, { owner_id: plan.owner_id, plan_id: plan.id }, 'Upgraded', {
        handled_before: plan.done_count, matched_to_entries: matched, note: 'Dates without an entry were handled in an earlier version.'
      });
    }
    materializeOccurrences(db, plan, horizonFrom(today));
  }
}

/** Old values that do not fit today's rules stay as they are, and are pointed out once. */
function flagAnomalies(db) {
  for (const t of db.prepare(`
    SELECT id, owner_id FROM transactions WHERE ABS(amount_php * 100 - ROUND(amount_php * 100)) > 0.0001
  `).all()) {
    addReview(db, t.owner_id, 'amount-precision', 'transaction', t.id, 'This entry has an amount with more than two decimals. It is counted to the nearest centavo.');
  }
  for (const t of db.prepare(`
    SELECT t.id, t.owner_id FROM transactions t JOIN transaction_allocations a ON a.transaction_id = t.id
    GROUP BY t.id HAVING SUM(${sqlCentavos('a.allocated_amount_php')}) != ${sqlCentavos('t.amount_php')}
  `).all()) {
    addReview(db, t.owner_id, 'share-total', 'transaction', t.id, 'The cat shares of this expense do not add up to its amount. The difference is shown as Unassigned.');
  }
  for (const m of db.prepare(`
    SELECT DISTINCT d.id, d.owner_id, d.person FROM money_moves m JOIN debts d ON d.id = m.debt_id WHERE m.tx_date < d.debt_date
  `).all()) {
    addReview(db, m.owner_id, 'loan-date', 'debt', m.id, `The loan with ${m.person} has a movement dated before the loan started. It still counts in your balances.`);
  }
}

/** Fills in what v4 needs to know about older rows. Safe to run again: finished rows are skipped. */
export function backfill(db) {
  backfillPaymentAccounts(db);
  backfillRefundLinks(db);
  backfillPlans(db, dateIn(DEFAULT_TIME_ZONE, nowFor(db)));
  flagAnomalies(db);
}

/** Runs inside one database transaction, with foreign keys off for the table swaps. */
export function migrateToV4(db, inTransaction) {
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    inTransaction(db, () => {
      const before = totalsSnapshot(db);
      for (const table of VERSIONED) db.exec(`ALTER TABLE ${table} ADD COLUMN row_version INTEGER NOT NULL DEFAULT 1;`);
      for (const [table, columns] of Object.entries(NEW_COLUMNS)) {
        for (const column of columns) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column};`);
      }
      for (const table of Object.keys(REBUILT)) rebuild(db, table);
      db.exec(NEW_TABLES);
      db.exec(INDEXES);
      db.exec("UPDATE transactions SET void_kind = 'Manual', voided_at = updated_at WHERE is_void = 1;");
      db.exec(`
        UPDATE transactions SET void_kind = 'Payment'
        WHERE is_void = 1 AND id IN (SELECT linked_transaction_id FROM reservation_payments WHERE linked_transaction_id IS NOT NULL);
        UPDATE templates SET position = (SELECT COUNT(*) FROM templates o
          WHERE o.owner_id = templates.owner_id AND (LOWER(o.name) < LOWER(templates.name) OR (LOWER(o.name) = LOWER(templates.name) AND o.id < templates.id)));
      `);
      backfill(db);

      const after = totalsSnapshot(db);
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        throw new Error('Database upgrade stopped: the totals before and after do not match. Nothing was changed.');
      }
      const broken = db.prepare('PRAGMA foreign_key_check').all();
      if (broken.length > 0) throw new Error(`Database upgrade stopped: ${broken.length} broken reference(s) found. Nothing was changed.`);
      const health = db.prepare('PRAGMA integrity_check').get().integrity_check;
      if (health !== 'ok') throw new Error(`Database upgrade stopped: ${health}. Nothing was changed.`);
      db.exec('PRAGMA user_version = 4;');
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}
