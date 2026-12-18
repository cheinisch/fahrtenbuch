import { pool } from "../database/pool.js";

const COLUMNS = {
  startBatteryPercent: "start_battery_percent",
  endBatteryPercent: "end_battery_percent",
  startFuelPercent: "start_fuel_percent",
  endFuelPercent: "end_fuel_percent",
  startRangeKm: "start_range_km",
  endRangeKm: "end_range_km",
  energyKwh: "energy_kwh",
  speedAvgKmh: "speed_avg_kmh",
  speedMaxKmh: "speed_max_kmh",
  outsideTempC: "outside_temp_c",
  startAddress: "start_address",
  startLat: "start_lat",
  startLon: "start_lon",
  startPlaceAt: "start_place_at",
  endAddress: "end_address",
  endLat: "end_lat",
  endLon: "end_lon",
  endPlaceAt: "end_place_at",
};

/** Ergänzt nur fehlende Werte: der zuerst zugeordnete Stand liegt am nächsten an der Fahrt. */
export async function saveTripVehicleData(client, tripId, source, data) {
  const keys = Object.keys(COLUMNS).filter((key) => data?.[key] != null);
  if (keys.length === 0) return;
  const columns = keys.map((key) => COLUMNS[key]);
  await client.query(
    `INSERT INTO trip_vehicle_data AS d (trip_id, source, ${columns.join(", ")})
     VALUES ($1, $2, ${keys.map((_, index) => `$${index + 3}`).join(", ")})
     ON CONFLICT (trip_id) DO UPDATE SET
       ${columns.map((column) => `${column} = COALESCE(d.${column}, EXCLUDED.${column})`).join(", ")},
       updated_at = now()`,
    [tripId, source, ...keys.map((key) => data[key])],
  );
}

/**
 * Škoda kennt keine Fahrten, nur Momentaufnahmen. Als Start gilt die letzte Meldung
 * vor der Abfahrt, als Ende die erste nach der Ankunft – jeweils höchstens 12 Stunden
 * entfernt und ohne andere Fahrt desselben Fahrzeugs dazwischen.
 */
export async function matchSkodaTripData(userId) {
  const trips = await pool.query(
    `SELECT t.id, t.started_at, t.ended_at, t.vehicle_id, upper(replace(v.vin, ' ', '')) AS vin,
            (SELECT max(p.ended_at) FROM trips p WHERE p.vehicle_id = t.vehicle_id AND p.id <> t.id
                AND p.status <> 'cancelled' AND p.archived_at IS NULL AND p.ended_at <= t.started_at) AS previous_end,
            (SELECT min(n.started_at) FROM trips n WHERE n.vehicle_id = t.vehicle_id AND n.id <> t.id
                AND n.status <> 'cancelled' AND n.archived_at IS NULL AND n.started_at >= t.ended_at) AS next_start
       FROM trips t JOIN vehicles v ON v.id = t.vehicle_id
       LEFT JOIN trip_vehicle_data d ON d.trip_id = t.id
      WHERE t.user_id = $1 AND v.user_id = $1 AND v.vin IS NOT NULL
        AND t.status <> 'cancelled' AND t.archived_at IS NULL AND t.ended_at > now() - interval '7 days'
        AND (d.trip_id IS NULL OR (d.source = 'skoda' AND (d.start_address IS NULL OR d.end_address IS NULL)) OR (d.source = 'skoda' AND (
              (d.start_battery_percent IS NULL AND d.start_fuel_percent IS NULL)
           OR (d.end_battery_percent IS NULL AND d.end_fuel_percent IS NULL))))`,
    [userId],
  );
  const snapshot = async (vin, from, to, order) => {
    const result = await pool.query(
      `SELECT battery_percent, fuel_percent, range_km FROM skoda_measurements
        WHERE user_id = $1 AND vin = $2 AND received_at BETWEEN $3 AND $4
          AND (battery_percent IS NOT NULL OR fuel_percent IS NOT NULL)
        ORDER BY received_at ${order} LIMIT 1`,
      [userId, vin, from, to],
    );
    return result.rows[0];
  };
  // Parkposition der Meldung: Adresse und, falls vorhanden, Koordinaten
  const place = async (vin, from, to, order) => {
    const result = await pool.query(
      `SELECT parking_address AS address, received_at AS at,
              NULLIF(raw #>> '{parkingPosition,gpsCoordinates,latitude}', '')::double precision AS lat,
              NULLIF(raw #>> '{parkingPosition,gpsCoordinates,longitude}', '')::double precision AS lon
         FROM skoda_measurements
        WHERE user_id = $1 AND vin = $2 AND received_at BETWEEN $3 AND $4
          AND NULLIF(btrim(parking_address), '') IS NOT NULL
        ORDER BY received_at ${order} LIMIT 1`,
      [userId, vin, from, to],
    );
    return result.rows[0];
  };
  const HOURS_12 = 12 * 60 * 60 * 1000;
  for (const trip of trips.rows) {
    const window = tripWindows(trip, HOURS_12);
    const start = await snapshot(trip.vin, ...window.start, "DESC");
    const end = await snapshot(trip.vin, ...window.end, "ASC");
    // Start und Ziel laut Fahrzeug nur ablegen; übernommen werden sie auf Wunsch (applyVehiclePlaces)
    const startPlace = await place(trip.vin, ...window.start, "DESC");
    const endPlace = await place(trip.vin, ...window.end, "ASC");
    await saveTripVehicleData(pool, trip.id, "skoda", {
      startBatteryPercent: start?.battery_percent,
      startFuelPercent: start?.fuel_percent,
      startRangeKm: start?.range_km,
      endBatteryPercent: end?.battery_percent,
      endFuelPercent: end?.fuel_percent,
      endRangeKm: end?.range_km,
      startAddress: startPlace?.address?.trim(), startLat: startPlace?.lat, startLon: startPlace?.lon, startPlaceAt: startPlace?.at,
      endAddress: endPlace?.address?.trim(), endLat: endPlace?.lat, endLon: endPlace?.lon, endPlaceAt: endPlace?.at,
    });
  }
}

