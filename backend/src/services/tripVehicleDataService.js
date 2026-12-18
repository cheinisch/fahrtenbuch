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
    `SELECT t.id, t.started_at, t.ended_at, t.vehicle_id, t.start_place_source, t.end_place_source, upper(replace(v.vin, ' ', '')) AS vin,
            (SELECT max(p.ended_at) FROM trips p WHERE p.vehicle_id = t.vehicle_id AND p.id <> t.id
                AND p.status <> 'cancelled' AND p.archived_at IS NULL AND p.ended_at <= t.started_at) AS previous_end,
            (SELECT min(n.started_at) FROM trips n WHERE n.vehicle_id = t.vehicle_id AND n.id <> t.id
                AND n.status <> 'cancelled' AND n.archived_at IS NULL AND n.started_at >= t.ended_at) AS next_start
       FROM trips t JOIN vehicles v ON v.id = t.vehicle_id
       LEFT JOIN trip_vehicle_data d ON d.trip_id = t.id
      WHERE t.user_id = $1 AND v.user_id = $1 AND v.vin IS NOT NULL
        AND t.status <> 'cancelled' AND t.archived_at IS NULL AND t.ended_at > now() - interval '7 days'
        AND (d.trip_id IS NULL OR t.start_place_source IS NULL OR t.end_place_source IS NULL OR (d.source = 'skoda' AND (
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
      `SELECT parking_address AS address,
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
    // Start und Ziel kommen von der Škoda-API, sobald sie eine Parkposition meldet; sie ersetzen
    // die Orte der App, außer sie wurden im Editor von Hand geändert
    for (const [side, column, source] of [["start", "start", trip.start_place_source], ["end", "end", trip.end_place_source]]) {
      if (source) continue;
      const found = side === "start" ? await place(trip.vin, ...window.start, "DESC") : await place(trip.vin, ...window.end, "ASC");
      if (!found) continue;
      await pool.query(
        `UPDATE trips SET ${column}_address = $2,
           ${column}_lat = COALESCE($3::double precision, ${column}_lat), ${column}_lon = COALESCE($4::double precision, ${column}_lon),
           ${column}_place_source = 'skoda'
         WHERE id = $1 AND ${column}_place_source IS NULL`,
        [trip.id, found.address.trim(), found.lat, found.lon],
      );
    }
    await saveTripVehicleData(pool, trip.id, "skoda", {
      startBatteryPercent: start?.battery_percent,
      startFuelPercent: start?.fuel_percent,
      startRangeKm: start?.range_km,
      endBatteryPercent: end?.battery_percent,
      endFuelPercent: end?.fuel_percent,
      endRangeKm: end?.range_km,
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
