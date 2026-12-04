-- Verbrauch eines Tankabschnitts als ungültig markieren (z. B. fehlende Tankung).
-- Die Markierung sitzt an der Volltankung, die den Abschnitt abschließt.
ALTER TABLE vehicle_expenses
  ADD COLUMN IF NOT EXISTS consumption_invalid boolean NOT NULL DEFAULT false;
