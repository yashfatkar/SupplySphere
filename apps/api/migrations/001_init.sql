-- The Node API writes every table. The Python service only reads.

-- One meaning of "today" for every date rule.
CREATE FUNCTION today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date $$;

CREATE TABLE plants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL
);
CREATE TABLE warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id uuid NOT NULL REFERENCES plants(id),
  code text NOT NULL UNIQUE,
  name text NOT NULL
);
CREATE TABLE bins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  code text NOT NULL UNIQUE,
  UNIQUE (id, warehouse_id)
);

CREATE TABLE suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  email text NOT NULL,
  lead_days integer NOT NULL CHECK (lead_days BETWEEN 0 AND 365),
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('buyer','supplier','warehouse','planner','quality','finance','admin')),
  supplier_id uuid REFERENCES suppliers(id),
  approval_limit numeric(14,2) NOT NULL DEFAULT 0 CHECK (approval_limit >= 0), -- the largest order this person may approve
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((role = 'supplier') = (supplier_id IS NOT NULL))
);
-- Warehouse, planning and quality people work only in the warehouses listed here.
CREATE TABLE user_warehouses (
  user_id uuid NOT NULL REFERENCES users(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  PRIMARY KEY (user_id, warehouse_id)
);
CREATE TABLE refresh_tokens (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX refresh_tokens_user ON refresh_tokens(user_id);

-- ---- Items and units ----

CREATE TABLE units (
  code text PRIMARY KEY,
  decimals integer NOT NULL CHECK (decimals BETWEEN 0 AND 3) -- pieces are whole, metres are not
);
INSERT INTO units VALUES ('pc', 0), ('m', 3), ('kg', 3), ('l', 3);

CREATE TABLE items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku text NOT NULL UNIQUE CHECK (sku ~ '^[A-Z0-9-]{2,30}$'),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('raw','part','finished')),
  unit text NOT NULL REFERENCES units(code), -- stock is always counted in this unit
  cost numeric(12,2) NOT NULL CHECK (cost >= 0),
  safety_stock numeric(14,3) NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
  lead_days integer NOT NULL DEFAULT 1 CHECK (lead_days BETWEEN 0 AND 365),
  shelf_days integer CHECK (shelf_days > 0),
  active boolean NOT NULL DEFAULT true
);
-- Other units of one item, for example 1 roll of cable = 100 m.
CREATE TABLE item_units (
  item_id uuid NOT NULL REFERENCES items(id),
  unit text NOT NULL CHECK (unit ~ '^[a-z]{1,20}$'),
  factor numeric(14,6) NOT NULL CHECK (factor > 0),
  PRIMARY KEY (item_id, unit)
);
-- What quality measures for an item.
CREATE TABLE item_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES items(id),
  name text NOT NULL,
  unit text NOT NULL DEFAULT '',
  min numeric(12,3),
  max numeric(12,3),
  UNIQUE (item_id, name),
  CHECK (min IS NOT NULL OR max IS NOT NULL),
  CHECK (min <= max)
);
CREATE TABLE supplier_items (
  supplier_id uuid NOT NULL REFERENCES suppliers(id),
  item_id uuid NOT NULL REFERENCES items(id),
  unit text NOT NULL,
  price numeric(12,2) NOT NULL CHECK (price > 0),
  min_qty numeric(14,3) NOT NULL DEFAULT 1 CHECK (min_qty > 0),
  PRIMARY KEY (supplier_id, item_id)
);
CREATE INDEX supplier_items_item ON supplier_items(item_id);

-- ---- Purchasing ----

CREATE SEQUENCE purchase_code START 1001;
CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT 'PO-' || nextval('purchase_code'),
  supplier_id uuid NOT NULL REFERENCES suppliers(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  -- waiting (for approval) -> approved -> sent -> confirmed by the supplier -> partly -> received
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','sent','confirmed','partly','received','declined','cancelled')),
  total numeric(14,2) NOT NULL CHECK (total > 0),
  expected_on date NOT NULL,
  promised_on date,
  note text,
  created_by uuid REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR status <> 'waiting')
);
CREATE INDEX purchase_orders_supplier ON purchase_orders(supplier_id, created_at DESC);
CREATE INDEX purchase_orders_open ON purchase_orders(warehouse_id) WHERE status IN ('waiting','approved','sent','confirmed','partly');

