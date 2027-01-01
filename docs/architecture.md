# How it works

```mermaid
flowchart LR
  B[Browser] -->|HTTPS, one address| A[API and web pages: Express]
  A --> P[(PostgreSQL)]
  A -->|service key| Y[Planning: FastAPI]
  Y -->|only reads| P
  W[Worker: orders to suppliers, parcels, messages] --> P
  W --> S[Supplier sandbox]
  W --> C[Carrier sandbox]
  S -->|signed message| A
  C -->|signed message| A
  A -.-> R[(Redis cache)]
```

**Who owns what.** The API and its worker write every table. The Python service only reads and gives advice. If it is down, buying, making and sending still work.

## From material to customer

```mermaid
flowchart LR
  PO[Purchase order] --> GR[Goods receipt] --> H1[Batch on hold] --> Q1{Quality check}
  Q1 -->|inside the limits| S[Released stock]
  Q1 -->|outside| X[Rejected]
  S --> RS[Kept for a work order] --> I[Issued to the line] --> O[Finished pieces] --> H2[New batch on hold] --> Q2{Quality check}
  Q2 -->|inside| F[Released goods] --> K[Packed] --> D[Sent]
  Q2 -->|outside| X
```

## The main problem: several orders want the same material

The system must never promise the same bulb twice, the stock must stay right, and every batch must be followed.

**Reserving.** To release a work order, one database transaction does this:

```mermaid
sequenceDiagram
  participant A as Work order A
  participant D as PostgreSQL
  participant B as Work order B
  A->>D: lock order A, then its items (sorted by id)
  B->>D: lock order B, then the same items
  Note over B,D: B waits
  A->>D: keep batches: released, not expired, first to expire goes first
  A->>D: everything found, save
  D-->>B: now it is your turn
  B->>D: only 70 of 80 bulbs are free
  D-->>B: undo everything, and say what is missing
```

- **All or nothing.** An order never holds half of its material while it blocks another one.
- **Same order of locks everywhere**: first the order, then the items sorted by id, then the stock. So two requests cannot wait for each other for ever.
- **The database is the last guard.** `never_over_reserved` refuses more reservations than stock, and `never_below_zero` refuses a negative balance, even if the program has a mistake.

**The ledger.** `stock_ledger` has one line for every change: receipt, issue, output, move, adjust, dispatch. A trigger adds the line to the balance in `stock`. Nobody can change the balance directly, and nobody can change or delete a ledger line. **Problems → Does the stock agree** adds all lines again and compares.

**Tracing.** An issue line says which batch went into which work order. A finished batch knows its work order. So one query can walk back to the lots of the suppliers, and forward to the customers.

| Danger | Protection |
| --- | --- |
| Two planners release at the same moment | Item locks, and all or nothing |
| The same delivery is booked twice | One booking for each delivery note of an order. The same content gives the same answer, other content is refused |
| More arrives than was ordered | Refused, also by a rule in the table |
| A double click on "Book" | Each booking has a key that can be used once |
| A box is counted as a piece | Every item has one base unit. Other units have a factor, and a result that is not whole is refused |
| Finished pieces without enough material | Output needs the issued share of every material |
| Quality stops a batch that is already promised | Its reservations are removed, packed orders are opened again, and planners get a message |
| The recipe changes while work is running | A recipe is never changed. Each work order keeps its version and its own list of needs |
| A supplier message comes twice, or is false | Signature (HMAC), and each event number is used once |

## Work order

```mermaid
stateDiagram-v2
  [*] --> planned
  planned --> released: all material is kept
  released --> in_progress: first material is issued
  in_progress --> done: all pieces are booked, or ended early
  planned --> cancelled
  released --> cancelled: material is free again
```

To end early, unused material must come back first. So the ledger shows what was really used.

Need for a material = pieces × quantity × (1 + scrap), rounded up to what can be counted.

## Who may do what

- **Warehouse:** warehouse people, planners and quality see only their own warehouses. Others get "not found", so they cannot learn that a record exists.
- **Money:** each buyer and finance person has an approval limit. Nobody approves their own order.
- **Suppliers** see only their own orders, and only after approval.
- **Corrections:** up to INR 2,000 (`ADJUST_LIMIT`) they are booked at once. Larger ones need finance. All are in the activity history.

## What to buy and make

The Python service works in the way of MRP (material requirements planning):

1. Collect needs: customer orders, planned work orders, and the safety stock.
2. Go through the items from the finished product down to raw material.
3. For each need, by date: use free stock, then deliveries and work that are on the way.
4. What is missing becomes advice to buy or make. The start day is the needed day minus the lead time. Purchases are rounded up to full boxes.
5. If a delivery comes, but too late, it says "ask for an earlier delivery" instead of buying twice.

Each step shows for which order it is. It does not move work when a line is too full. The line load below the list shows that.

- **Forecast:** average of the last 8 full weeks. The shown mistake comes from testing the same method on earlier weeks.
- **Order again when** free stock + on the way is below: use per day × lead time + safety stock.

### Example

`GET /api/v1/plan?warehouseId=…` gives:

```json
{ "action": "buy", "sku": "CARTON-M", "qty": "50", "needed_on": "2027-01-11", "start_on": "2027-01-07", "late": false,
  "reason": "LAMP-DESK to make", "offer": { "supplier": "PackRight", "unit": "bundle", "factor": "25", "price": "690.00" }, "order_qty": "2" }
```

## Main tables

```mermaid
erDiagram
  plants ||--o{ warehouses : has
  warehouses ||--o{ bins : has
  warehouses ||--o{ lines : has
  suppliers ||--o{ supplier_items : sells
  items ||--o{ supplier_items : "sold as"
  items ||--o{ item_units : "other units"
  items ||--o{ boms : "recipe versions"
  boms ||--|{ bom_lines : needs
  suppliers ||--o{ purchase_orders : gets
  purchase_orders ||--|{ purchase_lines : has
  purchase_orders ||--o{ receipts : "arrives in"
  receipts ||--|{ batches : makes
  work_orders ||--o{ batches : makes
  boms ||--o{ work_orders : "used by"
  work_orders ||--|{ work_materials : needs
  batches ||--o{ stock_ledger : "every change"
  batches ||--o{ stock : "balance in a bin"
  batches ||--o{ reservations : "kept for"
  work_orders ||--o{ reservations : keeps
  orders ||--o{ reservations : keeps
  orders ||--|{ order_lines : has
  batches ||--o{ inspections : "checked by"
  inspections ||--o{ inspection_results : measured
```

## Choices and reasons

| Choice | Reason |
| --- | --- |
| A ledger and a balance | The ledger is the truth and the balance is fast. A trigger keeps them together |
| Plain SQL, no ORM | Row locks and window functions are the heart of this app, and SQL shows them clearly |
| Locks on items, not "try and repeat" | Many orders want the same few materials. Waiting a moment is simpler than trying again many times |
| Jobs in PostgreSQL, not in Redis | A message to a supplier is saved together with the approval, so none is lost |
| Quantities as `numeric` and text, never as floating point | 0.1 + 0.2 must be exactly 0.3 |
