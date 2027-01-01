import { Router } from "express";

import { pool } from "../database/pool.js";
import { badRequest } from "../lib/errors.js";
import {
  dateQuery,
  uuidValue,
} from "../lib/validation.js";
import { tripLocalStartSql, userTimeZone } from "../lib/timezone.js";
import { vehicleTripScopeSql } from "../lib/vehicleScope.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { requireAuth } from "../middleware/requireAuth.js";

export const statisticsRoutes = Router();

const roundEur = (value) => Math.round(Number(value || 0) * 100) / 100;

statisticsRoutes.use(requireAuth);

// Tages- und Monatsgrenzen gelten in der Ortszeit der Fahrt (Zone beim Start,
// sonst Kontozeitzone), nicht in UTC – inkl. Sommer-/Winterzeit.
export function buildConditions(request, timeZone) {
  const parameters = [request.auth.userId];
  // Zone nur als Parameter anhängen, wenn sie gebraucht wird (ungenutzte Parameter mag PostgreSQL nicht)
  let localStart = null;
  const local = () => {
    if (!localStart) {
      parameters.push(timeZone);
      localStart = tripLocalStartSql("t", `$${parameters.length}`);
    }
    return localStart;
  };
  const conditions = [
    "t.user_id = $1",
    "t.archived_at IS NULL",
    // Zusammengeführte/doppelte Geräteaufzeichnungen nur über die kanonische Fahrt zählen
    "COALESCE(t.reconciliation_status, 'canonical') = 'canonical'",
    "t.status = 'completed'",
  ];

  const from = dateQuery(request.query.from, "from");
  const to = dateQuery(request.query.to, "to");

  if (from) {
    const expression = local();
    parameters.push(from);
    conditions.push(`${expression}::date >= $${parameters.length}::date`);
  }

  if (to) {
    const expression = local();
    parameters.push(to);
    conditions.push(`${expression}::date <= $${parameters.length}::date`);
  }

  if (request.query.vehicleId) {
    parameters.push(uuidValue(String(request.query.vehicleId), "vehicleId"));
    conditions.push(`t.vehicle_id = $${parameters.length}`);
  }

  if (request.query.type) {
    const type = String(request.query.type);

    if (!["business", "private", "commute", "unclassified"].includes(type)) {
      throw badRequest(
        "VALIDATION_ERROR",
        "Der Fahrttyp ist ungültig.",
      );
    }

    parameters.push(type);
    conditions.push(`t.type = $${parameters.length}::trip_type`);
  }

  return { parameters, where: conditions.join(" AND ") };
}

statisticsRoutes.get(
  "/",
  asyncHandler(async (request, response) => {
    const timeZone = await userTimeZone(pool, request.auth.userId);
    const { parameters, where } = buildConditions(request, timeZone);

    const [summaryResult, typeResult] = await Promise.all([
      pool.query(
        `
          SELECT
            count(*)::integer AS trip_count,
            coalesce(sum(distance_meters), 0) AS distance_meters,
            coalesce(sum(duration_seconds), 0) AS duration_seconds,
            coalesce(avg(distance_meters), 0) AS average_distance_meters,
            -- Kilometergeld nur für Dienstfahrten
            coalesce(sum(t.distance_meters / 1000.0 * t.reimbursement_rate_eur) FILTER (WHERE t.type = 'business'), 0) AS reimbursement_eur,
            min(started_at) AS first_trip_at,
            max(started_at) AS last_trip_at
          FROM trips t
          WHERE ${where}
        `,
        parameters,
      ),
      pool.query(
        `
          SELECT
            type,
            count(*)::integer AS trip_count,
            coalesce(sum(distance_meters), 0) AS distance_meters,
            coalesce(sum(duration_seconds), 0) AS duration_seconds
          FROM trips t
          WHERE ${where}
          GROUP BY type
          ORDER BY type
        `,
        parameters,
      ),
    ]);

    const summary = summaryResult.rows[0];

    response.json({
      summary: {
        tripCount: Number(summary.trip_count || 0),
        distanceMeters: Number(summary.distance_meters || 0),
        distanceKm: Number(summary.distance_meters || 0) / 1000,
        durationSeconds: Number(summary.duration_seconds || 0),
        averageDistanceMeters: Number(summary.average_distance_meters || 0),
        reimbursementEur: roundEur(summary.reimbursement_eur),
        firstTripAt: summary.first_trip_at,
        lastTripAt: summary.last_trip_at,
      },
      byType: typeResult.rows.map((row) => ({
        type: row.type,
        tripCount: Number(row.trip_count || 0),
        distanceMeters: Number(row.distance_meters || 0),
        distanceKm: Number(row.distance_meters || 0) / 1000,
        durationSeconds: Number(row.duration_seconds || 0),
      })),
    });
  }),
);

