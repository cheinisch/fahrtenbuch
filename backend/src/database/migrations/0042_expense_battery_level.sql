-- Akkustand (in Prozent) vor und nach dem Laden eines Elektro- oder Plug-in-Hybrid-Fahrzeugs.
-- Nur bei Ladevorgängen (category = 'charging'); beide Werte sind optional.
ALTER TABLE vehicle_expenses
  ADD COLUMN IF NOT EXISTS battery_start_percent numeric(5, 2),
  ADD COLUMN IF NOT EXISTS battery_end_percent numeric(5, 2);

ALTER TABLE vehicle_expenses
  DROP CONSTRAINT IF EXISTS vehicle_expenses_battery_range,
  DROP CONSTRAINT IF EXISTS vehicle_expenses_battery_order,
  DROP CONSTRAINT IF EXISTS vehicle_expenses_battery_only_for_charging;

ALTER TABLE vehicle_expenses
  ADD CONSTRAINT vehicle_expenses_battery_range CHECK (
    (battery_start_percent IS NULL OR battery_start_percent BETWEEN 0 AND 100)
    AND (battery_end_percent IS NULL OR battery_end_percent BETWEEN 0 AND 100)
  ),
  ADD CONSTRAINT vehicle_expenses_battery_order CHECK (
    battery_start_percent IS NULL OR battery_end_percent IS NULL
    OR battery_end_percent >= battery_start_percent
  ),
  ADD CONSTRAINT vehicle_expenses_battery_only_for_charging CHECK (
    category = 'charging'
    OR (battery_start_percent IS NULL AND battery_end_percent IS NULL)
  );
