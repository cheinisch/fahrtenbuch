import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { config } from "../config.js";
import { pool } from "../database/pool.js";
import { tripLocalStartSql, localIsoInTimeZone, userTimeZone } from "../lib/timezone.js";
import { buildConditions } from "../routes/statisticsRoutes.js";

// Lese-Werkzeuge. Bewusst ohne Koordinaten und GPS-Punkte (Datensparsamkeit).

const TYPES = ["business", "private", "commute", "unclassified"];
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Format JJJJ-MM-TT");
const km = (meters) => (meters == null ? null : Math.round(Number(meters) / 100) / 10);
const json = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

const VEHICLE_ACCESS = `(
  v.user_id = $1
  OR EXISTS (SELECT 1 FROM vehicle_ownership_periods p WHERE p.vehicle_id = v.id AND p.user_id = $1
             AND now() >= p.valid_from AND (p.valid_to IS NULL OR now() < p.valid_to))
  OR EXISTS (SELECT 1 FROM vehicle_shares vs WHERE vs.vehicle_id = v.id AND vs.user_id = $1)
)`;

async function listVehicles(userId) {
  const result = await pool.query(
    `SELECT v.id, v.name, v.manufacturer, v.model, v.license_plate, v.fuel_type, (v.user_id = $1) AS is_owner,
       COALESCE((SELECT r.odometer_meters FROM vehicle_odometer_readings r
                 WHERE r.vehicle_id = v.id AND r.user_id = v.user_id
                 ORDER BY r.reading_date DESC, r.recorded_at DESC LIMIT 1), v.odometer_meters) AS odometer_meters
     FROM vehicles v
     WHERE v.archived_at IS NULL AND ${VEHICLE_ACCESS}
     ORDER BY lower(v.name)`,
    [userId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    manufacturer: row.manufacturer,
    model: row.model,
    licensePlate: row.license_plate,
    fuelType: row.fuel_type,
    odometerKm: km(row.odometer_meters),
    access: row.is_owner ? "owner" : "shared",
  }));
}

async function listTrips(userId, { from, to, type, vehicleId, limit = 50, offset = 0 }) {
  const timeZone = await userTimeZone(pool, userId);
  const parameters = [userId];
  const add = (value) => `$${parameters.push(value)}`;
  const conditions = [
    "t.user_id = $1",
    "t.archived_at IS NULL",
    "COALESCE(t.reconciliation_status, 'canonical') = 'canonical'",
  ];
  if (from || to) {
    const local = tripLocalStartSql("t", add(timeZone));
    if (from) conditions.push(`${local}::date >= ${add(from)}::date`);
    if (to) conditions.push(`${local}::date <= ${add(to)}::date`);
  }
  if (type) conditions.push(`t.type = ${add(type)}::trip_type`);
  if (vehicleId) conditions.push(`t.vehicle_id = ${add(vehicleId)}`);

  const result = await pool.query(
    `SELECT t.id, t.type, t.special_category, t.status, t.started_at, t.ended_at, t.start_timezone,
            t.start_address, t.end_address, t.purpose, t.contact, t.distance_meters, v.name AS vehicle_name,
            count(*) OVER()::integer AS total
     FROM trips t INNER JOIN vehicles v ON v.id = t.vehicle_id
     WHERE ${conditions.join(" AND ")}
     ORDER BY t.started_at DESC, t.id DESC
     LIMIT ${add(limit)} OFFSET ${add(offset)}`,
    parameters,
  );
  return {
    total: result.rows[0]?.total ?? 0,
    trips: result.rows.map((row) => ({
      id: row.id,
      vehicle: row.vehicle_name,
      type: row.type,
      specialCategory: row.special_category,
      status: row.status,
      startedAt: localIsoInTimeZone(row.started_at, row.start_timezone || timeZone),
      endedAt: localIsoInTimeZone(row.ended_at, row.start_timezone || timeZone),
      startAddress: row.start_address,
      endAddress: row.end_address,
      purpose: row.purpose,
      contact: row.contact,
      distanceKm: km(row.distance_meters),
    })),
  };
}

// Gleiche Filter wie GET /api/v1/statistics
async function statistics(userId, query) {
  const timeZone = await userTimeZone(pool, userId);
  const { parameters, where } = buildConditions({ auth: { userId }, query }, timeZone);
  const result = await pool.query(
    `SELECT t.type, count(*)::integer AS trip_count,
            coalesce(sum(t.distance_meters), 0) AS distance_meters,
            coalesce(sum(t.duration_seconds), 0) AS duration_seconds,
            coalesce(sum(t.distance_meters / 1000.0 * t.reimbursement_rate_eur) FILTER (WHERE t.type = 'business'), 0) AS reimbursement_eur
     FROM trips t WHERE ${where} GROUP BY t.type ORDER BY t.type`,
    parameters,
  );
  return result.rows.map((row) => ({
    type: row.type,
    tripCount: row.trip_count,
    distanceKm: km(row.distance_meters),
    durationSeconds: Number(row.duration_seconds),
    reimbursementEur: Math.round(Number(row.reimbursement_eur) * 100) / 100,
  }));
}

/** Je Anfrage ein Server, gebunden an den Benutzer des Tokens. */
export function createMcpServer(userId) {
  const server = new McpServer({ name: "fahrtenbuch", version: config.version });
  const annotations = { readOnlyHint: true, openWorldHint: false };
  const period = {
    from: day.optional().describe("Erster Tag (Ortszeit)"),
    to: day.optional().describe("Letzter Tag (Ortszeit)"),
    vehicleId: z.string().uuid().optional(),
  };

  server.registerTool("list_vehicles", {
    description: "Fahrzeuge des Benutzers mit Kennzeichen und Kilometerstand",
    annotations,
  }, async () => json(await listVehicles(userId)));

  server.registerTool("list_trips", {
    description: "Fahrten, neueste zuerst. type=unclassified liefert die noch offenen Fahrten.",
    inputSchema: {
      ...period,
      type: z.enum(TYPES).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional(),
    },
    annotations,
  }, async (input) => json(await listTrips(userId, input)));

  server.registerTool("get_statistics", {
    description: "Summen je Fahrtart (abgeschlossene Fahrten): Anzahl, Kilometer, Dauer, Erstattung",
    inputSchema: period,
    annotations,
  }, async (input) => json(await statistics(userId, input)));

  return server;
}