statisticsRoutes.get(
  "/monthly",
  asyncHandler(async (request, response) => {
    const months = Number(request.query.months || 12);

    if (!Number.isInteger(months) || months < 1 || months > 120) {
      throw badRequest(
        "VALIDATION_ERROR",
        "Der Parameter „months“ muss zwischen 1 und 120 liegen.",
      );
    }

    const timeZone = await userTimeZone(pool, request.auth.userId);
    const result = await pool.query(
      `
        WITH months AS (
          SELECT generate_series(
            date_trunc('month', now() AT TIME ZONE $3::text) - (($2 - 1) || ' months')::interval,
            date_trunc('month', now() AT TIME ZONE $3::text),
            interval '1 month'
          ) AS month
        )
        SELECT
          to_char(months.month, 'YYYY-MM') AS month,
          count(t.id)::integer AS trip_count,
          coalesce(sum(t.distance_meters), 0) AS distance_meters,
          coalesce(sum(t.duration_seconds), 0) AS duration_seconds
        FROM months
        LEFT JOIN trips t
          ON date_trunc('month', ${tripLocalStartSql("t", "$3")}) = months.month
          AND t.user_id = $1
          AND t.status = 'completed'
          AND t.archived_at IS NULL AND COALESCE(t.reconciliation_status, 'canonical') = 'canonical'
        GROUP BY months.month
        ORDER BY months.month
      `,
      [request.auth.userId, months, timeZone],
    );

    response.json(
      result.rows.map((row) => ({
        month: row.month,
        tripCount: Number(row.trip_count || 0),
        distanceMeters: Number(row.distance_meters || 0),
        distanceKm: Number(row.distance_meters || 0) / 1000,
        durationSeconds: Number(row.duration_seconds || 0),
      })),
    );
  }),
);

statisticsRoutes.get(
  "/vehicles",
  asyncHandler(async (request, response) => {
    const result = await pool.query(
      `
        SELECT
          v.id AS vehicle_id,
          v.name AS vehicle_name,
          count(t.id) FILTER (
            WHERE t.status = 'completed'
          )::integer AS trip_count,
          coalesce(
            sum(t.distance_meters) FILTER (
              WHERE t.status = 'completed'
            ),
            0
          ) AS distance_meters,
          coalesce(
            sum(t.duration_seconds) FILTER (
              WHERE t.status = 'completed'
            ),
            0
          ) AS duration_seconds,
          max(t.started_at) AS last_trip_at
        FROM vehicles v
        LEFT JOIN trips t
          ON t.vehicle_id = v.id
          AND t.user_id = v.user_id
          AND t.archived_at IS NULL AND COALESCE(t.reconciliation_status, 'canonical') = 'canonical'
        WHERE v.user_id = $1
          AND v.archived_at IS NULL
        GROUP BY v.id
        ORDER BY lower(v.name)
      `,
      [request.auth.userId],
    );

    response.json(
      result.rows.map((row) => ({
        vehicleId: row.vehicle_id,
        vehicleName: row.vehicle_name,
        tripCount: Number(row.trip_count || 0),
        distanceMeters: Number(row.distance_meters || 0),
        distanceKm: Number(row.distance_meters || 0) / 1000,
        durationSeconds: Number(row.duration_seconds || 0),
        lastTripAt: row.last_trip_at,
      })),
    );
  }),
);


