import { pool } from "../database/pool.js";
import { pollSkodaAfterTrip } from "./skodaService.js";
import { pollBmwConnection } from "./bmwService.js";
import { syncTeslamateConnection } from "./teslamateService.js";

/**
 * Kurz nach dem Ende einer Fahrt alle Hersteller-Verbindungen abfragen, die zu diesem Fahrzeug gehören.
 * Die Fahrzeug-APIs melden Tachostand und Parkposition mit Verzögerung; so müssen sie nicht auf das
 * nächste Intervall warten. Fehler einer Verbindung stoppen die anderen nicht.
 */
export async function pollVehicleAfterTrip(userId, vehicleId) {
  const bmw = await pool.query(
    `SELECT 1 FROM user_bmw_connections c, vehicles v
      WHERE c.user_id = $1 AND v.id = $2 AND v.vin IS NOT NULL
        AND upper(replace(v.vin, ' ', '')) = ANY (SELECT upper(x) FROM unnest(c.vins) AS x)`,
    [userId, vehicleId],
  );
  const tesla = await pool.query(
    `SELECT 1 FROM user_teslamate_connections c
      WHERE c.user_id = $1 AND EXISTS (SELECT 1 FROM jsonb_each_text(c.assignments) a WHERE a.value = $2::text)`,
    [userId, vehicleId],
  );
  const tasks = [
    ["Škoda", () => pollSkodaAfterTrip(userId, vehicleId)],
    ...(bmw.rowCount > 0 ? [["BMW", () => pollBmwConnection(userId)]] : []),
    ...(tesla.rowCount > 0 ? [["TeslaMate", () => syncTeslamateConnection(userId)]] : []),
  ];
  for (const [name, run] of tasks) {
    try {
      await run();
    } catch (error) {
      console.warn(`${name}-Abfrage nach Fahrtende fehlgeschlagen:`, error?.message || error);
    }
  }
}