CREATE TABLE purchase_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders(id),
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(14,3) NOT NULL CHECK (qty > 0), -- in the unit of the supplier
  unit text NOT NULL,
  factor numeric(14,6) NOT NULL CHECK (factor > 0), -- kept here, so a later change of the unit does not change old orders
  price numeric(12,2) NOT NULL,
  base_qty numeric(14,3) NOT NULL CHECK (base_qty > 0), -- in the stock unit
  received numeric(14,3) NOT NULL DEFAULT 0,
  UNIQUE (purchase_order_id, item_id),
  CHECK (base_qty = qty * factor),
  CHECK (received BETWEEN 0 AND base_qty) -- more than ordered is not possible
);
CREATE INDEX purchase_lines_item ON purchase_lines(item_id);

CREATE SEQUENCE receipt_code START 1001;
CREATE TABLE receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT 'GRN-' || nextval('receipt_code'),
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders(id),
  delivery_note text NOT NULL,
  content_hash text NOT NULL,
  received_by uuid REFERENCES users(id),
  at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (purchase_order_id, delivery_note) -- one delivery is booked once
);

-- ---- Production ----

CREATE TABLE boms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES items(id),
  version integer NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','retired')),
  minutes numeric(8,2) NOT NULL CHECK (minutes > 0), -- time on the line for one piece
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, version),
  UNIQUE (id, item_id)
);
CREATE UNIQUE INDEX one_active_bom ON boms(item_id) WHERE status = 'active';
CREATE TABLE bom_lines (
  bom_id uuid NOT NULL REFERENCES boms(id),
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(14,6) NOT NULL CHECK (qty > 0), -- for one piece of the product
  scrap_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (scrap_percent BETWEEN 0 AND 50),
  PRIMARY KEY (bom_id, item_id)
);

CREATE TABLE lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  name text NOT NULL,
  hours_per_day numeric(4,1) NOT NULL CHECK (hours_per_day BETWEEN 1 AND 24),
  days_per_week integer NOT NULL DEFAULT 6 CHECK (days_per_week BETWEEN 1 AND 7),
  UNIQUE (warehouse_id, name),
  UNIQUE (id, warehouse_id)
);
CREATE TABLE downtimes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  line_id uuid NOT NULL REFERENCES lines(id),
  reason text NOT NULL CHECK (reason IN ('Machine problem','No material','No people','Cleaning','Power cut')),
  note text,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_by uuid REFERENCES users(id),
  CHECK (ended_at >= started_at)
);
CREATE UNIQUE INDEX one_open_stop ON downtimes(line_id) WHERE ended_at IS NULL;

CREATE SEQUENCE work_code START 1001;
CREATE TABLE work_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT 'WO-' || nextval('work_code'),
  item_id uuid NOT NULL REFERENCES items(id),
  bom_id uuid NOT NULL,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  line_id uuid NOT NULL,
  qty numeric(14,3) NOT NULL CHECK (qty > 0),
  good numeric(14,3) NOT NULL DEFAULT 0 CHECK (good >= 0),
  scrap numeric(14,3) NOT NULL DEFAULT 0 CHECK (scrap >= 0),
  due_on date NOT NULL,
  -- planned -> released (all material is reserved) -> in_progress -> done
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','released','in_progress','done','cancelled')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (bom_id, item_id) REFERENCES boms(id, item_id),
  FOREIGN KEY (line_id, warehouse_id) REFERENCES lines(id, warehouse_id),
  CHECK (good + scrap <= qty)
);
CREATE INDEX work_orders_open ON work_orders(warehouse_id, due_on) WHERE status IN ('planned','released','in_progress');
-- The need is copied from the bill of materials, so a new version does not change running work.
CREATE TABLE work_materials (
  work_order_id uuid NOT NULL REFERENCES work_orders(id),
  item_id uuid NOT NULL REFERENCES items(id),
  needed numeric(14,3) NOT NULL CHECK (needed > 0),
  issued numeric(14,3) NOT NULL DEFAULT 0,
  PRIMARY KEY (work_order_id, item_id),
  CHECK (issued BETWEEN 0 AND needed)
);
CREATE INDEX work_materials_item ON work_materials(item_id);

-- ---- Customer orders ----

