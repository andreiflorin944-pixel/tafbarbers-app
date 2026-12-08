-- Programul unui frizer pe o zi anume (ca „Program de lucru personalizat” din Barberly): înlocuiește programul săptămânal
-- doar în ziua aceea. `intervals` = '600-780,810-1110' (minute de la miezul nopții); '' = zi liberă.
-- Ex.: duminică 20.12.2026 lucrează doar Florin 10:00–16:00, deși duminica salonul e închis.
CREATE TABLE IF NOT EXISTS day_hours (
  barber_id TEXT NOT NULL,
  day TEXT NOT NULL,
  intervals TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  PRIMARY KEY (barber_id, day)
);
CREATE INDEX IF NOT EXISTS idx_day_hours_day ON day_hours (day);
