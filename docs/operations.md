# Running Furvice

For the person who runs the server. Owners do not need this page.

## Putting it online

Furvice is one Node process with one SQLite database and one folder of uploads. Run exactly one copy of the server. Two copies with their own databases under one address would each hold half of the records.

Both the database and the uploads folder must be on storage that survives a restart and a new release. On hosting where the disk is wiped, records are lost.

Set these before starting. With `NODE_ENV=production`, Furvice stops with a reason when one is missing or wrong, instead of beginning with an empty database.

| Setting | Meaning |
|---|---|
| `NODE_ENV=production` | Turns on these checks and secure cookies |
| `FURVICE_DB` | The database file |
| `FURVICE_UPLOADS` | The folder for photos and receipts; it must exist |
| `PUBLIC_BASE_URL` | The `https://` address people open, without a path |
| `HOST`, `PORT` | Where to listen; `127.0.0.1` and `3000` when left out |
| `TRUST_PROXY=1` | Only behind your own proxy, which must set `X-Forwarded-For`. Sign-in limits use the address it reports |

HTTPS comes from a proxy in front, such as Caddy or nginx. Furvice itself speaks plain HTTP on the local address.

For a new installation, make the database once with the first administrator. `--init` confirms that a new, empty database is what you want:

```bash
npm run create-admin -- keeper --init
```

```bash
npm start
```

## Passwords

Everyone changes their own password after signing in: owners under Reminders & Settings, Sign-In, the administrator and visitors on their own page. That signs out their other devices. If someone forgot theirs, set a new one here:

```bash
npm run set-password -- keeper
```

Older versions created the accounts `hannah`, `claire`, `admin` and `visitor` with passwords that are published in this repository. In production, Furvice does not start while one of them still works, and names the accounts to change.

Two kinds of account can be made by anyone who opens the site: a visitor account, which holds saved cards only, and, when Google sign-in is set up, an empty cattery of their own. Neither can see another cattery's records.

## Backups

A backup is a folder with the database, every photo and receipt it refers to, and `manifest.json` with checksums, record counts and each owner's totals. It can be made while people are using Furvice. It reads the same `.env` settings as the server.

```bash
npm run backup -- create /backups/furvice-2026-03-20
```

```bash
npm run backup -- check /backups/furvice-2026-03-20
```

- Make one every day and before every new release. Keep, for example, 7 daily, 4 weekly and 12 monthly ones.
- Keep a copy on another machine.
- A backup holds every cattery's private records and buyers' contact details. Limit who can read the folder, and encrypt copies that leave the server. Nobody can download one through the site.
- Do not copy `furvice.db` by hand while the server runs. Recent records are in a second file beside it, and would be missing.
- A CSV export is not a backup. It has no receipts, reservations, cats, plans or links.

`create` ends with exit code 2 when it finished but found missing files or records that contradict each other, and lists them.

## Restoring

Restore to new paths, never over the running installation:

```bash
npm run backup -- restore /backups/furvice-2026-03-20 --db /var/lib/furvice/restored/furvice.db --uploads /var/lib/furvice/restored/uploads
```

It refuses a damaged backup. Afterwards it compares the restored copy with the manifest: schema version, record counts, each owner's cash, income, expenses and cat shares, reservation and refund links, and every file. Then:

1. Start a second Furvice on another port with `FURVICE_DB` and `FURVICE_UPLOADS` set to the restored paths, and look at it.
2. Stop the old server, change the two settings, and start it.
3. Keep the old files until you are sure.

Practise this now and then. A backup that was never restored is only a hope.

## Upgrading, and going back

An upgrade from version 1, 2, 3 or 4 runs on the first start:

1. A copy is saved as `furvice.db.before-v5-<time>.bak`.
2. Everything happens in one transaction. Record counts, balances, shares and payments are compared before and after. If anything differs, nothing is changed and the server stops with the reason.
3. Records that could not be matched with certainty are left as they are and listed for their owner under Reminders, Needs Attention.

To go back to the version you had, stop the server, check out the older release, and use the `.bak` copy as `data/furvice.db` (move the current `furvice.db`, `furvice.db-wal` and `furvice.db-shm` away first). **Anything recorded after the upgrade is not in that copy**, so go back soon or not at all. Never start version 3 or older on a newer database: they do not check, and would mark the file as their own. Versions 4 and 5 refuse databases that are newer than themselves.

If an upgrade stops with an error, the database is still the old version. Start the older release and keep the message.

## Automatic entries

Planned payments set to Automatic are recorded when their owner next opens Furvice, dated when they were due. Nothing else is needed.

To record them without anyone opening Furvice, run this beside the server on the same machine, with the same settings:

```bash
npm run worker
```

It works every 15 minutes, or as `WORKER_MINUTES` says. For a scheduler such as cron, `npm run worker -- --once` does one round. The Planned page tells owners which of the two is happening, based on the last round that really worked. Running it twice, or while someone has Furvice open, does not record anything twice.

## Receipt files

An interrupted upload can leave a file no entry refers to. This lists them, and removes them only with `--remove`:

```bash
npm run clean-receipts
```

## Measured speed

`npm run measure` fills a temporary database with 10,000 made-up entries and 100 cats and times the busiest requests, one at a time on the same machine. These are lab results from one run on a 4-CPU Linux container with Node 22.24, not a promise for other hardware or many people at once.

| Request | Median ms | 95th percentile ms |
|---|---|---|
| Finances overview | 101 | 127 |
| Transaction History, first page | 23 | 26 |
| Transaction History, search | 7 | 8 |
| Transaction History, one cat and one category | 16 | 27 |
| Report, all dates | 109 | 163 |
| Report, this month | 64 | 91 |
| Accounts | 5 | 5 |
| CSV export, everything | 279 | 350 |

The same data in Chromium, also in the lab and without network delay:

| Page | Largest paint, desktop | Largest paint, phone width with a 4 times slower CPU | Layout shift |
|---|---|---|---|
| Finances | 0.4 s | 0.7 s | 0 |
| Transaction History | 0.1 s | 0.2 s | 0 |
| Report, all dates | 0.3 s | 0.5 s | 0 |

The slowest single tap or key press measured was 128 ms. Real figures from people's own phones would need field measurements, which Furvice does not collect.
