-- Plata cu cardul a unei programări anulate nu se mai returnează singură: banii rămân ca sold în contul clientului
-- și se folosesc singuri la următoarea programare. Doar proprietarul îi returnează pe card, din panou (Plăți online).
ALTER TABLE online_payments ADD COLUMN credit_bani INTEGER NOT NULL DEFAULT 0;   -- cât din plată e acum sold nefolosit în cont
ALTER TABLE online_payments ADD COLUMN refunded_bani INTEGER NOT NULL DEFAULT 0; -- cât s-a returnat pe card până acum (returnări parțiale din sold)
ALTER TABLE bookings ADD COLUMN online_credited_at TEXT;                          -- anulată: plata ei a trecut în soldul clientului
CREATE INDEX idx_online_payments_credit ON online_payments(client_id) WHERE credit_bani > 0;
