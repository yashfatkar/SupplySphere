# SupplySphere

One place for a small factory: buy material, store it, make products, check them and send them to customers. Every batch can be followed from the supplier to the customer.

**Practice project:** the lamp factory, its people, suppliers and customers are made up.

## Start it

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```
cp .env.example .env
docker compose up -d --build
```

On Windows Command Prompt use `copy .env.example .env`. Then open **http://localhost:4906**.
If that port is taken, change `WEB_PORT` in `.env` and run `docker compose up -d` again.

Tables and sample data are added on the first start. All sample people use the password `Demo@1234`:

| Email | Role | Can do |
| --- | --- | --- |
| buyer@demo.test | Procurement officer | Order material. Up to INR 50,000 without a second person |
| supplier@demo.test | Supplier (Bright Bulbs) | See own orders, promise a date |
| warehouse@demo.test | Warehouse operator, Pune | Receive, move, count, issue, pack, send |
| planner@demo.test | Production planner, Pune | Recipes, work orders, customer orders |
| quality@demo.test | Quality inspector, Pune | Release, reject or stop batches |
| finance@demo.test | Finance officer | Approve large orders and stock corrections |
| admin@demo.test | Administrator | People, problems, activity |

`supplier2@demo.test` (Metro Metals) and `warehouse2@demo.test` (Nashik) show that people see only their own part.

Stop with `docker compose down`. Add `-v` to delete the data too.

## Five-minute demo

1. **Production planner:** Work orders → WO-1029 → *Release and keep materials*. Then open WO-1030 and release it too. It is refused, because both want the same LED bulbs.
2. **Warehouse operator:** WO-1029 → *Bring everything to the line* → book 100 good pieces.
3. **Quality inspector:** Quality checks → the new desk lamps → light 800, insulation 5 → *Save the result*. The batch is released.
4. **Warehouse operator:** Customer orders → CO-1011 → *Pack the order* → *Hand over to the carrier*.
5. **Quality inspector:** open a batch of that order. It shows every material inside and the customer.
6. **Administrator:** Problems. The stock still agrees with the ledger.

## Parts

| Folder | What it is |
| --- | --- |
| `apps/web` | Screens: Next.js, React, TypeScript, Tailwind, TanStack Query |
| `apps/api` | Main API: Express, TypeScript. Also the worker that talks to suppliers and the carrier |
| `services/planning` | Python FastAPI: what to buy and make, forecast, line load, reports |
| `apps/api/migrations` | PostgreSQL tables and the rules of the ledger |
| `e2e` | Tests in a real browser |

More: [how it works](docs/architecture.md) and [running and fixing it](docs/operations.md). API pages are at `/docs` while it runs. For Postman, import `docs/postman_collection.json`.

## Work on it without Docker

You need Node 22, Python 3.13, and PostgreSQL 16 with a database named `supplysphere`
(user `postgres`, password `postgres`, or set `DATABASE_URL`).

```
npm install
python3 -m venv .venv && .venv/bin/pip install -r services/planning/requirements-dev.txt
npm run migrate && npm run seed

# three terminals
cd services/planning && ../../.venv/bin/uvicorn app.main:app --port 8001
npm run dev -w apps/api
npm run dev -w apps/web        # open http://localhost:3000
```

## Tests

Create a database named `supplysphere_test` first.

```
cd services/planning && ../../.venv/bin/pytest        # Python
PYTHON=$PWD/.venv/bin/python npm test                 # API and screens, from the main folder
npm run build && npx playwright install chromium
PYTHON=$PWD/.venv/bin/python npm run e2e              # real browser
```

GitHub runs all of these on every push (`.github/workflows/ci.yml`).

## Put it online

1. Push this folder to GitHub.
2. In Render choose **New → Blueprint** and pick the repository. It reads `render.yaml`.
3. Paste a PostgreSQL address into `DATABASE_URL`. An existing database is fine, because all tables stay in their own `supplysphere` schema. Use the direct address, not a "pooled" one.

If the database is on Render too, set the same `region` in `render.yaml` first.
The free plan sleeps when unused, so the first page can take about a minute. The online copy uses sample passwords: do not put real data in it.

## What is only a sample

- No real supplier or carrier is connected. Orders and parcels are saved in sandbox tables, and sandbox buttons play the answers.
- The order text file is in the style of EDI. It is not an official EDI standard.
- Email is pretend. Messages show inside the app only.
- Labels hold QR codes. The camera works only in browsers that can read codes by themselves (for example Chrome on Android). A hand scanner or typing always works.
- The forecast is a simple average of the last eight weeks, not a learning model.
- There are no invoices, payments or taxes, and no transport between two warehouses.
- Redis is only a short-term cache. Jobs and messages wait in PostgreSQL.
