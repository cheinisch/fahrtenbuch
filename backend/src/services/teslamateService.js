import { pool } from "../database/pool.js";
import { badRequest, notFound, serviceUnavailable } from "../lib/errors.js";
import { dateQuery, uuidValue } from "../lib/validation.js";
import { decryptSecret, encryptSecret } from "../security/encryption.js";
import { plausibleDrivenDistance, saveTripVehicleData } from "./tripVehicleDataService.js";

// TeslaMateApi: https://github.com/tobiasehlert/teslamateapi
const TIMEOUT_MS = 15_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const KM_PER_MILE = 1.609344;
// Frische Fahrten warten, damit die App ihre eigene Aufzeichnung zuerst hochladen kann
const MIN_AGE_MS = 60 * 60 * 1000;
// Überlappung beim erneuten Abruf, falls TeslaMate eine Fahrt erst spät abschließt
const RESYNC_MS = 7 * 24 * 60 * 60 * 1000;
// So nah müssen Beginn und Ende liegen, um Tachostände in eine vorhandene Fahrt zu übernehmen
const MATCH_MS = 10 * 60 * 1000;

function normalizeBaseUrl(input) {
  let url;
  try {
    url = new URL(String(input ?? "").trim());
  } catch {
    throw badRequest("VALIDATION_ERROR", "Die TeslaMateApi-Adresse ist keine gültige URL.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw badRequest("VALIDATION_ERROR", "Die Adresse muss mit http:// oder https:// beginnen und darf keine Zugangsdaten enthalten.");
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\/api(\/v1)?$/i, "");
  return `${url.origin}${path}`;
}

/** Mit Benutzername Basic-Auth (Reverse-Proxy), sonst Bearer-Token; beides optional. */
async function request({ baseUrl, username, secret }, path, params = {}) {
  const url = new URL(`${baseUrl}/api/v1/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const headers = { Accept: "application/json", "User-Agent": "Fahrtenbuch/1.0" };
  if (username) headers.Authorization = `Basic ${Buffer.from(`${username}:${secret || ""}`).toString("base64")}`;
  else if (secret) headers.Authorization = `Bearer ${secret}`;
  let body;
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 401 || response.status === 403) {
      throw badRequest("TESLAMATE_UNAUTHORIZED", "TeslaMateApi hat die Zugangsdaten abgelehnt.");
    }
    if (!response.ok) throw serviceUnavailable("TESLAMATE_ERROR", `TeslaMateApi antwortete mit HTTP ${response.status}.`);
    body = await response.json();
  } catch (error) {
    if (error.status) throw error;
    const reason = error.name === "TimeoutError" ? "Zeitüberschreitung" : (error.cause?.code || "ungültige Antwort");
    throw serviceUnavailable("TESLAMATE_UNREACHABLE", `TeslaMateApi ist nicht erreichbar (${reason}).`);
  }
  // Fehler kommen mit HTTP 200 und einem Feld "error"
  if (!body?.data) throw serviceUnavailable("TESLAMATE_ERROR", "TeslaMateApi hat keine Daten geliefert.");
  return body.data;
}

async function fetchCars(access) {
  const data = await request(access, "cars");
  return (data.cars || []).map((car) => ({
    carId: Number(car.car_id),
    name: String(car.name || car.car_details?.model || `Auto ${car.car_id}`).slice(0, 100),
    vin: String(car.car_details?.vin || "").toUpperCase().slice(0, 17) || null,
  }));
}

async function connectionRow(userId) {
  const result = await pool.query(
    `SELECT *, import_from::text AS import_from_date FROM user_teslamate_connections WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0] || null;
}

function mapConnection(row) {
  if (!row) return { connected: false };
  return {
    connected: true,
    baseUrl: row.base_url,
    username: row.username,
    hasSecret: Boolean(row.secret_encrypted),
    importFrom: row.import_from_date,
    cars: row.cars.map((car) => ({ ...car, vehicleId: row.assignments[car.carId] ?? null })),
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
    lastResult: row.last_result,
  };
}

export async function getTeslamateConnection(userId) {
  return mapConnection(await connectionRow(userId));
}

/**
 * Prüft die Zugangsdaten durch Abruf der Autos. Ohne neues Passwort bleibt das
 * gespeicherte erhalten, solange die Adresse gleich bleibt (sonst ginge es an einen
 * anderen Server).
 */
export async function saveTeslamateConnection(userId, { baseUrl, username, secret, importFrom, assignments }) {
  const url = normalizeBaseUrl(baseUrl);
  const from = dateQuery(importFrom, "importFrom")
    ?? new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const user = typeof username === "string" ? username.trim().slice(0, 200) : "";
  const existing = await connectionRow(userId);
  let password = typeof secret === "string" ? secret.trim() : "";
  if (!password && existing?.secret_encrypted && existing.base_url === url) {
    password = decryptSecret(existing.secret_encrypted);
  }
  // Bearer-Token landen unverändert in einem HTTP-Header
  if (!user && password && !/^[\x21-\x7e]+$/.test(password)) {
    throw badRequest("VALIDATION_ERROR", "Der API-Token enthält ungültige Zeichen.");
  }
  const cars = await fetchCars({ baseUrl: url, username: user, secret: password });

  if (assignments != null && (typeof assignments !== "object" || Array.isArray(assignments))) {
    throw badRequest("VALIDATION_ERROR", "assignments muss ein Objekt sein.");
  }
  const owned = await pool.query(
    `SELECT id, upper(replace(vin, ' ', '')) AS vin FROM vehicles WHERE user_id = $1 AND archived_at IS NULL`,
    [userId],
  );
  const links = {};
  for (const car of cars) {
    const chosen = assignments?.[car.carId];
    if (chosen) {
      const vehicleId = uuidValue(chosen, "vehicleId");
      if (!owned.rows.some((vehicle) => vehicle.id === vehicleId)) {
        throw notFound("VEHICLE_NOT_FOUND", "Das Fahrzeug wurde nicht gefunden.");
      }
      links[car.carId] = vehicleId;
    } else if (chosen === undefined) {
      // Ohne Angabe: bisherige Zuordnung, sonst über die Fahrgestellnummer
      const previous = existing?.base_url === url ? existing.assignments[car.carId] : null;
      const match = previous ?? (car.vin ? owned.rows.find((vehicle) => vehicle.vin === car.vin)?.id : null);
      if (match) links[car.carId] = match;
    }
  }

  // Neue Zuordnung oder anderer Zeitraum: beim nächsten Lauf alles ab import_from holen
  const changed = !existing || existing.base_url !== url || existing.import_from_date !== from
    || Object.entries(links).some(([carId, vehicleId]) => existing.assignments[carId] !== vehicleId);

  await pool.query(
    `INSERT INTO user_teslamate_connections
       (user_id, base_url, username, secret_encrypted, import_from, cars, assignments)
     VALUES ($1, $2, $3, $4, $5::date, $6::jsonb, $7::jsonb)
     ON CONFLICT (user_id) DO UPDATE SET
       base_url = EXCLUDED.base_url,
       username = EXCLUDED.username,
       secret_encrypted = EXCLUDED.secret_encrypted,
       import_from = EXCLUDED.import_from,
       cars = EXCLUDED.cars,
       assignments = EXCLUDED.assignments,
       last_sync_at = CASE WHEN $8 THEN NULL ELSE user_teslamate_connections.last_sync_at END,
       last_error = NULL,
       next_sync_at = now(),
       updated_at = now()`,
    [userId, url, user || null, password ? encryptSecret(password) : null, from,
      JSON.stringify(cars), JSON.stringify(links), changed],
  );
  return getTeslamateConnection(userId);
}

export async function deleteTeslamateConnection(userId) {
  // teslamate_imports bleibt, damit ein erneutes Verbinden nichts doppelt anlegt
  await pool.query(`DELETE FROM user_teslamate_connections WHERE user_id = $1`, [userId]);
}

/** Zusatzdaten einer Fahrt; Einheiten richten sich nach den TeslaMate-Einstellungen. */
export function parseDriveData(drive, units) {
  const factor = units?.unit_of_length === "mi" ? KM_PER_MILE : 1;
  const number = (value, minimum, maximum) =>
    (typeof value === "number" && value >= minimum && value <= maximum ? value : null);
  const round = (value, digits = 0) => (value == null ? null : Number(value.toFixed(digits)));
  const speed = (value) => { const v = number(value, 0, 500); return v == null ? null : round(v * factor, 1); };
  const range = (value) => { const v = number(value, 0, 3000); return v == null ? null : round(v * factor); };
  const battery = drive.battery_details || {};
  let temperature = number(drive.outside_temp_avg, -80, 150);
  if (temperature != null && units?.unit_of_temperature === "F") temperature = ((temperature - 32) * 5) / 9;
  return {
    startBatteryPercent: round(number(battery.start_usable_battery_level ?? battery.start_battery_level, 0, 100)),
    endBatteryPercent: round(number(battery.end_usable_battery_level ?? battery.end_battery_level, 0, 100)),
    startRangeKm: range(drive.range_rated?.start_range),
    endRangeKm: range(drive.range_rated?.end_range),
    energyKwh: round(number(drive.energy_consumed_net, 0, 10_000), 2),
    speedAvgKmh: speed(drive.speed_avg),
    speedMaxKmh: speed(drive.speed_max),
    outsideTempC: temperature == null ? null : round(temperature, 1),
  };
}

async function fetchDrives(access, carId, startDate) {
  const drives = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const data = await request(access, `cars/${carId}/drives`, { startDate, page, show: PAGE_SIZE });
    const factor = data.units?.unit_of_length === "mi" ? KM_PER_MILE : 1;
    const list = data.drives || [];
    for (const drive of list) {
      const meters = (value) => (Number.isFinite(value) && value >= 0 ? Math.round(value * factor * 1000) : null);
      drives.push({
        driveId: Number(drive.drive_id),
        startedAt: new Date(drive.start_date),
        endedAt: new Date(drive.end_date),
        startAddress: drive.start_address || null,
        endAddress: drive.end_address || null,
        startOdometer: meters(drive.odometer_details?.odometer_start),
        endOdometer: meters(drive.odometer_details?.odometer_end),
        distance: meters(drive.odometer_details?.odometer_distance),
        data: parseDriveData(drive, data.units),
      });
    }
    if (list.length < PAGE_SIZE) return drives.reverse();
  }
  throw serviceUnavailable("TESLAMATE_ERROR", "Zu viele Fahrten. Bitte ein späteres Startdatum wählen.");
}

