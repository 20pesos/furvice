# Furvice

Furvice keeps a cattery's cats, reservations, reminders and finances in one place. Each cattery sees only its own records. Buyers open a shared cat card from a link, and can sign in as a visitor to keep the cards they like.

## Start

Requires Node.js 22 or newer. There is nothing to install.

```bash
npm start
```

Open `http://127.0.0.1:3000`. The first start creates `data/furvice.db` with demo data: about ten months of a working cattery, dated back from that day. All names, contacts and shops in it are made up, and cats show a photo placeholder until you add a photo.

To start the demo over, stop the server, move `data/furvice.db*` somewhere safe, and start it again.

If `data/furvice.db` comes from an older version, the first start upgrades it and saves a copy of the old file next to it (`furvice.db.before-v3-<time>.bak`).

## Google sign-in

The Google buttons need credentials from your own Google Cloud project:

1. Create an OAuth client ID of type "Web application" at <https://console.cloud.google.com/apis/credentials>.
2. Add the redirect URI `http://127.0.0.1:3000/api/auth/google/callback`, or the same path on your own address.
3. Copy `.env.example` to `.env`, fill in the client ID and secret, and restart.

A new Google account gets its own empty cattery. To use Google with an existing cattery, sign in with the password first, then choose Link Google Account in Reminders & Settings.

## Accounts

| Role | Username | Password | Can use |
|---|---|---|---|
| Owner | `hannah` | `hannya2026` | Her own cats, groups, reservations, reminders and finances |
| Owner | `claire` | `hannya2026` | The same, for a separate cattery home |
| Admin | `admin` | `admin2026` | Creating accounts and editing terms; no access to owners' records |
| Visitor | `visitor` | `visitor2026` | Saved cat cards only |

These are demo accounts. Change them before putting the site online.

People stay signed in until they choose Log Out.

## Tests

```bash
npm test
```

The tests use temporary databases and a stand-in for Google, so they never touch `data/` or the network.

## Layout

- `server.js` starts the server and connects the routes.
- `src/` holds the database, sign-in and API routes. `src/db.js` contains the schema and the upgrade, and `src/demo.js` the demo data.
- `public/` holds the site. Pages are in `public/views/`; shared pop-ups, charts and the keypad calculator sit beside them.
- `DESIGN.md` has the visual rules.

## Finance tools

Everything is under Finances, for every owner, with no limits on how many you add.

- **Accounts**: opening balances, transfers, low-balance warnings, and correcting a balance. GCash, Bank Transfer and Cash always exist, because reservations use them.
- **Budgets**: weekly, monthly, yearly or one-time, by category or label. The forecast adds planned payments still to come and your usual daily spending over the last 90 days.
- **Planned**: payments that repeat. Automatic ones are recorded the next time you open Finances or Reminders on or after the due date, under the date they were due.
- **Goals**: notes on what you set aside. They do not move money.
- **Debts**: money lent and borrowed.
- **Reports**: cash flow against the period before, balance over time, and the next 30 days.
- **Transaction History**: search, filters, and CSV export and import.

Transfers and loans change account balances but never count as income, expenses or profit.

## How expenses are grouped

An expense is Unassigned, or belongs to One Cat, a Group of Cats or All Cats. All Cats means every cat still with you; rehomed cats are left out. Shared expenses are split evenly to the centavo, so the By Cat and By Category charts always add up to the same total. Changing a group or rehoming a cat later does not change expenses already recorded.
