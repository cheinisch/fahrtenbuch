-- Messprotokoll der Škoda-API: jede neue Meldung des Fahrzeugs, als Grundlage für den
-- späteren Abgleich mit aufgezeichneten Fahrten. Rohdaten bleiben zur Auswertung erhalten.
CREATE TABLE IF NOT EXISTS skoda_measurements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vin text NOT NULL,
  -- Zeitstempel des Fahrzeugs; received_at zeigt, wie spät wir davon erfahren
  captured_at timestamptz,
  received_at timestamptz NOT NULL DEFAULT now(),
  odometer_meters bigint NOT NULL CHECK (odometer_meters >= 0),
  parking_state text,
  parking_address text,
  raw jsonb NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS skoda_measurements_unique
  ON skoda_measurements (user_id, vin, (COALESCE(captured_at, 'epoch'::timestamptz)), odometer_meters,
    (COALESCE(parking_state, '')), (COALESCE(parking_address, '')));
CREATE INDEX IF NOT EXISTS skoda_measurements_recent ON skoda_measurements (user_id, received_at DESC);
