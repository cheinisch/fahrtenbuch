-- Kraftstoff-/Antriebsart je Fahrzeug (Benzin, Diesel, Elektro, Plug-in-Hybrid, Gas).
-- Optional: NULL = nicht festgelegt. Gas deckt LPG und CNG ab; die genaue Sorte
-- steht weiterhin je Tank-Eintrag (vehicle_expenses.fuel_type).
ALTER TABLE vehicles
  ADD COLUMN IF NOT EXISTS fuel_type text;

ALTER TABLE vehicles DROP CONSTRAINT IF EXISTS vehicles_fuel_type_valid;
ALTER TABLE vehicles ADD CONSTRAINT vehicles_fuel_type_valid
  CHECK (fuel_type IS NULL OR fuel_type IN ('petrol', 'diesel', 'electric', 'plugin_hybrid', 'gas'));
