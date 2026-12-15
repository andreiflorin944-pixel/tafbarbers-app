-- Campanii ca în Barberly: cui se trimite (toți / un client / condiții), JSON. NULL = toți.
ALTER TABLE campaigns ADD COLUMN filter TEXT;
