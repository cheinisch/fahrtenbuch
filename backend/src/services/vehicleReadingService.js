import { pool } from "../database/pool.js";
import { userTimeZone } from "../lib/timezone.js";

/**
 * Stand als Ablesung (source 'vehicle_api') speichern. Je Tag zählt die erste Abfrage –
 * planmäßig die um 00:01 Ortszeit. Manuelle Ablesungen werden nie überschrieben,
 * rückläufige Werte nicht übernommen.
 */
export async function storeReading(userId, vin, km, capturedAt) {
  const vehicle = await pool.query(
    `SELECT id FROM vehicles WHERE user_id = $1 AND upper(replace(vin, ' ', '')) = $2 AND archived_at IS NULL LIMIT 1`,
    [userId, vin],
  );
  if (vehicle.rowCount === 0) return "no_vehicle";
  const vehicleId = vehicle.rows[0].id;
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: await userTimeZone(pool, userId), year: "numeric", month: "2-digit", day: "2-digit",
  });
  // Meldet das Auto seit gestern nichts Neues, gilt der Stand auch für heute
  const now = new Date();
  const date = format.format(now);
  const readingAt = format.format(capturedAt) === date ? capturedAt : now;
  const meters = Math.round(km * 1000);

  const conflict = await pool.query(
    `SELECT 1 FROM vehicle_odometer_readings
      WHERE user_id = $1 AND vehicle_id = $2
        AND ((reading_date < $3::date AND odometer_meters > $4)
          OR (reading_date > $3::date AND odometer_meters < $4))
      LIMIT 1`,
    [userId, vehicleId, date, meters],
  );
  if (conflict.rowCount) return "implausible";

  const saved = await pool.query(
    `INSERT INTO vehicle_odometer_readings
       (user_id, vehicle_id, reading_month, reading_date, odometer_meters, source, recorded_at, reading_at)
     VALUES ($1, $2, date_trunc('month', $3::date)::date, $3::date, $4, 'vehicle_api', now(), $5)
     ON CONFLICT (user_id, vehicle_id, reading_date) DO NOTHING
     RETURNING id`,
    [userId, vehicleId, date, meters, readingAt],
  );
  return saved.rowCount ? "ok" : "unchanged";
}