/** Legt die Fahrt an oder ergänzt bei einer schon vorhandenen die Tachostände. */
/**
 * Zugeordnete App-Fahrt: Orte, Tachostände und gefahrene Strecke direkt aus TeslaMate übernehmen. Von Hand
 * gesetzte Werte bleiben; die Strecke nur, wenn sie zur GPS-Strecke passt (sonst fehlt eine Fahrt dazwischen).
 */
export async function applyDriveValues(client, trip, drive) {
  const hasOdometer = drive.startOdometer != null && drive.endOdometer != null && drive.endOdometer >= drive.startOdometer;
  const fromApi = hasOdometer && trip.start_odometer_meters == null && trip.end_odometer_meters == null;
  const driven = fromApi ? drive.endOdometer - drive.startOdometer : null;
  const gps = trip.distance_meters == null ? null : Number(trip.distance_meters);
  const useDistance = driven != null && plausibleDrivenDistance(driven, gps);
  await client.query(
    `UPDATE trips SET
        start_address = CASE WHEN start_place_source IS NULL AND $2::text IS NOT NULL THEN $2 ELSE start_address END,
        end_address = CASE WHEN end_place_source IS NULL AND $3::text IS NOT NULL THEN $3 ELSE end_address END,
        start_place_source = CASE WHEN start_place_source IS NULL AND $2::text IS NOT NULL THEN 'teslamate' ELSE start_place_source END,
        end_place_source = CASE WHEN end_place_source IS NULL AND $3::text IS NOT NULL THEN 'teslamate' ELSE end_place_source END,
        start_odometer_meters = COALESCE(start_odometer_meters, $4::bigint),
        end_odometer_meters = COALESCE(end_odometer_meters, $5::bigint),
        distance_meters = CASE WHEN $6::boolean THEN $7::bigint ELSE distance_meters END,
        distance_source = CASE WHEN $6::boolean THEN 'vehicle' ELSE distance_source END,
        version = version + 1
      WHERE id = $1`,
    [trip.id, drive.startAddress, drive.endAddress, hasOdometer ? Math.round(drive.startOdometer) : null,
      hasOdometer ? Math.round(drive.endOdometer) : null, useDistance, driven == null ? null : Math.round(driven)],
  );
}

