-- BMW CarData: Anmeldung per Device-Code-Flow, Tokens liegen verschlüsselt.
CREATE TABLE IF NOT EXISTS user_bmw_connections (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  client_id text NOT NULL,
  -- laufende Anmeldung
  device_code_encrypted text,
  code_verifier_encrypted text,
  user_code text,
  verification_url text,
  device_expires_at timestamptz,
  -- angemeldete Verbindung
  access_token_encrypted text,
  refresh_token_encrypted text,
  access_expires_at timestamptz,
  container_id text,
  vins text[] NOT NULL DEFAULT '{}',
  -- BMW erlaubt 50 Aufrufe pro Tag
  polls_per_day integer NOT NULL DEFAULT 4 CHECK (polls_per_day BETWEEN 1 AND 24),
  next_poll_at timestamptz NOT NULL DEFAULT now(),
  last_poll_at timestamptz,
  last_results jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
