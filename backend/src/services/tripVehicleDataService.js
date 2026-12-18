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
 *
 * Aus diesen Meldungen kommen Orte, Tachostände und die gefahrene Strecke; die GPS-Punkte der App
 * bleiben die Strecke auf der Karte. Von Hand gesetzte Werte werden nie überschrieben.
 */
export async function matchSkodaTripData(userId) {
  const trips = await pool.query(
    `SELECT t.id, t.started_at, t.ended_at, t.vehicle_id, t.start_place_source, t.end_place_source,
            t.start_odometer_meters, t.end_odometer_meters, t.distance_meters,
            upper(replace(v.vin, ' ', '')) AS vin,
            (SELECT max(p.ended_at) FROM trips p WHERE p.vehicle_id = t.vehicle_id AND p.id <> t.id
                AND p.status <> 'cancelled' AND p.archived_at IS NULL AND p.ended_at <= t.started_at) AS previous_end,
            (SELECT min(n.started_at) FROM trips n WHERE n.vehicle_id = t.vehicle_id AND n.id <> t.id
                AND n.status <> 'cancelled' AND n.archived_at IS NULL AND n.started_at >= t.ended_at) AS next_start
       FROM trips t JOIN vehicles v ON v.id = t.vehicle_id
       LEFT JOIN trip_vehicle_data d ON d.trip_id = t.id
      WHERE t.user_id = $1 AND v.user_id = $1 AND v.vin IS NOT NULL
        AND t.status = 'completed' AND t.archived_at IS NULL AND t.ended_at > now() - interval '7 days'
        AND (d.trip_id IS NULL OR t.start_place_source IS NULL OR t.end_place_source IS NULL
             OR t.start_odometer_meters IS NULL OR t.end_odometer_meters IS NULL
             OR (d.source = 'skoda' AND (
              (d.start_battery_percent IS NULL AND d.start_fuel_percent IS NULL)
           OR (d.end_battery_percent IS NULL AND d.end_fuel_percent IS NULL))))`,
    [userId],
  );
  // Gemeint ist der Zeitpunkt, zu dem das Auto den Wert erfasst hat; fehlt er, der Eingang
  const measurement = async (columns, extra, vin, from, to, order) => {
    const result = await pool.query(
      `SELECT ${columns} FROM skoda_measurements
        WHERE user_id = $1 AND vin = $2 AND COALESCE(captured_at, received_at) BETWEEN $3 AND $4 ${extra}
        ORDER BY COALESCE(captured_at, received_at) ${order} LIMIT 1`,
      [userId, vin, from, to],
    );
    return result.rows[0];
  };
  const energy = (...args) => measurement("battery_percent, fuel_percent, range_km",
    "AND (battery_percent IS NOT NULL OR fuel_percent IS NOT NULL)", ...args);
  // Nur Meldungen mit Parkposition: Das Auto steht, der Tachostand ist also der echte Stand vor bzw. nach der
  // Fahrt – auch wenn die App zu spät startet oder zu früh endet (Bluetooth-Verzögerung).
  const odometer = (...args) => measurement("odometer_meters", "AND NULLIF(btrim(parking_address), '') IS NOT NULL", ...args);
  const place = (...args) => measurement(
    `parking_address AS address,
     NULLIF(raw #>> '{parkingPosition,gpsCoordinates,latitude}', '')::double precision AS lat,
     NULLIF(raw #>> '{parkingPosition,gpsCoordinates,longitude}', '')::double precision AS lon`,
    "AND NULLIF(btrim(parking_address), '') IS NOT NULL", ...args);
  const HOURS_12 = 12 * 60 * 60 * 1000;
  for (const trip of trips.rows) {
    const window = tripWindows(trip, HOURS_12);
    // Ein parkendes Auto meldet sich nicht neu: Position und Tachostand vor der Abfahrt dürfen älter sein
    const parked = tripWindows(trip, 72 * 60 * 60 * 1000).start;
    const [start, end] = await Promise.all([energy(trip.vin, ...window.start, "DESC"), energy(trip.vin, ...window.end, "ASC")]);
    // Start und Ziel: die Parkposition der API ersetzt die Orte der App
    for (const [column, source, range, order] of [["start", trip.start_place_source, parked, "DESC"], ["end", trip.end_place_source, window.end, "ASC"]]) {
      if (source) continue;
      const found = await place(trip.vin, ...range, order);
      if (!found) continue;
      await pool.query(
        `UPDATE trips SET ${column}_address = $2,
           ${column}_lat = COALESCE($3::double precision, ${column}_lat), ${column}_lon = COALESCE($4::double precision, ${column}_lon),
           ${column}_place_source = 'skoda'
         WHERE id = $1 AND ${column}_place_source IS NULL`,
        [trip.id, found.address.trim(), found.lat, found.lon],
      );
    }
    await applyOdometer(trip, await odometer(trip.vin, ...parked, "DESC"), await odometer(trip.vin, ...window.end, "ASC"));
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

/**
 * Gelesene Tachostände statt berechneter und, wenn beide Seiten von der API kommen, die
 * gefahrene Strecke als Differenz. Weicht sie stark von der GPS-Strecke ab, ist wahrscheinlich eine nicht
 * aufgezeichnete Fahrt dazwischen: dann bleibt die GPS-Strecke.
 */
/** Tacho-Differenz gegen GPS-Strecke prüfen: weicht sie stark ab, fehlt vermutlich eine nicht aufgezeichnete Fahrt. */
export function plausibleDrivenDistance(driven, gps) {
  return gps == null || gps === 0 || (driven >= gps * 0.6 - 500 && driven <= gps * 3 + 10_000);
}

async function applyOdometer(trip, start, end) {
  const startMeters = trip.start_odometer_meters ?? (start ? Number(start.odometer_meters) : null);
  const endMeters = trip.end_odometer_meters ?? (end ? Number(end.odometer_meters) : null);
  if (startMeters != null && endMeters != null && endMeters < startMeters) return;
  const fromApi = trip.start_odometer_meters == null && trip.end_odometer_meters == null && start && end;
  const driven = fromApi ? endMeters - startMeters : null;
  const gps = trip.distance_meters == null ? null : Number(trip.distance_meters);
  const plausible = driven != null && plausibleDrivenDistance(driven, gps);
  await pool.query(
    `UPDATE trips SET
        start_odometer_meters = COALESCE(start_odometer_meters, $2::bigint),
        end_odometer_meters = COALESCE(end_odometer_meters, $3::bigint),
        distance_meters = CASE WHEN $4::boolean THEN $5::bigint ELSE distance_meters END,
        distance_source = CASE WHEN $4::boolean THEN 'vehicle' ELSE distance_source END,
        version = version + 1
      WHERE id = $1 AND (start_odometer_meters IS NULL OR end_odometer_meters IS NULL)`,
    [trip.id, start ? Number(start.odometer_meters) : null, end ? Number(end.odometer_meters) : null, plausible, driven],
  );
}

export function tripWindows(trip, maxGap) {
  const startedAt = trip.started_at.getTime();
  const endedAt = trip.ended_at.getTime();
  return {
    start: [new Date(Math.max(startedAt - maxGap, trip.previous_end?.getTime() ?? 0)), trip.started_at],
    end: [trip.ended_at, new Date(Math.min(endedAt + maxGap, trip.next_start?.getTime() ?? Infinity))],
  };
}
