import { pool } from "../database/pool.js";

/**
 * Räumt Sitzungen und Geräte auf:
 * 1. abgelaufene Sitzungen (inkl. der 24-h-Sitzungen ohne „Angemeldet bleiben“) werden gelöscht;
 *    widerrufene bleiben bis zu ihrem eigentlichen Ablauf, damit die Wiederverwendung eines
 *    alten Refresh-Tokens weiter erkannt wird
 * 2. Geräte ohne aktive Sitzung verschwinden aus der Geräteliste (revoked_at); meldet sich das
 *    Gerät wieder an, taucht es durch createOrReuseDevice wieder auf
 * 3. anonyme Web-Geräte (ohne stabile Geräte-ID) ohne Sitzung werden ganz gelöscht, sie könnten
 *    nie wiederverwendet werden
 */
export async function cleanupExpiredSessions(db = pool) {
  const sessions = await db.query(
    `DELETE FROM refresh_sessions WHERE expires_at < now()`,
  );

  const hidden = await db.query(
    `
      UPDATE devices d
      SET revoked_at = now()
      WHERE d.revoked_at IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM refresh_sessions rs
          WHERE rs.device_id = d.id
            AND rs.revoked_at IS NULL
            AND rs.expires_at > now()
        )
    `,
  );

  const removed = await db.query(
    `
      DELETE FROM devices d
      WHERE d.external_id IS NULL
        AND d.device_type = 'web'
        AND d.revoked_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM refresh_sessions rs WHERE rs.device_id = d.id
        )
    `,
  );

  return {
    sessions: sessions.rowCount,
    devicesHidden: hidden.rowCount,
    devicesRemoved: removed.rowCount,
  };
}
