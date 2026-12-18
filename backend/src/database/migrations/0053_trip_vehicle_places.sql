-- Start- und Zielort laut Hersteller-API (Parkposition vor/nach der Fahrt). Sie werden nur angezeigt
-- und auf Wunsch in die Fahrt übernommen.
ALTER TABLE trip_vehicle_data
  ADD COLUMN IF NOT EXISTS start_address text,
  ADD COLUMN IF NOT EXISTS start_lat double precision,
  ADD COLUMN IF NOT EXISTS start_lon double precision,
  ADD COLUMN IF NOT EXISTS start_place_at timestamptz,
  ADD COLUMN IF NOT EXISTS end_address text,
  ADD COLUMN IF NOT EXISTS end_lat double precision,
  ADD COLUMN IF NOT EXISTS end_lon double precision,
  ADD COLUMN IF NOT EXISTS end_place_at timestamptz;
