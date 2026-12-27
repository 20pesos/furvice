// Version 5: an account is simply a named place for money, not a payment method.
//
// The `kind`, `payment_method` and per-kind `is_default` columns stay, because older records and
// older API clients use them, but nothing on screen depends on them any more.

export const FIRST_ACCOUNT = 'Main Account';

const TRIGGERS = `
  DROP TRIGGER IF EXISTS owner_default_accounts;
  DROP TRIGGER IF EXISTS transaction_default_account;

  CREATE TRIGGER owner_first_account AFTER INSERT ON users WHEN NEW.role = 'owner'
  BEGIN
    INSERT INTO accounts (owner_id, name, kind, is_default, created_at) VALUES (NEW.id, '${FIRST_ACCOUNT}', 'Cash', 1, NEW.created_at);
  END;

  CREATE TRIGGER transaction_default_account AFTER INSERT ON transactions WHEN NEW.account_id IS NULL
  BEGIN
    UPDATE transactions SET account_id = (
      SELECT id FROM accounts WHERE owner_id = NEW.owner_id
      ORDER BY is_archived, (is_default = 1 AND kind = NEW.payment_method) DESC, is_default DESC, id LIMIT 1
    ) WHERE id = NEW.id;
  END;
`;

/** Adds the account an owner is looking at. No account, entry or balance is changed. */
export function migrateToV5(db, inTransaction) {
  inTransaction(db, () => {
    db.exec(TRIGGERS);
    // Empty means all accounts together, which is what everyone saw before
    db.exec('ALTER TABLE owner_preferences ADD COLUMN current_account_id INTEGER DEFAULT NULL REFERENCES accounts(id) ON DELETE SET NULL;');
    db.exec('PRAGMA user_version = 5;');
  });
}