// Fahrten auf eigenen Fahrzeugen: eigene Fahrten sowie Fahrten freigegebener
// Fahrer, solange der Benutzer laut Besitzzeitraum Halter des Fahrzeugs war.
// Fremde Fahrten fließen nur als Summe ein (keine Kategorien oder Details).
statisticsRoutes.get(
  "/odometer-intervals",
  asyncHandler(async (request, response) => {
    const vehicleId = uuidValue(String(request.query.vehicleId || ""), "vehicleId");
    const from = dateQuery(request.query.from, "from");
    const to = dateQuery(request.query.to, "to");
    if (!from || !to) {
      throw badRequest("VALIDATION_ERROR", "from und to müssen als YYYY-MM-DD angegeben werden.");
    }
    if (to < from) {
      throw badRequest("VALIDATION_ERROR", "Das Enddatum darf nicht vor dem Startdatum liegen.");
    }

    const result = await pool.query(
      `
      WITH readings AS (
        SELECT r.id, r.vehicle_id, r.reading_date, r.odometer_meters,
               lead(r.id) OVER (PARTITION BY r.vehicle_id ORDER BY r.reading_date) AS next_id,
               lead(r.reading_date) OVER (PARTITION BY r.vehicle_id ORDER BY r.reading_date) AS next_date,
               lead(r.odometer_meters) OVER (PARTITION BY r.vehicle_id ORDER BY r.reading_date) AS next_meter
        FROM vehicle_odometer_readings r
        WHERE r.user_id = $1 AND r.vehicle_id = $2
      ),
      intervals AS (
        SELECT * FROM readings
        WHERE next_id IS NOT NULL
          AND next_date >= $3::date
          AND reading_date <= $4::date
      )
      SELECT i.id AS start_reading_id, i.next_id AS end_reading_id,
             to_char(i.reading_date, 'YYYY-MM-DD') AS start_date,
             to_char(i.next_date, 'YYYY-MM-DD') AS end_date,
             i.odometer_meters AS start_meter, i.next_meter AS end_meter,
             coalesce(sum(t.distance_meters), 0)::bigint AS tracked_meters,
             coalesce(sum(t.distance_meters) FILTER (WHERE t.user_id=$1 AND t.type='business'), 0)::bigint AS business_meters,
             coalesce(sum(t.distance_meters) FILTER (WHERE t.user_id=$1 AND t.type='private'), 0)::bigint AS private_meters,
             coalesce(sum(t.distance_meters) FILTER (WHERE t.user_id=$1 AND t.type='commute'), 0)::bigint AS commute_meters,
             coalesce(sum(t.distance_meters) FILTER (WHERE t.user_id=$1 AND t.type='unclassified'), 0)::bigint AS unclassified_meters,
             coalesce(sum(t.distance_meters) FILTER (WHERE t.user_id<>$1), 0)::bigint AS other_drivers_meters,
             count(t.id)::int AS trip_count
      FROM intervals i
      LEFT JOIN trips t
        ON ${vehicleTripScopeSql("t", "$1")} AND t.vehicle_id=i.vehicle_id
       AND t.archived_at IS NULL AND COALESCE(t.reconciliation_status, 'canonical') = 'canonical' AND t.status='completed'
       AND ${tripLocalStartSql("t", "$5")}::date >= greatest(i.reading_date, $3::date)
       AND ${tripLocalStartSql("t", "$5")}::date <= least(i.next_date, $4::date)
      GROUP BY i.id, i.next_id, i.reading_date, i.next_date, i.odometer_meters, i.next_meter
      ORDER BY i.reading_date DESC
      `,
      [request.auth.userId, vehicleId, from, to, await userTimeZone(pool, request.auth.userId)],
    );

    response.json(result.rows.map((row) => {
      const actual = Number(row.end_meter) - Number(row.start_meter);
      const tracked = Number(row.tracked_meters || 0);
      return {
        startReadingId: row.start_reading_id,
        endReadingId: row.end_reading_id,
        startDate: row.start_date,
        endDate: row.end_date,
        startOdometerKm: Number(row.start_meter) / 1000,
        endOdometerKm: Number(row.end_meter) / 1000,
        actualKm: actual / 1000,
        trackedKm: tracked / 1000,
        differenceKm: (actual - tracked) / 1000,
        businessKm: Number(row.business_meters || 0) / 1000,
        privateKm: Number(row.private_meters || 0) / 1000,
        commuteKm: Number(row.commute_meters || 0) / 1000,
        unclassifiedKm: Number(row.unclassified_meters || 0) / 1000,
        otherDriversKm: Number(row.other_drivers_meters || 0) / 1000,
        tripCount: Number(row.trip_count || 0),
      };
    }));
  }),
);