async function importDrive(userId, baseUrl, carId, vehicleId, drive) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const claimed = await client.query(
      `INSERT INTO teslamate_imports (user_id, base_url, car_id, drive_id)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING drive_id`,
      [userId, baseUrl, carId, drive.driveId],
    );
    if (claimed.rowCount === 0) {
      // Bereits importiert: nur fehlende Fahrzeugdaten nachtragen
      const known = await client.query(
        `SELECT t.id FROM teslamate_imports i JOIN trips t ON t.id = i.trip_id
          WHERE i.user_id = $1 AND i.base_url = $2 AND i.car_id = $3 AND i.drive_id = $4 AND t.user_id = $1
            AND abs(extract(epoch FROM t.started_at - $5::timestamptz)) <= $6
            AND abs(extract(epoch FROM t.ended_at - $7::timestamptz)) <= $6`,
        [userId, baseUrl, carId, drive.driveId, drive.startedAt, MATCH_MS / 1000, drive.endedAt],
      );
      if (known.rowCount) await saveTripVehicleData(client, known.rows[0].id, "teslamate", drive.data);
      await client.query("COMMIT");
      return "known";
    }
    const overlapping = await client.query(
      `SELECT id, user_id, started_at, ended_at, start_odometer_meters, end_odometer_meters, distance_meters FROM trips
        WHERE vehicle_id = $1 AND status <> 'cancelled' AND archived_at IS NULL
          AND started_at < $3 AND COALESCE(ended_at, now()) > $2`,
      [vehicleId, drive.startedAt, drive.endedAt],
    );
    let tripId;
    let outcome;
    if (overlapping.rowCount) {
      const trip = overlapping.rows[0];
      tripId = trip.id;
      outcome = "matched";
      const same = overlapping.rowCount === 1 && trip.user_id === userId && trip.ended_at
        && Math.abs(trip.started_at - drive.startedAt) <= MATCH_MS
        && Math.abs(trip.ended_at - drive.endedAt) <= MATCH_MS;
      if (same) await saveTripVehicleData(client, tripId, "teslamate", drive.data);
      if (same) await applyDriveValues(client, trip, drive);
    } else {
      const created = await client.query(
        `INSERT INTO trips (user_id, vehicle_id, type, status, started_at, ended_at, start_address, end_address,
           distance_meters, duration_seconds, start_odometer_meters, end_odometer_meters, notes, source, completed_at)
         VALUES ($1, $2, 'unclassified', 'completed', $3, $4, $5, $6, $7, $8, $9, $10, 'TeslaMate-Import', 'import', now())
         RETURNING id`,
        [userId, vehicleId, drive.startedAt, drive.endedAt, drive.startAddress, drive.endAddress, drive.distance,
          Math.max(0, Math.round((drive.endedAt - drive.startedAt) / 1000)), drive.startOdometer, drive.endOdometer],
      );
      tripId = created.rows[0].id;
      outcome = "imported";
      await saveTripVehicleData(client, tripId, "teslamate", drive.data);
    }
    await client.query(
      `UPDATE teslamate_imports SET trip_id = $5 WHERE user_id = $1 AND base_url = $2 AND car_id = $3 AND drive_id = $4`,
      [userId, baseUrl, carId, drive.driveId, tripId],
    );
    await client.query("COMMIT");
    return outcome;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function syncTeslamateConnection(userId) {
  const row = await connectionRow(userId);
  if (!row) throw notFound("TESLAMATE_NOT_CONNECTED", "Es ist keine TeslaMate-Verbindung eingerichtet.");
  const access = {
    baseUrl: row.base_url,
    username: row.username,
    secret: row.secret_encrypted ? decryptSecret(row.secret_encrypted) : "",
  };
  const startedAt = new Date();
  // Datum ohne Zone versteht TeslaMateApi in seiner eigenen Zeitzone
  const since = row.last_sync_at
    ? new Date(row.last_sync_at.getTime() - RESYNC_MS).toISOString()
    : `${row.import_from_date} 00:00:00`;
  const result = { imported: 0, matched: 0 };
  try {
    for (const [carId, vehicleId] of Object.entries(row.assignments)) {
      const owned = await pool.query(
        `SELECT 1 FROM vehicles WHERE id = $1 AND user_id = $2 AND archived_at IS NULL`,
        [vehicleId, userId],
      );
      if (!owned.rowCount) continue;
      for (const drive of await fetchDrives(access, Number(carId), since)) {
        if (Number.isNaN(drive.startedAt.getTime()) || !(drive.endedAt >= drive.startedAt)) continue;
        if (startedAt - drive.endedAt < MIN_AGE_MS) continue;
        const outcome = await importDrive(userId, row.base_url, Number(carId), vehicleId, drive);
        if (outcome !== "known") result[outcome] += 1;
      }
    }
  } catch (error) {
    await pool.query(`UPDATE user_teslamate_connections SET last_error = $2 WHERE user_id = $1`, [
      userId, error.status ? error.message : "Import fehlgeschlagen.",
    ]);
    throw error;
  }
  await pool.query(
    `UPDATE user_teslamate_connections
        SET last_sync_at = $2, last_error = NULL, last_result = $3::jsonb WHERE user_id = $1`,
    [userId, startedAt, JSON.stringify(result)],
  );
  return getTeslamateConnection(userId);
}

export async function scheduleDueTeslamateSyncs(enqueue) {
  const due = await pool.query(
    `UPDATE user_teslamate_connections SET next_sync_at = now() + interval '1 hour'
      WHERE next_sync_at <= now() AND assignments <> '{}'::jsonb RETURNING user_id`,
  );
  for (const row of due.rows) await enqueue("teslamate.sync", { userId: row.user_id });
  return due.rowCount;
}
