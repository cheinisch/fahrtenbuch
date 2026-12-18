-- Nach „Orte übernehmen“ bleiben die von der App aufgezeichneten Orte erhalten, damit sich die Übernahme zurücknehmen lässt.
ALTER TABLE trip_vehicle_data
  ADD COLUMN IF NOT EXISTS places_applied_at timestamptz,
  ADD COLUMN IF NOT EXISTS app_start_address text,
  ADD COLUMN IF NOT EXISTS app_start_lat double precision,
  ADD COLUMN IF NOT EXISTS app_start_lon double precision,
  ADD COLUMN IF NOT EXISTS app_end_address text,
  ADD COLUMN IF NOT EXISTS app_end_lat double precision,
  ADD COLUMN IF NOT EXISTS app_end_lon double precision;