CREATE SEQUENCE order_code START 1001;
CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT 'CO-' || nextval('order_code'),
  customer text NOT NULL,
  reference text NOT NULL, -- the number that the customer gave
  address text NOT NULL,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  due_on date NOT NULL,
  -- open -> packed (goods are reserved) -> sent -> delivered
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','packed','sent','delivered','cancelled')),
  tracking text UNIQUE,
  sent_at timestamptz,
  delivered_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer, reference), -- the same file twice makes no second order
  CHECK (status NOT IN ('sent','delivered') OR (tracking IS NOT NULL AND sent_at IS NOT NULL))
);
CREATE INDEX orders_open ON orders(warehouse_id, due_on) WHERE status IN ('open','packed');
CREATE TABLE order_lines (
  order_id uuid NOT NULL REFERENCES orders(id),
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(14,3) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (order_id, item_id)
);
CREATE INDEX order_lines_item ON order_lines(item_id);

-- ---- Batches and stock ----

CREATE SEQUENCE batch_code START 10001;
CREATE TABLE batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT 'BAT-' || nextval('batch_code'),
  item_id uuid NOT NULL REFERENCES items(id),
  -- Every batch knows where it came from.
  receipt_id uuid REFERENCES receipts(id),
  work_order_id uuid REFERENCES work_orders(id),
  supplier_lot text,
  expires_on date,
  -- Only released batches can be reserved, used or sent.
  status text NOT NULL DEFAULT 'hold' CHECK (status IN ('hold','released','rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, item_id),
  CHECK (num_nonnulls(receipt_id, work_order_id) = 1)
);
CREATE INDEX batches_item ON batches(item_id);
CREATE INDEX batches_work ON batches(work_order_id);
CREATE INDEX batches_receipt ON batches(receipt_id);

-- The ledger is the truth: one line for each movement, and no line ever changes.
CREATE TABLE stock_ledger (
  id bigserial PRIMARY KEY,
  item_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  bin_id uuid NOT NULL,
  qty numeric(14,3) NOT NULL CHECK (qty <> 0), -- plus = into the bin, minus = out of it
  reason text NOT NULL CHECK (reason IN ('receipt','issue','output','move','adjust','dispatch')),
  ref_id uuid NOT NULL, -- the receipt, work order, adjustment or customer order
  actor_id uuid REFERENCES users(id),
  at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (batch_id, item_id) REFERENCES batches(id, item_id),
  FOREIGN KEY (bin_id, warehouse_id) REFERENCES bins(id, warehouse_id)
);
CREATE INDEX stock_ledger_batch ON stock_ledger(batch_id, id);
CREATE INDEX stock_ledger_ref ON stock_ledger(ref_id);
CREATE INDEX stock_ledger_item ON stock_ledger(item_id, at DESC);

-- The balance of each batch in each bin. Only the ledger can change "qty".
CREATE TABLE stock (
  batch_id uuid NOT NULL,
  bin_id uuid NOT NULL,
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  qty numeric(14,3) NOT NULL DEFAULT 0,
  reserved numeric(14,3) NOT NULL DEFAULT 0,
  PRIMARY KEY (batch_id, bin_id),
  FOREIGN KEY (batch_id, item_id) REFERENCES batches(id, item_id),
  FOREIGN KEY (bin_id, warehouse_id) REFERENCES bins(id, warehouse_id),
  CONSTRAINT never_below_zero CHECK (qty >= 0),
  -- The last guard against giving the same material to two orders.
  CONSTRAINT never_over_reserved CHECK (reserved BETWEEN 0 AND qty)
);
CREATE INDEX stock_item ON stock(item_id, warehouse_id) WHERE qty > 0;

CREATE FUNCTION post_to_stock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- The row is made first. Then the change is checked against the real balance.
  INSERT INTO stock (batch_id, bin_id, item_id, warehouse_id) VALUES (NEW.batch_id, NEW.bin_id, NEW.item_id, NEW.warehouse_id) ON CONFLICT DO NOTHING;
  UPDATE stock SET qty = qty + NEW.qty WHERE batch_id = NEW.batch_id AND bin_id = NEW.bin_id;
  RETURN NULL;
END $$;
CREATE TRIGGER stock_ledger_post AFTER INSERT ON stock_ledger FOR EACH ROW EXECUTE FUNCTION post_to_stock();

CREATE FUNCTION stock_needs_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'stock changes only through the ledger';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER stock_guard BEFORE INSERT OR DELETE ON stock FOR EACH ROW EXECUTE FUNCTION stock_needs_ledger();
CREATE TRIGGER stock_guard_qty BEFORE UPDATE OF qty ON stock FOR EACH ROW WHEN (OLD.qty IS DISTINCT FROM NEW.qty) EXECUTE FUNCTION stock_needs_ledger();

-- Which batch in which bin is kept for which work order or customer order.
CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid REFERENCES work_orders(id),
  order_id uuid REFERENCES orders(id),
  item_id uuid NOT NULL REFERENCES items(id),
  batch_id uuid NOT NULL,
  bin_id uuid NOT NULL,
  qty numeric(14,3) NOT NULL CHECK (qty > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (batch_id, bin_id) REFERENCES stock(batch_id, bin_id),
  CHECK (num_nonnulls(work_order_id, order_id) = 1)
);
CREATE UNIQUE INDEX one_reservation ON reservations((coalesce(work_order_id, order_id)), batch_id, bin_id);
CREATE INDEX reservations_batch ON reservations(batch_id);

CREATE TABLE outputs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL REFERENCES work_orders(id),
  request_key uuid NOT NULL UNIQUE, -- made by the browser, so a double click is one output
  good numeric(14,3) NOT NULL CHECK (good >= 0),
  scrap numeric(14,3) NOT NULL CHECK (scrap >= 0),
  batch_id uuid REFERENCES batches(id),
  actor_id uuid REFERENCES users(id),
  at timestamptz NOT NULL DEFAULT now(),
  CHECK (good + scrap > 0),
  CHECK ((good > 0) = (batch_id IS NOT NULL))
);
CREATE INDEX outputs_work ON outputs(work_order_id);

