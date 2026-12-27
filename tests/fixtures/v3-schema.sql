CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    cattery_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL DEFAULT '',
    google_sub TEXT DEFAULT NULL,
    google_email TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL CHECK(role IN ('owner', 'superuser', 'visitor')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
    rehoming_min_days INTEGER NOT NULL DEFAULT 90,
    strict_rehoming_age INTEGER NOT NULL DEFAULT 0 CHECK(strict_rehoming_age IN (0, 1)),
    food_refill_days INTEGER NOT NULL DEFAULT 14,
    litter_refill_days INTEGER NOT NULL DEFAULT 14,
    pickup_area_note TEXT NOT NULL DEFAULT '',
    contact_messenger TEXT NOT NULL DEFAULT '',
    contact_phone TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
CREATE TABLE cats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cat_code TEXT UNIQUE NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    breed_name TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '',
    sex TEXT NOT NULL DEFAULT '' CHECK(sex IN ('', 'Male', 'Female')),
    birth_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Available' CHECK(status IN ('Available', 'Reserved', 'Rehomed', 'Adult')),
    mother_id INTEGER REFERENCES cats(id) ON DELETE SET NULL,
    father_id INTEGER REFERENCES cats(id) ON DELETE SET NULL,
    mother_label TEXT NOT NULL DEFAULT 'Unknown',
    father_label TEXT NOT NULL DEFAULT 'Unknown',
    pedigree_info TEXT NOT NULL DEFAULT '',
    personality TEXT NOT NULL DEFAULT '',
    vaccination_summary TEXT NOT NULL DEFAULT '',
    deworming_summary TEXT NOT NULL DEFAULT '',
    diet TEXT NOT NULL DEFAULT '',
    registration_papers TEXT NOT NULL DEFAULT '',
    medical_notes TEXT NOT NULL DEFAULT '',
    price_php REAL CHECK(price_php IS NULL OR price_php >= 0),
    unknown_fields TEXT NOT NULL DEFAULT '[]',
    photo_path TEXT DEFAULT NULL,
    placeholder_label TEXT NOT NULL,
    share_token TEXT DEFAULT NULL,
    share_enabled INTEGER NOT NULL DEFAULT 0 CHECK(share_enabled IN (0, 1)),
    shared_at TEXT DEFAULT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
CREATE TABLE cat_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_name TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
CREATE TABLE cat_group_members (
    group_id INTEGER NOT NULL REFERENCES cat_groups(id) ON DELETE CASCADE,
    cat_id INTEGER NOT NULL REFERENCES cats(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, cat_id)
  );
CREATE TABLE health_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cat_id INTEGER NOT NULL REFERENCES cats(id) ON DELETE CASCADE,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    log_type TEXT NOT NULL CHECK(log_type IN ('Vaccination', 'Deworming', 'Vet Checkup')),
    title TEXT NOT NULL,
    administered_date TEXT NOT NULL,
    next_due_date TEXT DEFAULT NULL,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
CREATE TABLE reservations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    cat_id INTEGER NOT NULL REFERENCES cats(id) ON DELETE RESTRICT,
    buyer_name TEXT NOT NULL,
    buyer_contact TEXT NOT NULL DEFAULT '',
    agreed_price_php REAL NOT NULL CHECK(agreed_price_php >= 0),
    reservation_fee_php REAL NOT NULL CHECK(reservation_fee_php >= 0),
    payment_plan TEXT NOT NULL DEFAULT 'Installment' CHECK(payment_plan IN ('Full', 'Installment')),
    status TEXT NOT NULL DEFAULT 'Confirmed' CHECK(status IN ('Confirmed', 'Completed', 'Cancelled')),
    reserved_at TEXT NOT NULL,
    release_date TEXT DEFAULT NULL,
    release_time TEXT NOT NULL DEFAULT '',
    meetup_location TEXT NOT NULL DEFAULT '',
    meetup_notes TEXT NOT NULL DEFAULT '',
    cancelled_at TEXT DEFAULT NULL,
    cancellation_reason TEXT NOT NULL DEFAULT '',
    refunded_amount_php REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
CREATE TABLE transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tx_type TEXT NOT NULL CHECK(tx_type IN ('Income', 'Expense')),
    amount_php REAL NOT NULL CHECK(amount_php > 0),
    category TEXT NOT NULL CHECK(category IN (
      'Reservation Fee', 'Full Payment', 'Installment', 'Other Income',
      'Food - Wet', 'Food - Dry', 'Food - Treats', 'Potty Litter',
      'Vet Care', 'Cleaning Supplies', 'Grooming Items',
      'Registration Papers', 'Buyer Freebies', 'Refund', 'Other Expense'
    )),
    payment_method TEXT NOT NULL CHECK(payment_method IN ('GCash', 'Bank Transfer', 'Cash')),
    account_id INTEGER REFERENCES accounts(id),
    planned_id INTEGER REFERENCES planned_payments(id) ON DELETE SET NULL,
    payee TEXT NOT NULL DEFAULT '',
    tx_date TEXT NOT NULL,
    tx_time TEXT NOT NULL DEFAULT '',
    place TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    grouping_mode TEXT NOT NULL DEFAULT 'Unassigned'
      CHECK(grouping_mode IN ('Unassigned', 'One Cat', 'Group of Cats', 'All Cats')),
    group_id INTEGER REFERENCES cat_groups(id) ON DELETE SET NULL,
    is_void INTEGER NOT NULL DEFAULT 0 CHECK(is_void IN (0, 1)),
    void_reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
CREATE TABLE reservation_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    payment_kind TEXT NOT NULL CHECK(payment_kind IN ('Reservation Fee', 'Installment', 'Full Balance')),
    amount_php REAL NOT NULL CHECK(amount_php > 0),
    payment_method TEXT NOT NULL CHECK(payment_method IN ('GCash', 'Bank Transfer', 'Cash')),
    paid_date TEXT NOT NULL,
    verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0, 1)),
    verified_at TEXT DEFAULT NULL,
    linked_transaction_id INTEGER UNIQUE REFERENCES transactions(id) ON DELETE SET NULL,
    is_void INTEGER NOT NULL DEFAULT 0 CHECK(is_void IN (0, 1)),
    void_reason TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
