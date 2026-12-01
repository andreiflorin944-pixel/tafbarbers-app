-- Anunțul despre trecerea din Barberly caută, pentru fiecare client, alte fișe cu același e-mail (lower(email)).
-- Fără acest index, fiecare căutare citea toți clienții (milioane de rânduri citite la o rulare a cron-ului → limita zilnică D1 depășită).
CREATE INDEX IF NOT EXISTS idx_clients_email_lower ON clients(lower(email));

-- Urările de ziua clientului caută la fiecare 5 minute clienții născuți azi (luna-ziua din data nașterii): fără index, citeau toți clienții.
CREATE INDEX IF NOT EXISTS idx_clients_birth_md ON clients(substr(birth_date, 6, 5));

-- Clopoțelul din panou (la fiecare 20 de secunde) caută întârzierile anunțate în ultimele 2 ore: fără index, citea toate programările confirmate.
CREATE INDEX IF NOT EXISTS idx_bookings_late ON bookings(late_at) WHERE late_at IS NOT NULL;