statisticsRoutes.get(
  "/monthly-odometer",
  asyncHandler(async (request, response) => {
    const months = Number(request.query.months || 12);
    if (!Number.isInteger(months) || months < 1 || months > 120) {
      throw badRequest("VALIDATION_ERROR", "Der Parameter „months“ muss zwischen 1 und 120 liegen.");
    }
    // Optionaler Zeitraum: from/to (YYYY-MM-DD, Monate werden voll genommen) oder
    // all=true für alle Monate ab dem ersten Ereignis (Ablesung oder Fahrt).
    // Ohne diese Parameter bleibt es bei den letzten „months“ Monaten.
    const fromMonth = dateQuery(request.query.from, "from") || null;
    const toMonth = dateQuery(request.query.to, "to") || null;
    const allTime = request.query.all === "true" || request.query.all === "1";

    const timeZone = await userTimeZone(pool, request.auth.userId);
    const result = await pool.query(
      `
      WITH bounds AS (
        SELECT greatest(
          date_trunc('month', now() AT TIME ZONE $3::text)::date,
          coalesce((SELECT date_trunc('month', max(${tripLocalStartSql("t", "$3")}))::date
                    FROM trips t WHERE t.user_id = $1 AND t.archived_at IS NULL AND COALESCE(t.reconciliation_status, 'canonical') = 'canonical' AND t.status = 'completed'),
                   date_trunc('month', now() AT TIME ZONE $3::text)::date)
        ) AS last_month
      ),
      first_month AS (
        SELECT LEAST(
          (SELECT date_trunc('month', min(r.reading_date))::date FROM vehicle_odometer_readings r WHERE r.user_id = $1),
          (SELECT date_trunc('month', min(${tripLocalStartSql("t", "$3")}))::date
           FROM trips t WHERE t.user_id = $1 AND t.archived_at IS NULL AND COALESCE(t.reconciliation_status, 'canonical') = 'canonical' AND t.status = 'completed')
        ) AS first_month
      ),
      month_series AS (
        SELECT generate_series(
          CASE
            WHEN $6::boolean THEN coalesce((SELECT first_month FROM first_month), bounds.last_month)
            WHEN $4::date IS NOT NULL THEN date_trunc('month', $4::date)::date
            ELSE bounds.last_month - (($2 - 1) || ' months')::interval
          END,
          CASE
            WHEN $5::date IS NOT NULL THEN least(date_trunc('month', $5::date)::date, bounds.last_month)
            ELSE bounds.last_month
          END,
          interval '1 month'
        )::date AS month FROM bounds
      ),
      -- Eigene Fahrzeuge sowie geteilte Fahrzeuge, die der Benutzer nutzen darf
      -- oder mit denen er (z. B. vor Entzug der Freigabe) gefahren ist.
      vehicle_months AS (
        SELECT v.id AS vehicle_id, v.name AS vehicle_name, (v.user_id = $1) AS is_owner, m.month
        FROM vehicles v CROSS JOIN month_series m
        WHERE v.archived_at IS NULL
          AND (
            v.user_id = $1
            OR EXISTS (SELECT 1 FROM vehicle_shares vs WHERE vs.vehicle_id = v.id AND vs.user_id = $1)
            OR EXISTS (
              SELECT 1 FROM trips own
              WHERE own.vehicle_id = v.id AND own.user_id = $1
                AND own.archived_at IS NULL AND COALESCE(own.reconciliation_status, 'canonical') = 'canonical' AND own.status = 'completed'
            )
          )
      ),
      distances AS (
        SELECT t.vehicle_id, date_trunc('month', ${tripLocalStartSql("t", "$3")})::date AS month,
          coalesce(sum(t.distance_meters), 0)::bigint AS tracked_meters,
          coalesce(sum(t.distance_meters) FILTER (WHERE t.user_id = $1 AND t.type = 'business'), 0)::bigint AS business_meters,
          coalesce(sum(t.distance_meters / 1000.0 * t.reimbursement_rate_eur) FILTER (WHERE t.user_id = $1 AND t.type = 'business'), 0) AS business_reimbursement_eur,
          count(t.id) FILTER (WHERE t.user_id = $1 AND t.type = 'business' AND t.reimbursement_rate_eur IS NULL)::int AS business_without_rate,
          coalesce(sum(t.distance_meters) FILTER (WHERE t.user_id = $1 AND t.type = 'private'), 0)::bigint AS private_meters,
          coalesce(sum(t.distance_meters) FILTER (WHERE t.user_id = $1 AND t.type = 'commute'), 0)::bigint AS commute_meters,
          coalesce(sum(t.distance_meters) FILTER (WHERE t.user_id = $1 AND t.type = 'unclassified'), 0)::bigint AS unclassified_meters,
          coalesce(sum(t.distance_meters) FILTER (WHERE t.user_id <> $1), 0)::bigint AS other_drivers_meters
        FROM trips t
        WHERE t.archived_at IS NULL AND COALESCE(t.reconciliation_status, 'canonical') = 'canonical' AND t.status = 'completed'
          AND ${vehicleTripScopeSql("t", "$1")}
        GROUP BY t.vehicle_id, date_trunc('month', ${tripLocalStartSql("t", "$3")})
      )
      SELECT vm.vehicle_id, vm.vehicle_name, vm.is_owner, to_char(vm.month, 'YYYY-MM') AS month,
        d.tracked_meters, d.business_meters, d.business_reimbursement_eur, d.business_without_rate, d.private_meters, d.commute_meters, d.unclassified_meters,
        d.other_drivers_meters,
        start_r.odometer_meters AS start_odometer_meters,
        start_r.reading_date AS start_reading_date,
        end_r.odometer_meters AS end_odometer_meters,
        end_r.reading_date AS end_reading_date
      FROM vehicle_months vm
      LEFT JOIN distances d ON d.vehicle_id = vm.vehicle_id AND d.month = vm.month
      LEFT JOIN LATERAL (
        SELECT r.odometer_meters, r.reading_date
        FROM vehicle_odometer_readings r
        WHERE vm.is_owner AND r.user_id = $1 AND r.vehicle_id = vm.vehicle_id
          AND r.reading_date <= vm.month
        ORDER BY r.reading_date DESC
        LIMIT 1
      ) start_r ON true
      LEFT JOIN LATERAL (
        SELECT r.odometer_meters, r.reading_date
        FROM vehicle_odometer_readings r
        WHERE vm.is_owner AND r.user_id = $1 AND r.vehicle_id = vm.vehicle_id
          AND r.reading_date <= (vm.month + interval '1 month')::date
        ORDER BY r.reading_date DESC
        LIMIT 1
      ) end_r ON true
      ORDER BY vm.month DESC, lower(vm.vehicle_name)
      `,
      [request.auth.userId, months, timeZone, fromMonth, toMonth, allTime],
    );

    response.json(result.rows.map((row) => {
      // Mitnutzer sehen nur ihre eigenen Fahrten: keine Ablesungen des Besitzers
      // und keine Fahrten anderer Fahrer.
      const otherDrivers = row.is_owner ? Number(row.other_drivers_meters || 0) : 0;
      const tracked = Number(row.tracked_meters || 0) - Number(row.other_drivers_meters || 0) + otherDrivers;
      const actual = row.start_odometer_meters == null || row.end_odometer_meters == null || !row.start_reading_date || !row.end_reading_date || String(row.start_reading_date) === String(row.end_reading_date)
        ? null
        : Math.max(0, Number(row.end_odometer_meters) - Number(row.start_odometer_meters));
      return {
        vehicleId: row.vehicle_id,
        vehicleName: row.vehicle_name,
        access: row.is_owner ? "owner" : "shared",
        month: row.month,
        actualKm: actual == null ? null : actual / 1000,
        trackedKm: tracked / 1000,
        businessKm: Number(row.business_meters || 0) / 1000,
        businessReimbursementEur: roundEur(row.business_reimbursement_eur),
        // Dienstfahrten ohne hinterlegten Satz (fließen mit 0 € ein)
        businessTripsWithoutRate: Number(row.business_without_rate || 0),
        privateKm: Number(row.private_meters || 0) / 1000,
        commuteKm: Number(row.commute_meters || 0) / 1000,
        unclassifiedKm: Number(row.unclassified_meters || 0) / 1000,
        otherDriversKm: otherDrivers / 1000,
        unknownKm: actual == null ? null : Math.max(0, actual - tracked) / 1000,
        startOdometerKm: row.start_odometer_meters == null ? null : Number(row.start_odometer_meters) / 1000,
        endOdometerKm: row.end_odometer_meters == null ? null : Number(row.end_odometer_meters) / 1000,
      };
    }));
  }),
);

