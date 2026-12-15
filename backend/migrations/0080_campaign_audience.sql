-- Campanii: „marketing” = doar clienții care au bifat ofertele (ca până acum);
-- „all” = anunț informativ prin notificare (ex. programul de sărbători) către toți clienții cu aplicația.
ALTER TABLE campaigns ADD COLUMN audience TEXT NOT NULL DEFAULT 'marketing';
