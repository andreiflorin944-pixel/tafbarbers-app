-- Pachetul de sezon ca serviciu: doar clienții cu voucherul pachetului îl văd și se pot programa la el.
ALTER TABLE services ADD COLUMN gift_package INTEGER NOT NULL DEFAULT 0;
-- Voucherul pachetului se poate folosi doar de la o anumită zi (ex. 1 ianuarie) și ține minte programarea făcută cu el.
ALTER TABLE gift_cards ADD COLUMN valid_from TEXT;
ALTER TABLE gift_cards ADD COLUMN booking_id TEXT;
CREATE INDEX IF NOT EXISTS idx_gift_cards_booking ON gift_cards (booking_id);
