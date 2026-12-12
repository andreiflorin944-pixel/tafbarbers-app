-- Îmbinarea clienților dublați (Clienți → Posibile duplicate).
-- Numerele fișelor îmbinate rămân legate de fișa care a rămas: importurile (Barberly, panou) nu mai fac din nou fișa dublă.
CREATE TABLE client_phones (
  phone      TEXT PRIMARY KEY,
  client_id  TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_client_phones_client ON client_phones(client_id);

-- „Nu este aceeași persoană”: perechea (id-urile în ordine, cu „|” între ele) nu mai e propusă.
CREATE TABLE client_not_duplicates (
  pair       TEXT PRIMARY KEY,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Jurnalul îmbinărilor (o îmbinare nu se poate anula; aici rămâne ce s-a mutat).
CREATE TABLE client_merges (
  id          TEXT PRIMARY KEY,
  kept_id     TEXT NOT NULL,
  removed_id  TEXT NOT NULL,
  removed_name  TEXT NOT NULL DEFAULT '',
  removed_phone TEXT NOT NULL DEFAULT '',
  removed_email TEXT,
  moved       TEXT NOT NULL DEFAULT '{}',
  admin_id    TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_clients_email_lower ON clients(lower(email));