export function tripWindows(trip, maxGap) {
  const startedAt = trip.started_at.getTime();
  const endedAt = trip.ended_at.getTime();
  return {
    start: [new Date(Math.max(startedAt - maxGap, trip.previous_end?.getTime() ?? 0)), trip.started_at],
    end: [trip.ended_at, new Date(Math.min(endedAt + maxGap, trip.next_start?.getTime() ?? Infinity))],
  };
}

/**
 * Orte laut Fahrzeug in die Fahrt übernehmen; die bisherigen Orte der App bleiben für „rückgängig“ gespeichert.
 * Gibt false zurück, wenn keine vorliegen.
 */
export async function applyVehiclePlaces(client, userId, tripId) {
  const trip = await client.query(
    `SELECT d.places_applied_at, t.start_address, t.start_lat, t.start_lon, t.end_address, t.end_lat, t.end_lon
       FROM trips t JOIN trip_vehicle_data d ON d.trip_id = t.id
      WHERE t.id = $1 AND t.user_id = $2 AND t.archived_at IS NULL
        AND (d.start_address IS NOT NULL OR d.end_address IS NOT NULL)`,
    [tripId, userId],
  );
  if (trip.rowCount === 0) return false;
  const before = trip.rows[0];
  // Nur beim ersten Mal sichern: ein zweiter Aufruf soll die Orte der App nicht überschreiben
  if (!before.places_applied_at) {
    await client.query(
      `UPDATE trip_vehicle_data SET places_applied_at = now(),
         app_start_address = $2, app_start_lat = $3, app_start_lon = $4,
         app_end_address = $5, app_end_lat = $6, app_end_lon = $7
       WHERE trip_id = $1`,
      [tripId, before.start_address, before.start_lat, before.start_lon, before.end_address, before.end_lat, before.end_lon],
    );
  }
  await client.query(
    `UPDATE trips t SET
        start_address = COALESCE(d.start_address, t.start_address),
        start_lat = CASE WHEN d.start_address IS NOT NULL THEN COALESCE(d.start_lat, t.start_lat) ELSE t.start_lat END,
        start_lon = CASE WHEN d.start_address IS NOT NULL THEN COALESCE(d.start_lon, t.start_lon) ELSE t.start_lon END,
        start_place_source = CASE WHEN d.start_address IS NOT NULL THEN 'skoda' ELSE t.start_place_source END,
        end_address = COALESCE(d.end_address, t.end_address),
        end_lat = CASE WHEN d.end_address IS NOT NULL THEN COALESCE(d.end_lat, t.end_lat) ELSE t.end_lat END,
        end_lon = CASE WHEN d.end_address IS NOT NULL THEN COALESCE(d.end_lon, t.end_lon) ELSE t.end_lon END,
        end_place_source = CASE WHEN d.end_address IS NOT NULL THEN 'skoda' ELSE t.end_place_source END,
        version = t.version + 1
       FROM trip_vehicle_data d
      WHERE d.trip_id = t.id AND t.id = $1 AND t.user_id = $2`,
    [tripId, userId],
  );
  return true;
}

/** Übernahme zurücknehmen; Orte, die danach von Hand geändert wurden, bleiben unberührt. */
export async function revertVehiclePlaces(client, userId, tripId) {
  const result = await client.query(
    `UPDATE trips t SET
        start_address = CASE WHEN t.start_place_source = 'skoda' THEN d.app_start_address ELSE t.start_address END,
        start_lat = CASE WHEN t.start_place_source = 'skoda' THEN d.app_start_lat ELSE t.start_lat END,
        start_lon = CASE WHEN t.start_place_source = 'skoda' THEN d.app_start_lon ELSE t.start_lon END,
        start_place_source = CASE WHEN t.start_place_source = 'skoda' THEN NULL ELSE t.start_place_source END,
        end_address = CASE WHEN t.end_place_source = 'skoda' THEN d.app_end_address ELSE t.end_address END,
        end_lat = CASE WHEN t.end_place_source = 'skoda' THEN d.app_end_lat ELSE t.end_lat END,
        end_lon = CASE WHEN t.end_place_source = 'skoda' THEN d.app_end_lon ELSE t.end_lon END,
        end_place_source = CASE WHEN t.end_place_source = 'skoda' THEN NULL ELSE t.end_place_source END,
        version = t.version + 1
       FROM trip_vehicle_data d
      WHERE d.trip_id = t.id AND t.id = $1 AND t.user_id = $2 AND t.archived_at IS NULL AND d.places_applied_at IS NOT NULL`,
    [tripId, userId],
  );
  if (result.rowCount === 0) return false;
  await client.query("UPDATE trip_vehicle_data SET places_applied_at = NULL WHERE trip_id = $1", [tripId]);
  return true;
}
