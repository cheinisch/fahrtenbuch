-- Zweite Kraftstoffart bei Plug-in-Hybriden: der Verbrenner läuft mit Benzin, Diesel oder Gas,
-- der Strom ergibt sich aus fuel_type = 'plugin_hybrid'. Nur bei Plug-in-Hybriden gesetzt.
ALTER TABLE vehicles
  ADD COLUMN IF NOT EXISTS secondary_fuel_type text;

ALTER TABLE vehicles DROP CONSTRAINT IF EXISTS vehicles_secondary_fuel_type_valid;
ALTER TABLE vehicles ADD CONSTRAINT vehicles_secondary_fuel_type_valid CHECK (
  secondary_fuel_type IS NULL
  OR (secondary_fuel_type IN ('petrol', 'diesel', 'gas') AND fuel_type = 'plugin_hybrid')
);
