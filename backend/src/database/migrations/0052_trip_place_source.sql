-- Herkunft von Start- und Zielort einer Fahrt: 'skoda' (Parkposition der Škoda-API) oder 'manual'
-- (im Editor geändert). Ohne Eintrag stammt der Ort aus der App.
ALTER TABLE trips
  ADD COLUMN IF NOT EXISTS start_place_source text,
  ADD COLUMN IF NOT EXISTS end_place_source text;
