# Running and fixing it

| Address | Shows |
| --- | --- |
| `/health` | The API is running |
| `/ready` | Database and planning service |
| `/metrics` | Requests, errors, time, failed and waiting jobs, open checks, late work and late deliveries |

Every reply has an `x-request-id`. Search for it in the logs of both services, and in the `request_id` of the activity history, to follow one request.

## If something goes wrong

| Problem | Check | Fix |
| --- | --- | --- |
| The shelf and the computer show different numbers | Open the batch and read its ledger: who changed what, and when? | Warehouse: **Count again**. The difference is booked with a reason, never by changing old lines |
| The stock check says No | **Problems** page: which batch and bin? | Stop work with this batch. Somebody changed the database by hand, or a program has a mistake. Count, then correct |
| A work order cannot be released | The message names the material. **What to buy and make** shows the date | Wait, buy, or cancel another order that holds the material |
| A running work order lost its material | Messages: quality stopped a batch | Planner: **Look for material again** |
| A recipe is wrong | Item → Recipe. Which version does the work order use? | Make a new version and use it. Cancel orders that are not started, and make new ones. Running orders keep the old version: bring wrong material back |
| A supplier is late | Purchase orders with **Late**. Reports → Suppliers | Ask for a new date. The plan changes by itself. Look for another supplier of the same item |
| "Delivery note was already booked" | Open the order → Deliveries | Same goods: nothing to do. Other goods with the same number: ask the supplier, and add a letter to the number |
| Orders are not sent to suppliers, or parcels get no number | `supplysphere_jobs_waiting` and `supplysphere_jobs_failed`. Is the worker running? | `docker compose restart worker`. Then **Problems → Try again** |
| The plan page does not answer | `docker compose logs planning` | Restart it. All other work goes on |

## Practise an outage

1. Set `CARRIER_FAIL=true` in `.env`, then run `docker compose up -d`.
2. Pack a customer order. It waits, and says that the carrier did not answer.
3. Set it back to `false` and run `docker compose up -d`. The tracking number comes by itself. After five tries an administrator must press **Try again** on the Problems page.

`SUPPLIER_FAIL` and `NOTIFY_FAIL` work in the same way.

Write down what happened, the cause, who was affected, the fix and how to prevent it.

## Encrypted backup and restore

```
docker compose exec -T db pg_dump -U postgres -n supplysphere -Fc supplysphere > backup.dump
openssl enc -aes-256-cbc -pbkdf2 -salt -in backup.dump -out backup.dump.enc
```

Use Git Bash on Windows, because PowerShell can damage such a file. Delete `backup.dump` after this. To test a restore:

```
openssl enc -d -aes-256-cbc -pbkdf2 -in backup.dump.enc -out restore.dump
docker compose exec -T db psql -U postgres -c "CREATE DATABASE restored"
docker compose exec -T db pg_restore -U postgres -d restored < restore.dump
```

Count the rows in `stock_ledger` and `stock` in both databases.

## Separate places

Use a different database, different secrets and a different Render service for testing and for real use. `DB_SCHEMA` keeps projects apart in one database, but it is not a security wall between them.

## Working together on Git

Work on a branch, link the issue, and merge only when checks are green. Turn on branch protection for `main` with "Require review from Code Owners". `.github/CODEOWNERS` gives each part an owner; the ledger and the tables always need a review.

Migrations have numbers and run in that order, each one once. Before you merge, check that nobody else used the same number. Tables only move forward: fix them with a new migration file.

Add a line to `CHANGELOG.md`, and tag releases, for example `git tag v1.0.0`.
