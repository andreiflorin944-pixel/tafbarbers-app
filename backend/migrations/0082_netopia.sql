-- Plata online prin NETOPIA Payments (procesator din România). Fiecare încercare de plată are un rând aici:
-- NETOPIA ne trimite înapoi doar numărul comenzii (orderID), deci ținem minte ce se plătește (kind/ref/meta) și unde se întoarce clientul.
CREATE TABLE netopia_orders (
  order_id     TEXT PRIMARY KEY,          -- orderID trimis la NETOPIA (np_…)
  kind         TEXT NOT NULL CHECK (kind IN ('booking','order','gift','sub')),
  ref          TEXT NOT NULL,
  client_id    TEXT,
  meta         TEXT NOT NULL DEFAULT '{}', -- ex. {"plan":"…"} la abonamente
  amount_bani  INTEGER NOT NULL,
  success_url  TEXT NOT NULL,
  cancel_url   TEXT NOT NULL,
  ntp_id       TEXT,                       -- numărul tranzacției la NETOPIA (cu el se face returnarea)
  status       INTEGER,                    -- ultimul status NETOPIA (3 plătit, 5 confirmat, 12 refuzat…)
  result       TEXT,                       -- ce am făcut cu plata (booking_paid, credited…)
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at   TEXT
);
CREATE INDEX idx_netopia_orders_ref ON netopia_orders(kind, ref);
CREATE INDEX idx_netopia_orders_ntp ON netopia_orders(ntp_id);
