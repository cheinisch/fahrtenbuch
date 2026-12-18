-- Herkunft der Strecke: 'vehicle' = Differenz der Tachostände aus der Hersteller-API; sonst aus den GPS-Punkten
ALTER TABLE trips ADD COLUMN IF NOT EXISTS distance_source text;
