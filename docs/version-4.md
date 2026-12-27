# Version 4

Database version 4. Followed by [version 5](version-5.md). Upgrades: see "Upgrading, and going back" in [operations.md](operations.md).

## Rules that work differently

These are deliberate changes. Old records keep their amounts, dates and links.

| Before | Now |
|---|---|
| Opening Finances or Reminders recorded due automatic payments | Reading never saves anything. Due payments are recorded by a separate step after sign-in or on opening Finances, or by the optional worker |
| An automatic plan kept recording into an account after it was archived | It stops and is listed under Needs Attention until another account is chosen. Archiving an account first shows the plans and templates that use it |
| Changing a plan's schedule started its count again and forgot which dates were handled | Each change is a new revision. Dates already recorded, skipped or postponed stay |
| A budget forecast used even a single past expense | It needs expenses on 3 different dates over at least 30 days. Until then it says Needs History |
| Changing a budget's limit changed how past periods looked | Past periods keep the limit they had. A new limit applies from the current period, or to one period only |
| Deleting a debt deleted its movements, and so changed account balances | A debt with movements is archived, and its movements stay |
| Only reservations stopped a cat from being deleted; health logs and cost shares went with it | A cat with any history can only be archived |
| The refund entry of a cancelled reservation could be changed or voided in Finances | The refund is linked to its reservation and protected, as buyer payments already were |
| A handover could be completed with money still owed, without a word | It is still allowed, after a clear warning. The minimum age still blocks it only if the owner turned that on |
| The first start added demo accounts | Only `npm run demo` does |

Added after the first release of version 4: changing a password, `npm run set-password`, and a production check for published demo passwords. New cattery passwords need 8 characters, and an administrator's 12.

## Data the upgrade adds

- Version numbers on records, so that two open forms cannot overwrite each other, and a receipt for each save, so that a repeated one is not recorded twice.
- New tables: `operation_receipts`, `saved_views`, `owner_preferences`, `category_presentation`, `reservation_refunds`, `plan_schedule_revisions`, `planned_occurrences`, `occurrence_events`, `budget_default_limits`, `budget_period_overrides`, `reminder_state`, `import_batches`, `import_rows`, `review_items`, `worker_status`.
- `audit_logs`, `transaction_allocations`, `money_moves` and `reservation_payments` are rebuilt with the same rows, so that deleting a cat, debt or reservation can no longer remove them.

## Older records that need a look

The upgrade does not guess. It leaves these unchanged and lists them for their owner:

- a refund that could not be matched to exactly one entry
- an amount with more than two decimals, which is counted to the nearest centavo
- an expense whose cat shares do not add up; the difference is shown as Unassigned
- a loan movement dated before its loan

Dates of a plan that were handled before the upgrade and have no entry on exactly that day are marked as handled earlier. They are not recorded again.

## Left out on purpose

Bank connections, reading SMS messages, payment gateways, investments, cashback, billing and advertising, sharing between catteries, buyer accounts with chat, public prices, diagnosis, reading receipts automatically, stock counts, tax reports, other currencies, custom category trees, weight logging, saving without a connection, and phone notifications.
