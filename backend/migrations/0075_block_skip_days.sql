-- Zilele în care un bloc recurent NU se aplică (șters doar pentru ziua aceea din calendar), ex. ',2026-12-01,2026-12-08,'.
ALTER TABLE schedule_blocks ADD COLUMN skip_days TEXT;
