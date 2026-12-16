import { createHash, randomBytes } from "node:crypto";

import { pool } from "../database/pool.js";
import { ApiError, badRequest, notFound, serviceUnavailable } from "../lib/errors.js";
import { DEFAULT_TIMEZONE } from "../lib/timezone.js";
import { decryptSecret, encryptSecret } from "../security/encryption.js";
import { assignVehicles, parseAssignments } from "./skodaService.js";
import { storeReading } from "./vehicleReadingService.js";

// BMW CarData: https://bmw-cardata.bmwgroup.com/customer/public/api-documentation
const AUTH_URL = process.env.BMW_AUTH_BASE_URL || "https://customer.bmwgroup.com/gcdm/oauth";
const API_URL = process.env.BMW_API_BASE_URL || "https://api-cardata.bmwgroup.com";
const SCOPE = "authenticate_user openid cardata:api:read";
const ODOMETER = "vehicle.vehicle.travelledDistance";
const CONTAINER_NAME = "Fahrtenbuch";
const TIMEOUT_MS = 15_000;
// Etwas Reserve zum Tageslimit für „Jetzt abfragen“ und den Abruf um 00:01
const SCHEDULED_CALLS_PER_DAY = 40;
const MAX_VEHICLES = 5;

async function send(url, options) {
  try {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = await response.json().catch(() => null);
    return { status: response.status, ok: response.ok, body };
  } catch (error) {
    const reason = error.name === "TimeoutError" ? "Zeitüberschreitung" : (error.cause?.code || "Netzwerkfehler");
    throw serviceUnavailable("BMW_UNREACHABLE", `BMW ist nicht erreichbar (${reason}).`);
  }
}

const authRequest = (path, params) => send(`${AUTH_URL}/${path}`, {
  method: "POST",
  headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(params).toString(),
});

