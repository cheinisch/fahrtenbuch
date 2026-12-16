-- Verbindung zu einer TeslaMateApi-Instanz: importiert die dort erkannten Fahrten.
-- Passwort bzw. Token liegt verschlüsselt (security/encryption.js).
CREATE TABLE IF NOT EXISTS user_teslamate_connections (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  base_url text NOT NULL,
  username text,
  secret_encrypted text,
  import_from date NOT NULL,
  -- Autos der Instanz und Zuordnung TeslaMate-Auto-ID → Fahrzeug
  cars jsonb NOT NULL DEFAULT '[]'::jsonb,
  assignments jsonb NOT NULL DEFAULT '{}'::jsonb,
  next_sync_at timestamptz NOT NULL DEFAULT now(),
  last_sync_at timestamptz,
  last_error text,
  last_result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Merkt sich verarbeitete Fahrten, damit gelöschte nicht erneut importiert werden
CREATE TABLE IF NOT EXISTS teslamate_imports (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  base_url text NOT NULL,
  car_id integer NOT NULL,
  drive_id bigint NOT NULL,
  trip_id uuid REFERENCES trips(id) ON DELETE SET NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, base_url, car_id, drive_id)
);