statisticsRoutes.get("/monthly-trips", asyncHandler(async (request, response) => {
  const vehicleId = uuidValue(String(request.query.vehicleId || ""), "vehicleId");
  const month = String(request.query.month || "");
  const type = String(request.query.type || "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !["business", "private", "commute", "unclassified"].includes(type)) {
    throw badRequest("VALIDATION_ERROR", "Ungültiger Monat oder Fahrttyp.");
  }
  const result = await pool.query(
    `SELECT t.id, t.started_at, t.ended_at, t.start_address, t.end_address, t.distance_meters, t.type,
            t.reimbursement_rate_eur
     FROM trips t
     WHERE t.user_id = $1 AND t.vehicle_id = $2 AND t.status = 'completed'
       AND t.archived_at IS NULL AND COALESCE(t.reconciliation_status, 'canonical') = 'canonical' AND t.type = $4::trip_type
       AND to_char(${tripLocalStartSql("t", "$5")}, 'YYYY-MM') = $3
     ORDER BY t.started_at DESC`,
    [request.auth.userId, vehicleId, month, type, await userTimeZone(pool, request.auth.userId)],
  );
  response.json(result.rows.map((row) => ({
    id: row.id, startedAt: row.started_at, endedAt: row.ended_at,
    startAddress: row.start_address, endAddress: row.end_address,
    distanceKm: Number(row.distance_meters || 0) / 1000, type: row.type,
    reimbursementRateEur: row.reimbursement_rate_eur == null ? null : Number(row.reimbursement_rate_eur),
    reimbursementEur: row.type === "business" && row.reimbursement_rate_eur != null
      ? roundEur(Number(row.distance_meters || 0) / 1000 * Number(row.reimbursement_rate_eur))
      : null,
  })));
}));