CREATE TABLE transaction_allocations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    cat_id INTEGER NOT NULL REFERENCES cats(id) ON DELETE CASCADE,
    allocated_amount_php REAL NOT NULL CHECK(allocated_amount_php >= 0),
    UNIQUE(transaction_id, cat_id)
  );
CREATE TABLE transaction_attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stored_name TEXT NOT NULL,
    original_name TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
CREATE TABLE saved_cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    share_token TEXT NOT NULL,
    cat_name TEXT NOT NULL,
    saved_at TEXT NOT NULL,
    UNIQUE(user_id, share_token)
  );
CREATE TABLE audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entity_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    action TEXT NOT NULL CHECK(action IN (
      'CREATE', 'UPDATE', 'VOID', 'DELETE',
      'REFUND_CANCEL', 'VERIFY_PAYMENT', 'VOID_PAYMENT', 'COMPLETE_HANDOVER'
    )),
    before_json TEXT DEFAULT NULL,
    after_json TEXT DEFAULT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
CREATE TABLE cattery_terms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    meetup_hours TEXT NOT NULL DEFAULT '',
    meetup_days TEXT NOT NULL DEFAULT '',
    service_areas TEXT NOT NULL DEFAULT '',
    delivery_fee_notes TEXT NOT NULL DEFAULT '',
    rescheduling_policy TEXT NOT NULL DEFAULT '',
    handover_checklist TEXT NOT NULL DEFAULT '',
    off_platform_contact TEXT NOT NULL DEFAULT '',
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL
  );
CREATE TABLE accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('GCash', 'Bank Transfer', 'Cash')),
    opening_php REAL NOT NULL DEFAULT 0,
    low_balance_php REAL DEFAULT NULL,
    is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)),
    is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0, 1)),
    created_at TEXT NOT NULL
  );
CREATE TABLE labels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL
  );
CREATE TABLE transaction_labels (
    transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (transaction_id, label_id)
  );
CREATE TABLE templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    entry TEXT NOT NULL
  );
