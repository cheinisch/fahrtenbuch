-- Sitzungen ohne „Angemeldet bleiben“ bekommen ein festes Ende (Standard 24 Stunden ab Login).
-- NULL = normale, gleitende Sitzung (Refresh-Token verlängert sich bei jeder Rotation).
-- Der Wert wird bei der Rotation des Refresh-Tokens unverändert weitergegeben.
ALTER TABLE refresh_sessions
  ADD COLUMN IF NOT EXISTS absolute_expires_at timestamptz;

-- Aufräum-Job: abgelaufene Sitzungen schnell finden
CREATE INDEX IF NOT EXISTS refresh_sessions_expires_idx
  ON refresh_sessions (expires_at);

-- Sitzungsbegrenzung pro Gerät/Nutzer: aktive Sitzungen zählen
CREATE INDEX IF NOT EXISTS refresh_sessions_live_device_idx
  ON refresh_sessions (device_id, created_at)
  WHERE revoked_at IS NULL;