statisticsRoutes.get("/leasing-live-km", asyncHandler(async (request, response) => {
  const vehicleId = uuidValue(String(request.query.vehicleId || ""), "vehicleId");
  const result = await pool.query(`
    WITH last_reading AS (
      SELECT reading_date, reading_at, odometer_meters
      FROM vehicle_odometer_readings
      WHERE user_id = $1 AND vehicle_id = $2
      ORDER BY reading_date DESC LIMIT 1
    )
    SELECT r.reading_date, r.reading_at, r.odometer_meters,
      COALESCE(SUM(t.distance_meters), 0)::bigint AS additional_meters,
      MAX(t.ended_at) AS last_trip_at
    FROM last_reading r
    LEFT JOIN trips t ON t.vehicle_id = $2 AND t.status = 'completed'
      AND t.archived_at IS NULL AND COALESCE(t.reconciliation_status, 'canonical') = 'canonical'
      -- For legacy date-only readings the clock time is unknown: exclude that day
      -- (day boundary in the user's time zone).
      AND t.started_at >= COALESCE(r.reading_at, (r.reading_date + interval '1 day') AT TIME ZONE $3::text)
      AND t.ended_at > COALESCE(r.reading_at, (r.reading_date + interval '1 day') AT TIME ZONE $3::text)
      AND t.started_at < now()
      AND (t.user_id = $1 OR EXISTS (
        SELECT 1 FROM vehicle_ownership_periods p
        WHERE p.vehicle_id = t.vehicle_id AND p.user_id = $1
          AND t.started_at >= p.valid_from
          AND (p.valid_to IS NULL OR t.started_at < p.valid_to)
      ))
    GROUP BY r.reading_date, r.reading_at, r.odometer_meters
  `, [request.auth.userId, vehicleId, await userTimeZone(pool, request.auth.userId)]);
  const row = result.rows[0];
  response.json(row ? {
    readingDate: row.reading_date,
    readingAt: row.reading_at,
    odometerKm: Number(row.odometer_meters) / 1000,
    additionalKm: Number(row.additional_meters) / 1000,
    lastTripAt: row.last_trip_at,
  } : null);
}));
