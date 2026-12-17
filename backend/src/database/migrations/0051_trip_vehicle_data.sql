-- Fahrzeugdaten je Fahrt aus den Hersteller-Schnittstellen (TeslaMate, Škoda).
CREATE TABLE IF NOT EXISTS trip_vehicle_data (
  trip_id uuid PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
  source text NOT NULL,
  start_battery_percent smallint,
  end_battery_percent smallint,
  start_fuel_percent smallint,
  end_fuel_percent smallint,
  start_range_km integer,
  end_range_km integer,
  energy_kwh numeric(8,2),
  speed_avg_kmh numeric(5,1),
  speed_max_kmh numeric(5,1),
  outside_temp_c numeric(4,1),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE skoda_measurements ADD COLUMN IF NOT EXISTS battery_percent smallint;
ALTER TABLE skoda_measurements ADD COLUMN IF NOT EXISTS fuel_percent smallint;
ALTER TABLE skoda_measurements ADD COLUMN IF NOT EXISTS range_km integer;

-- Geänderter Akku-/Tankstand ist auch bei unverändertem km-Stand eine neue Meldung
DROP INDEX IF EXISTS skoda_measurements_unique;
CREATE UNIQUE INDEX skoda_measurements_unique
  ON skoda_measurements (user_id, vin, (COALESCE(captured_at, 'epoch'::timestamptz)), odometer_meters,
    (COALESCE(parking_state, '')), (COALESCE(parking_address, '')),
    (COALESCE(battery_percent, -1)), (COALESCE(fuel_percent, -1)));

-- Einmal alles ab dem Startdatum neu abrufen, damit bereits importierte Fahrten die Daten bekommen
UPDATE user_teslamate_connections SET last_sync_at = NULL, next_sync_at = now();
