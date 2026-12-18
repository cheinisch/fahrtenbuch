import { pool } from "../database/pool.js";
import { badRequest, notFound } from "../lib/errors.js";
import { DEFAULT_TIMEZONE } from "../lib/timezone.js";
import { uuidValue } from "../lib/validation.js";
import { decryptSecret, encryptSecret } from "../security/encryption.js";
import { matchSkodaTripData } from "./tripVehicleDataService.js";
import { storeReading } from "./vehicleReadingService.js";

// Offizielle API: https://public.api.connect.skoda-auto.cz/docs
const BASE_URL = process.env.SKODA_API_BASE_URL || "https://public.api.connect.skoda-auto.cz";
const VIN_PATTERN = /^[A-HJ-NPR-Z0-9]{17}$/;

async function connectionRow(userId) {
  const result = await pool.query(`SELECT * FROM user_skoda_connections WHERE user_id = $1`, [userId]);
  return result.rows[0] || null;
}

function mapConnection(row) {
  if (!row) return { connected: false };
  return {
    connected: true,
    username: row.username,
    apiKeyHint: row.api_key_hint,
    vins: row.vins,
    pollsPerHour: row.polls_per_hour,
    lastPollAt: row.last_poll_at,
    nextPollAt: row.next_poll_at,
    keyExpiresAt: row.key_expires_at,
    results: row.last_results,
  };
}

export function parseVins(value) {
  if (!Array.isArray(value)) throw badRequest("VALIDATION_ERROR", "vins muss eine Liste sein.");
  const vins = [...new Set(value.map((vin) => String(vin).trim().toUpperCase()).filter(Boolean))];
  if (vins.length === 0 || vins.length > 5) {
    throw badRequest("VALIDATION_ERROR", "Bitte 1 bis 5 Fahrgestellnummern angeben.");
  }
  const invalid = vins.find((vin) => !VIN_PATTERN.test(vin));
  if (invalid) throw badRequest("VALIDATION_ERROR", `Ungültige Fahrgestellnummer: ${invalid.slice(0, 30)}`);
  return vins;
}

export async function getSkodaConnection(userId) {
  return mapConnection(await connectionRow(userId));
}

/**
 * Zuordnung FIN → Fahrzeug. Verknüpft wird über vehicles.vin, damit Profil und
 * Fahrzeugeinstellungen denselben Stand zeigen. null löst die Zuordnung.
 */
export function parseAssignments(value, vins) {
  if (value == null) return [];
  if (typeof value !== "object" || Array.isArray(value)) {
    throw badRequest("VALIDATION_ERROR", "assignments muss ein Objekt sein.");
  }
  return Object.entries(value).map(([rawVin, vehicleId]) => {
    const vin = rawVin.trim().toUpperCase();
    if (!vins.includes(vin)) throw badRequest("VALIDATION_ERROR", "Zuordnung für eine nicht gespeicherte Fahrgestellnummer.");
    return [vin, vehicleId ? uuidValue(vehicleId, "vehicleId") : null];
  });
}