CREATE SEQUENCE adjustment_code START 1001;
CREATE TABLE adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT 'ADJ-' || nextval('adjustment_code'),
  batch_id uuid NOT NULL,
  bin_id uuid NOT NULL,
  qty numeric(14,3) NOT NULL CHECK (qty <> 0),
  value numeric(14,2) NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','booked','refused')),
  requested_by uuid REFERENCES users(id),
  decided_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (batch_id, bin_id) REFERENCES stock(batch_id, bin_id)
);

-- ---- Quality ----

CREATE SEQUENCE inspection_code START 1001;
CREATE TABLE inspections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT 'QC-' || nextval('inspection_code'),
  batch_id uuid NOT NULL REFERENCES batches(id),
  why text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','passed','failed')),
  note text,
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_open_inspection ON inspections(batch_id) WHERE status = 'open';
CREATE INDEX inspections_batch ON inspections(batch_id);
CREATE TABLE inspection_results (
  inspection_id uuid NOT NULL REFERENCES inspections(id),
  name text NOT NULL,
  unit text NOT NULL,
  min numeric(12,3),
  max numeric(12,3),
  value numeric(12,3) NOT NULL,
  ok boolean NOT NULL,
  PRIMARY KEY (inspection_id, name)
);

-- ---- Work for other systems, messages and history ----

-- Orders to suppliers and bookings with the carrier wait here, so a restart or an outage loses nothing.
CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('supplier_order','shipment')),
  ref_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','done','failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, ref_id)
);
CREATE INDEX jobs_due ON jobs(next_attempt_at) WHERE status = 'waiting';
CREATE TABLE webhook_events (
  event_id text PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  message text NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_due ON notifications(next_attempt_at) WHERE status = 'pending';
CREATE INDEX notifications_user ON notifications(user_id, created_at DESC);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  actor_id uuid REFERENCES users(id),
  action text NOT NULL,
  entity_id text,
  data jsonb NOT NULL DEFAULT '{}',
  request_id text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity ON audit_log(entity_id);

-- History can only grow. Nobody can change or delete a line, not even by mistake in the code.
CREATE FUNCTION history_is_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'history cannot be changed';
END $$;
CREATE TRIGGER audit_log_fixed BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION history_is_fixed();
CREATE TRIGGER stock_ledger_fixed BEFORE UPDATE OR DELETE ON stock_ledger FOR EACH ROW EXECUTE FUNCTION history_is_fixed();
CREATE TRIGGER inspection_results_fixed BEFORE UPDATE OR DELETE ON inspection_results FOR EACH ROW EXECUTE FUNCTION history_is_fixed();
