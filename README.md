# Furvice

Furvice keeps a cattery's cats, reservations, reminders and finances in one place. Each cattery sees only its own records. Buyers open a shared cat card from a link, and can sign in as a visitor to keep the cards they like.

## Try it

Requires Node.js 22.16 or newer (`.nvmrc` names the version it is tested with).

```bash
npm install
```

```bash
npm run demo
```

Open `http://127.0.0.1:3000`. Demo mode keeps its own file, `data/demo.db`, and fills it on the first start with about ten months of a working cattery. All names, contacts and shops are made up. To start over, stop the server and delete `data/demo.db*`.

| Role | Username | Password | Can use |
|---|---|---|---|
| Owner | `hannah` | `hannya2026` | Their own cats, groups, reservations, reminders and finances |
| Owner | `claire` | `hannya2026` | The same, for a separate cattery |
| Admin | `admin` | `admin2026` | Creating accounts and editing terms; no access to owners' records |
| Visitor | `visitor` | `visitor2026` | Saved cat cards only |

These accounts exist only in demo mode, which refuses to run with `NODE_ENV=production`.

## Use it for real

A normal start never adds demo data. Add the first administrator, then start:

```bash
npm run create-admin -- keeper
```

```bash
npm start
```

The administrator's password is typed, or read from `FURVICE_ADMIN_PASSWORD`. Sign in as the administrator to add cattery accounts. Everyone can change their own password after signing in. An existing `data/furvice.db` keeps working and is upgraded on the first start, after a copy of it is saved next to it.

**[docs/operations.md](docs/operations.md)** covers putting it online, backups, restoring, going back a version, automatic entries and measured speed. **[docs/version-5.md](docs/version-5.md)** and **[docs/version-4.md](docs/version-4.md)** list what changed in each version and which rules now work differently.

### Google sign-in

The Google buttons need credentials from your own Google Cloud project:

1. Create an OAuth client ID of type "Web application" at <https://console.cloud.google.com/apis/credentials>.
2. Add the redirect URI `http://127.0.0.1:3000/api/auth/google/callback`, or the same path on your own address.
3. Copy `.env.example` to `.env`, fill in the client ID and secret, and restart.

A new Google account gets its own empty cattery. To use Google with an existing cattery, sign in with the password first, then choose Link Google Account in Settings, Sign-In.

## What it does

- **Overview**: the money you have, on one account or all of them, where it went in the last 30 days, 7 days or day, and a calendar of this week with what is due.
- **Transaction History**: opens over the page you are on. Every entry, transfer and loan movement by day, with filters, saved views, labels, changes to several entries at once, and CSV export and import. An import is previewed first and can be undone.
- **Entries**: a keypad, templates, receipts, and a preview of each cat's share before saving. One expense can be split over several categories.
- **Accounts**: wallets with a name you choose, each with its own records. Switch below the total; what you see and record then belongs to that account. Transfers, statements and corrections too.
- **Reservations**: payments, matching a payment to income that is already recorded, a handover checklist, follow-up dates, refunds, and undoing a handover.
- **Cats**: profile, care, costs and the shared card on one page for each cat.
- **Calendars**: planned payments, care, handovers, follow-ups, loans and goals by day, in Planned, Reminders and Reservations.
- **Planned**: payments that repeat. Record, skip or postpone one date without changing the rest.
- **Budgets, Goals, Debts, Reports**: spending limits with a forecast, notes on savings, money lent and borrowed, and comparisons between periods.

Furvice only records. It does not move money, connect to a bank or read your messages.

### How money is counted

- Transfers and loans change account balances but never count as income, expenses or profit.
- A buyer payment becomes income when it is verified, once.
- An expense is Unassigned, or belongs to One Cat, a Group of Cats or All Cats. All Cats means every cat still with you. Shares are exact to the centavo and stay as saved when a group changes or a cat goes home.
- Voided records stay in the history and count toward nothing.
- Dates follow the cattery's time zone, Asia/Manila unless you change it.

## Tests

```bash
npm test
```

The tests use temporary databases and a stand-in for Google, so they never touch `data/` or the network. `tests/acceptance.test.js` follows the numbered scenarios of the version 4 brief.

## Layout

- `server.js` starts the server and connects the routes.
- `src/routes/` checks who is asking; `src/services/` holds the rules and the saving; `src/migrations/` the database upgrades.
- `public/` holds the site, without a build step. Pages are in `public/views/`.
- `scripts/` holds the commands for whoever runs the server.
- `DESIGN.md` has the visual rules.