CREATE TABLE planned_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    entry TEXT NOT NULL,
    frequency TEXT NOT NULL CHECK(frequency IN ('Once', 'Daily', 'Weekly', 'Monthly', 'Yearly')),
    every INTEGER NOT NULL DEFAULT 1 CHECK(every BETWEEN 1 AND 99),
    start_date TEXT NOT NULL,
    done_count INTEGER NOT NULL DEFAULT 0,
    end_date TEXT DEFAULT NULL,
    end_count INTEGER DEFAULT NULL,
    is_automatic INTEGER NOT NULL DEFAULT 0 CHECK(is_automatic IN (0, 1)),
    created_at TEXT NOT NULL
  );
CREATE TABLE budgets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    period TEXT NOT NULL CHECK(period IN ('Weekly', 'Monthly', 'Yearly', 'One-Time')),
    amount_php REAL NOT NULL CHECK(amount_php > 0),
    categories TEXT NOT NULL DEFAULT '[]',
    label_ids TEXT NOT NULL DEFAULT '[]',
    start_date TEXT DEFAULT NULL,
    end_date TEXT DEFAULT NULL,
    is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0, 1)),
    created_at TEXT NOT NULL
  );
CREATE TABLE goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    target_php REAL NOT NULL CHECK(target_php > 0),
    target_date TEXT DEFAULT NULL,
    status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active', 'Paused', 'Reached')),
    created_at TEXT NOT NULL
  );
CREATE TABLE goal_savings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    amount_php REAL NOT NULL,
    saved_date TEXT NOT NULL,
    is_start INTEGER NOT NULL DEFAULT 0
  );
CREATE TABLE debts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK(direction IN ('Lent', 'Borrowed')),
    person TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    debt_date TEXT NOT NULL,
    due_date TEXT DEFAULT NULL,
    status TEXT NOT NULL DEFAULT 'Open' CHECK(status IN ('Open', 'Paid', 'Forgiven')),
    created_at TEXT NOT NULL
  );
CREATE TABLE money_moves (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('Transfer', 'Debt')),
    amount_php REAL NOT NULL CHECK(amount_php > 0),
    from_account_id INTEGER REFERENCES accounts(id),
    to_account_id INTEGER REFERENCES accounts(id),
    debt_id INTEGER REFERENCES debts(id) ON DELETE CASCADE,
    debt_effect TEXT DEFAULT NULL CHECK(debt_effect IN ('Increase', 'Repay')),
    tx_date TEXT NOT NULL,
    tx_time TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
CREATE TRIGGER owner_default_accounts AFTER INSERT ON users WHEN NEW.role = 'owner'
  BEGIN 
  INSERT INTO accounts (owner_id, name, kind, is_default, created_at)
    VALUES (NEW.id, 'GCash', 'GCash', 1, NEW.created_at);

  INSERT INTO accounts (owner_id, name, kind, is_default, created_at)
    VALUES (NEW.id, 'Bank Transfer', 'Bank Transfer', 1, NEW.created_at);

  INSERT INTO accounts (owner_id, name, kind, is_default, created_at)
    VALUES (NEW.id, 'Cash', 'Cash', 1, NEW.created_at);
 END;
CREATE TRIGGER transaction_default_account AFTER INSERT ON transactions WHEN NEW.account_id IS NULL
  BEGIN
    UPDATE transactions SET account_id = (
      SELECT id FROM accounts WHERE owner_id = NEW.owner_id AND kind = NEW.payment_method AND is_default = 1
    ) WHERE id = NEW.id;
  END;
CREATE UNIQUE INDEX idx_users_google_role
    ON users(google_sub, role) WHERE google_sub IS NOT NULL;
CREATE UNIQUE INDEX idx_cats_owner_name_dob
    ON cats(owner_id, LOWER(name), birth_date);
CREATE UNIQUE INDEX idx_cats_share_token
    ON cats(share_token) WHERE share_token IS NOT NULL;
CREATE UNIQUE INDEX idx_one_active_res_per_cat
    ON reservations(cat_id) WHERE status = 'Confirmed';
CREATE UNIQUE INDEX idx_accounts_owner_name ON accounts(owner_id, LOWER(name));
CREATE UNIQUE INDEX idx_accounts_default ON accounts(owner_id, kind) WHERE is_default = 1;
CREATE UNIQUE INDEX idx_labels_owner_name ON labels(owner_id, LOWER(name));
PRAGMA user_version = 3;