async function apiRequest(accessToken, path, body) {
  const response = await send(`${API_URL}${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
      "x-version": "v1",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 429) throw new ApiError(429, "BMW_RATE_LIMITED", "Das Tageslimit von BMW ist erreicht.");
  if (response.status === 401 || response.status === 403) {
    throw badRequest("BMW_UNAUTHORIZED", "BMW hat den Zugriff abgelehnt. Bitte prüfe, ob die CarData API für die Client-ID freigeschaltet ist.");
  }
  if (!response.ok) throw serviceUnavailable("BMW_ERROR", `BMW antwortete mit HTTP ${response.status}.`);
  return response.body;
}

const listOf = (payload, ...keys) =>
  (Array.isArray(payload) ? payload : keys.map((key) => payload?.[key]).find(Array.isArray) || []);

async function connectionRow(userId, client = pool, lock = "") {
  const result = await client.query(`SELECT * FROM user_bmw_connections WHERE user_id = $1 ${lock}`, [userId]);
  return result.rows[0] || null;
}

function mapConnection(row) {
  if (!row) return { connected: false, pending: null };
  const pending = row.device_code_encrypted && row.device_expires_at > new Date()
    ? { userCode: row.user_code, verificationUrl: row.verification_url, expiresAt: row.device_expires_at }
    : null;
  return {
    connected: Boolean(row.refresh_token_encrypted),
    pending,
    clientId: row.client_id,
    vins: row.vins,
    pollsPerDay: row.polls_per_day,
    lastPollAt: row.last_poll_at,
    lastError: row.last_error,
    results: row.last_results,
  };
}

export async function getBmwConnection(userId) {
  return mapConnection(await connectionRow(userId));
}

/** Schritt 1: Code anfordern, den der Nutzer bei BMW bestätigt. */
export async function startBmwAuth(userId, { clientId }) {
  const id = String(clientId ?? "").trim();
  if (!/^[A-Za-z0-9-]{8,100}$/.test(id)) throw badRequest("VALIDATION_ERROR", "Bitte eine gültige Client-ID angeben.");
  const verifier = randomBytes(48).toString("base64url");
  const { ok, body } = await authRequest("device/code", {
    client_id: id,
    response_type: "device_code",
    scope: SCOPE,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  if (!ok || !body?.device_code) {
    throw badRequest("BMW_AUTH_FAILED", "BMW hat die Client-ID abgelehnt.");
  }
  const url = String(body.verification_uri_complete || body.verification_uri || "");
  // Die Adresse wird als Link angezeigt
  if (!url.startsWith("https://")) throw serviceUnavailable("BMW_ERROR", "BMW hat keine gültige Anmeldeadresse geliefert.");
  await pool.query(
    `INSERT INTO user_bmw_connections
       (user_id, client_id, device_code_encrypted, code_verifier_encrypted, user_code, verification_url, device_expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))
     ON CONFLICT (user_id) DO UPDATE SET
       client_id = EXCLUDED.client_id,
       device_code_encrypted = EXCLUDED.device_code_encrypted,
       code_verifier_encrypted = EXCLUDED.code_verifier_encrypted,
       user_code = EXCLUDED.user_code,
       verification_url = EXCLUDED.verification_url,
       device_expires_at = EXCLUDED.device_expires_at,
       updated_at = now()`,
    [userId, id, encryptSecret(body.device_code), encryptSecret(verifier), String(body.user_code || ""), url,
      Number(body.expires_in) || 600],
  );
  return getBmwConnection(userId);
}

async function saveTokens(client, userId, tokens) {
  await client.query(
    `UPDATE user_bmw_connections SET access_token_encrypted = $2, refresh_token_encrypted = $3,
       access_expires_at = now() + make_interval(secs => $4), updated_at = now() WHERE user_id = $1`,
    [userId, encryptSecret(tokens.access_token), encryptSecret(tokens.refresh_token), Number(tokens.expires_in) || 3600],
  );
}

async function ensureContainer(accessToken) {
  const existing = listOf(await apiRequest(accessToken, "/customers/containers"), "containers", "items")
    .find((entry) => entry.name === CONTAINER_NAME);
  if (existing?.containerId) return existing.containerId;
  const created = await apiRequest(accessToken, "/customers/containers", {
    name: CONTAINER_NAME,
    purpose: "Kilometerstand",
    technicalDescriptors: [ODOMETER],
  });
  if (!created?.containerId) throw serviceUnavailable("BMW_ERROR", "BMW hat keinen Container angelegt.");
  return created.containerId;
}

/** Schritt 2: nach der Bestätigung Tokens holen, Fahrzeuge und Container einrichten. */
export async function completeBmwAuth(userId) {
  const row = await connectionRow(userId);
  if (!row?.device_code_encrypted || row.device_expires_at <= new Date()) {
    throw badRequest("BMW_AUTH_EXPIRED", "Die Anmeldung ist abgelaufen. Bitte fordere einen neuen Code an.");
  }
  const { ok, body } = await authRequest("token", {
    client_id: row.client_id,
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: decryptSecret(row.device_code_encrypted),
    code_verifier: decryptSecret(row.code_verifier_encrypted),
  });
  if (body?.error === "authorization_pending" || body?.error === "slow_down") {
    throw badRequest("BMW_AUTH_PENDING", "BMW hat die Anmeldung noch nicht bestätigt.");
  }
  if (!ok || !body?.access_token || !body?.refresh_token) {
    throw badRequest("BMW_AUTH_FAILED", "Die Anmeldung bei BMW ist fehlgeschlagen. Bitte fordere einen neuen Code an.");
  }
  // Tokens sofort sichern: der Code lässt sich nur einmal einlösen
  await saveTokens(pool, userId, body);
  await pool.query(
    `UPDATE user_bmw_connections SET device_code_encrypted = NULL, code_verifier_encrypted = NULL,
       device_expires_at = NULL, container_id = NULL, last_error = NULL, next_poll_at = now() WHERE user_id = $1`,
    [userId],
  );
  await setupVehicles(userId, body.access_token);
  return getBmwConnection(userId);
}

async function setupVehicles(userId, accessToken) {
  const mappings = listOf(await apiRequest(accessToken, "/customers/vehicles/mappings"), "mappings", "vehicles");
  const vins = mappings
    .filter((entry) => !entry.mappingType || String(entry.mappingType).toUpperCase() === "PRIMARY")
    .map((entry) => String(entry.vin || "").toUpperCase())
    .filter((vin) => /^[A-HJ-NPR-Z0-9]{17}$/.test(vin))
    .slice(0, MAX_VEHICLES);
  const containerId = await ensureContainer(accessToken);
  await pool.query(`UPDATE user_bmw_connections SET vins = $2, container_id = $3 WHERE user_id = $1`, [userId, vins, containerId]);
  return { vins, containerId };
}

/** Gültigen Access-Token liefern; die Zeilensperre verhindert doppeltes Erneuern. */
async function accessTokenFor(userId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const row = await connectionRow(userId, client, "FOR UPDATE");
    if (!row?.refresh_token_encrypted) throw notFound("BMW_NOT_CONNECTED", "Es ist keine BMW-Verbindung eingerichtet.");
    let token = decryptSecret(row.access_token_encrypted);
    if (row.access_expires_at <= new Date(Date.now() + 60_000)) {
      const { ok, body } = await authRequest("token", {
        client_id: row.client_id,
        grant_type: "refresh_token",
        refresh_token: decryptSecret(row.refresh_token_encrypted),
      });
      if (!ok || !body?.access_token || !body?.refresh_token) {
        throw badRequest("BMW_RECONNECT", "Die Anmeldung bei BMW ist abgelaufen. Bitte verbinde dich erneut.");
      }
      await saveTokens(client, userId, body);
      token = body.access_token;
    }
    await client.query("COMMIT");
    return token;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function saveBmwSettings(userId, { pollsPerDay, assignments }) {
  const row = await connectionRow(userId);
  if (!row?.refresh_token_encrypted) throw notFound("BMW_NOT_CONNECTED", "Es ist keine BMW-Verbindung eingerichtet.");
  if (!Number.isInteger(pollsPerDay) || pollsPerDay < 1 || pollsPerDay > 24) {
    throw badRequest("VALIDATION_ERROR", "Bitte 1 bis 24 Abfragen pro Tag angeben.");
  }
  await assignVehicles(userId, parseAssignments(assignments, row.vins));
  await pool.query(
    `UPDATE user_bmw_connections SET polls_per_day = $2, next_poll_at = now(), updated_at = now() WHERE user_id = $1`,
    [userId, pollsPerDay],
  );
  return getBmwConnection(userId);
}

export async function deleteBmwConnection(userId) {
  await pool.query(`DELETE FROM user_bmw_connections WHERE user_id = $1`, [userId]);
}

export async function pollBmwConnection(userId) {
  const results = [];
  try {
    const token = await accessTokenFor(userId);
    let row = await connectionRow(userId);
    // Schlug die Einrichtung nach der Anmeldung fehl, hier nachholen
    if (!row.container_id || row.vins.length === 0) {
      await setupVehicles(userId, token);
      row = await connectionRow(userId);
    }
    for (const vin of row.vins) {
      const body = await apiRequest(
        token,
        `/customers/vehicles/${encodeURIComponent(vin)}/telematicData?containerId=${encodeURIComponent(row.container_id)}`,
      );
      const entry = body?.telematicData?.[ODOMETER];
      const value = Number(entry?.value);
      const km = entry?.unit === "mi" ? value * 1.609344 : value;
      const previous = row.last_results.find((item) => item.vin === vin);
      let status = "no_data";
      let capturedAt = previous?.lastSuccessAt ?? null;
      if (entry?.value != null && Number.isFinite(km) && km >= 0) {
        const time = new Date(entry.timestamp || Date.now());
        const captured = Number.isNaN(time.getTime()) ? new Date() : time;
        status = await storeReading(userId, vin, km, captured);
        capturedAt = captured.toISOString();
      }
      const measured = status === "ok" || status === "unchanged";
      results.push({
        vin,
        status,
        lastSuccessAt: measured ? capturedAt : previous?.lastSuccessAt ?? null,
        lastOdometerKm: measured ? Math.round(km) : previous?.lastOdometerKm ?? null,
      });
    }
  } catch (error) {
    await pool.query(
      `UPDATE user_bmw_connections SET last_poll_at = now(), last_error = $2,
         next_poll_at = CASE WHEN $3 THEN (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day 1 minute') AT TIME ZONE 'UTC'
                             ELSE next_poll_at END
       WHERE user_id = $1`,
      // BMW setzt das Tageslimit um Mitternacht UTC zurück
      [userId, error.status ? error.message : "Abfrage fehlgeschlagen.", error.code === "BMW_RATE_LIMITED"],
    );
    throw error;
  }
  const updated = await pool.query(
    `UPDATE user_bmw_connections SET last_poll_at = now(), last_error = NULL, last_results = $2::jsonb
      WHERE user_id = $1 RETURNING *`,
    [userId, JSON.stringify(results)],
  );
  return mapConnection(updated.rows[0]);
}

export async function scheduleDueBmwPolls(enqueue) {
  // Intervall so begrenzen, dass alle Fahrzeuge ins Tageslimit passen; zusätzlich um 00:01 Ortszeit
  const due = await pool.query(
    `UPDATE user_bmw_connections c
        SET next_poll_at = LEAST(
          now() + make_interval(secs => 86400.0 / LEAST(c.polls_per_day, $2 / GREATEST(cardinality(c.vins), 1))),
          (date_trunc('day', (now() AT TIME ZONE COALESCE(u.timezone, $1)) - interval '1 minute')
             + interval '1 day 1 minute') AT TIME ZONE COALESCE(u.timezone, $1)
        )
       FROM users u
      WHERE u.id = c.user_id AND c.refresh_token_encrypted IS NOT NULL AND c.next_poll_at <= now()
      RETURNING c.user_id`,
    [DEFAULT_TIMEZONE, SCHEDULED_CALLS_PER_DAY],
  );
  for (const row of due.rows) await enqueue("bmw.poll", { userId: row.user_id });
  return due.rowCount;
}