export async function assignVehicles(userId, assignments) {
  if (assignments.length === 0) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const [vin] of assignments) {
      await client.query(
        `UPDATE vehicles SET vin = NULL WHERE user_id = $1 AND upper(replace(vin, ' ', '')) = $2`,
        [userId, vin],
      );
    }
    for (const [vin, vehicleId] of assignments) {
      if (!vehicleId) continue;
      const updated = await client.query(
        `UPDATE vehicles SET vin = $3 WHERE id = $2 AND user_id = $1 AND archived_at IS NULL`,
        [userId, vehicleId, vin],
      );
      if (updated.rowCount === 0) throw notFound("VEHICLE_NOT_FOUND", "Das Fahrzeug wurde nicht gefunden.");
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Ohne neuen API-Key bleibt der gespeicherte erhalten. */
export async function saveSkodaConnection(userId, { username, apiKey, vins, pollsPerHour, assignments }) {
  const list = parseVins(vins);
  const links = parseAssignments(assignments, list);
  if (!Number.isInteger(pollsPerHour) || pollsPerHour < 1 || pollsPerHour > 20) {
    throw badRequest("VALIDATION_ERROR", "Das Abfrageintervall muss zwischen 1 und 20 pro Stunde liegen.");
  }
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  const existing = await connectionRow(userId);
  if (!key && !existing) throw badRequest("VALIDATION_ERROR", "Bitte einen API-Key angeben.");
  // Der Key landet in einem HTTP-Header
  if (key && !/^[\x21-\x7e]+$/.test(key)) throw badRequest("VALIDATION_ERROR", "Der API-Key enthält ungültige Zeichen.");

  await assignVehicles(userId, links);

  const result = await pool.query(
    `INSERT INTO user_skoda_connections
       (user_id, username, api_key_encrypted, api_key_hint, vins, polls_per_hour)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id) DO UPDATE SET
       username = EXCLUDED.username,
       api_key_encrypted = EXCLUDED.api_key_encrypted,
       api_key_hint = EXCLUDED.api_key_hint,
       vins = EXCLUDED.vins,
       polls_per_hour = EXCLUDED.polls_per_hour,
       next_poll_at = now(),
       updated_at = now()
     RETURNING *`,
    [
      userId,
      username || null,
      key ? encryptSecret(key) : existing.api_key_encrypted,
      key ? key.slice(-4) : existing.api_key_hint,
      list,
      pollsPerHour,
    ],
  );
  return mapConnection(result.rows[0]);
}

export async function deleteSkodaConnection(userId) {
  await pool.query(`DELETE FROM skoda_measurements WHERE user_id = $1`, [userId]);
  await pool.query(`DELETE FROM user_skoda_connections WHERE user_id = $1`, [userId]);
}

/** Akku-, Tankstand und Reichweite; fehlt je nach Antrieb ganz oder teilweise. */
export function parseEnergy(vehicle) {
  const number = (value, maximum) =>
    (typeof value === "number" && value >= 0 && value <= maximum ? Math.round(value) : null);
  const battery = vehicle?.charging?.status?.battery;
  const fuel = vehicle?.fuelStatus;
  const engines = [fuel?.primaryEngineRange, fuel?.secondaryEngineRange];
  const first = (key) => engines.map((engine) => engine?.[key]).find((value) => value != null);
  const meters = battery?.remainingCruisingRangeInMeters;
  return {
    batteryPercent: number(battery?.stateOfChargeInPercent ?? first("currentSoCInPercent"), 100),
    fuelPercent: number(first("currentFuelLevelInPercent"), 100),
    rangeKm: number(fuel?.totalRangeInKm ?? (typeof meters === "number" ? meters / 1000 : null), 5000),
  };
}

async function fetchOdometer(vin, apiKey, include = "odometer,parkingPosition,charging,fuelStatus") {
  let response;
  try {
    response = await fetch(`${BASE_URL}/api/v1/vehicles/${encodeURIComponent(vin)}?include=${include}`, {
      headers: { "X-API-Key": apiKey, Accept: "application/json, application/problem+json" },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { status: "unreachable" };
  }
  const expiresAt = new Date(response.headers.get("X-API-Key-Expires-At") || "");
  const meta = { keyExpiresAt: Number.isNaN(expiresAt.getTime()) ? null : expiresAt };
  // Lehnt die API die Zusatzdaten ab, zählt weiterhin der Kilometerstand
  if (response.status === 400 && include.includes("charging")) return fetchOdometer(vin, apiKey, "odometer,parkingPosition");
  if (response.status === 401) return { ...meta, status: "unauthorized" };
  if (response.status === 403) return { ...meta, status: "forbidden" };
  if (response.status === 429) {
    return { ...meta, status: "rate_limited", retryAfter: Number(response.headers.get("Retry-After")) || 3600 };
  }
  if (!response.ok) return { ...meta, status: "error", httpStatus: response.status };

  const body = await response.json().catch(() => null);
  const odometer = body?.vehicle?.odometer;
  const km = Number(odometer?.mileageInKm ?? NaN);
  if (!Number.isFinite(km) || km < 0 || km > 10_000_000) return { ...meta, status: "no_odometer" };
  const captured = new Date(odometer.carCapturedTimestamp || Date.now());
  const parking = body.vehicle.parkingPosition ?? null;
  const reported = new Date(odometer.carCapturedTimestamp || "");
  return {
    measurement: {
      capturedAt: Number.isNaN(reported.getTime()) ? null : reported,
      meters: Math.round(km * 1000),
      parkingState: typeof parking?.state === "string" ? parking.state : null,
      parkingAddress: typeof parking?.formattedAddress === "string" ? parking.formattedAddress : null,
      ...parseEnergy(body.vehicle),
      raw: { odometer, parkingPosition: parking, charging: body.vehicle.charging?.status ?? null, fuelStatus: body.vehicle.fuelStatus ?? null },
    },
    ...meta,
    status: "ok",
    odometerKm: km,
    capturedAt: Number.isNaN(captured.getTime()) || captured > new Date() ? new Date() : captured,
  };
}

/** Unveränderte Meldungen (parkendes Auto) werden nicht doppelt protokolliert. */
async function logMeasurement(userId, vin, m) {
  await pool.query(
    `INSERT INTO skoda_measurements
       (user_id, vin, captured_at, odometer_meters, parking_state, parking_address, raw,
        battery_percent, fuel_percent, range_km)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
     ON CONFLICT DO NOTHING`,
    [userId, vin, m.capturedAt, m.meters, m.parkingState, m.parkingAddress, JSON.stringify(m.raw),
      m.batteryPercent, m.fuelPercent, m.rangeKm],
  );
}

export async function listSkodaMeasurements(userId, limit = 500) {
  const result = await pool.query(
    `SELECT vin, captured_at, received_at, odometer_meters, parking_state, parking_address, raw
       FROM skoda_measurements WHERE user_id = $1 ORDER BY received_at DESC LIMIT $2`,
    [userId, limit],
  );
  return result.rows.map((row) => ({
    vin: row.vin,
    capturedAt: row.captured_at,
    receivedAt: row.received_at,
    odometerKm: Number(row.odometer_meters) / 1000,
    parkingState: row.parking_state,
    parkingAddress: row.parking_address,
    raw: row.raw,
  }));
}

/** Alle Fahrzeuge der Verbindung abfragen und das Ergebnis vermerken. */
export async function pollSkodaConnection(userId) {
  const row = await connectionRow(userId);
  if (!row) throw notFound("SKODA_NOT_CONNECTED", "Es ist keine Škoda-Verbindung eingerichtet.");
  const apiKey = decryptSecret(row.api_key_encrypted);

  const results = [];
  let keyExpiresAt = null;
  let retryAfter = 0;
  for (const vin of row.vins) {
    const { keyExpiresAt: expires, retryAfter: wait, capturedAt, measurement, ...result } = await fetchOdometer(vin, apiKey);
    if (measurement) await logMeasurement(userId, vin, measurement);
    keyExpiresAt = expires || keyExpiresAt;
    retryAfter = Math.max(retryAfter, wait || 0);
    if (result.status === "ok") {
      result.status = await storeReading(userId, vin, result.odometerKm, capturedAt);
      result.capturedAt = capturedAt.toISOString();
    }
    // Letzte erfolgreiche Messung behalten, auch wenn diese Abfrage fehlschlug
    const previous = row.last_results.find((entry) => entry.vin === vin);
    const measured = result.status === "ok" || result.status === "unchanged";
    results.push({
      vin,
      ...result,
      lastSuccessAt: measured ? result.capturedAt : previous?.lastSuccessAt ?? null,
      lastOdometerKm: measured ? result.odometerKm : previous?.lastOdometerKm ?? null,
    });
  }

  // Ein Fehler beim Zuordnen darf die Abfrage nicht scheitern lassen
  await matchSkodaTripData(userId).catch((error) => console.error("Škoda-Fahrtdaten:", error.message));

  const updated = await pool.query(
    `UPDATE user_skoda_connections
        SET last_poll_at = now(), last_results = $2::jsonb,
            key_expires_at = COALESCE($3, key_expires_at),
            next_poll_at = GREATEST(next_poll_at, now() + make_interval(secs => $4))
      WHERE user_id = $1 RETURNING *`,
    [userId, JSON.stringify(results), keyExpiresAt, retryAfter],
  );
  return mapConnection(updated.rows[0]);
}

/** Fällige Verbindungen reservieren (nächster Termin) und als Job einreihen. */
export async function scheduleDueSkodaPolls(enqueue) {
  // Zusätzlich zum Intervall immer um 00:01 Ortszeit: Stand zum Tagesbeginn
  const due = await pool.query(
    `UPDATE user_skoda_connections c
        SET next_poll_at = LEAST(
          now() + make_interval(secs => 3600.0 / c.polls_per_hour),
          (date_trunc('day', (now() AT TIME ZONE COALESCE(u.timezone, $1)) - interval '1 minute')
             + interval '1 day 1 minute') AT TIME ZONE COALESCE(u.timezone, $1)
        )
       FROM users u
      WHERE u.id = c.user_id AND c.next_poll_at <= now()
      RETURNING c.user_id`,
    [DEFAULT_TIMEZONE],
  );
  for (const row of due.rows) await enqueue("skoda.poll", { userId: row.user_id });
  return due.rowCount;
}

/**
 * Kurz nach dem Ende einer Fahrt Tachostand und Position abfragen, damit die Endmeldung nicht erst beim
 * nächsten Intervall eintrifft. Nur für Fahrzeuge, deren VIN mit der Verbindung abgefragt wird.
 */
export async function pollSkodaAfterTrip(userId, vehicleId) {
  const result = await pool.query(
    `SELECT 1 FROM user_skoda_connections c, vehicles v
      WHERE c.user_id = $1 AND v.id = $2 AND v.vin IS NOT NULL
        AND upper(replace(v.vin, ' ', '')) = ANY (SELECT upper(x) FROM unnest(c.vins) AS x)`,
    [userId, vehicleId],
  );
  if (result.rowCount > 0) await pollSkodaConnection(userId);
}
