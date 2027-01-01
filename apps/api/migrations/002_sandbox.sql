-- These tables stand in for the computer of a supplier and of a carrier.
CREATE TABLE sandbox_supplier_orders (
  purchase_order_id uuid PRIMARY KEY, -- the same order twice is one order
  message text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sandbox_shipments (
  order_id uuid PRIMARY KEY, -- the same booking twice is one parcel
  tracking text NOT NULL UNIQUE
);
