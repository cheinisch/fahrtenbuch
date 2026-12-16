-- Persönliche Verbindung zur offiziellen MyŠkoda Public API: liest den Kilometerstand
-- der angegebenen Fahrzeuge. Der API-Key liegt verschlüsselt (security/encryption.js).
CREATE TABLE IF NOT EXISTS user_skoda_connections (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  username text,
  api_key_encrypted text NOT NULL,
  api_key_hint text,
  vins text[] NOT NULL DEFAULT '{}',
  polls_per_hour integer NOT NULL DEFAULT 1 CHECK (polls_per_hour BETWEEN 1 AND 20),
  next_poll_at timestamptz NOT NULL DEFAULT now(),
  last_poll_at timestamptz,
  key_expires_at timestamptz,
  -- Ergebnis der letzten Abfrage je Fahrgestellnummer
  last_results jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
