import { pool } from "../database/pool.js";

/** Alle Fahrten und Ablesungen der Fahrzeuge als Grundlage für fillOdometerValues. */
export async function loadOdometerData(userId, vehicleIds) {
  const [trips, readings] = await Promise.all([
    // Ohne Filter und inklusive Fahrten von Mitnutzern: sie begrenzen die Zuordnung
    pool.query(
      `SELECT id, vehicle_id, started_at, ended_at, start_timezone, end_timezone, distance_meters,
              start_odometer_meters, end_odometer_meters
         FROM trips
        WHERE vehicle_id = ANY($1::uuid[]) AND archived_at IS NULL
          AND COALESCE(reconciliation_status, 'canonical') = 'canonical'`,
      [vehicleIds],
    ),
    pool.query(
      `SELECT vehicle_id, reading_at, odometer_meters
         FROM vehicle_odometer_readings
        WHERE user_id = $1 AND vehicle_id = ANY($2::uuid[]) AND reading_at IS NOT NULL`,
      [userId, vehicleIds],
    ),
  ]);
  return { trips: trips.rows, readings: readings.rows };
}
