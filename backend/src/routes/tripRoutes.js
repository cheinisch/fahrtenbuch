import { userTimeZone } from "../lib/timezone.js";
import { fillOdometerValues } from "../lib/odometerAssignment.js";
import { loadOdometerData } from "../services/odometerFillService.js";
import { Router } from "express";
import { timeZoneField } from "../lib/timezone.js";

import { config } from "../config.js";
import { pool } from "../database/pool.js";
import { applyVehiclePlaces, revertVehiclePlaces } from "../services/tripVehicleDataService.js";
import {
  badRequest,
  notFound,
  serviceUnavailable,
} from "../lib/errors.js";
import {
  mapTrackPoint,
  mapTrip,
} from "../lib/mappers.js";
import {
  arrayField,
  dateTimeField,
  enumField,
  numberField,
  objectBody,
  queryInteger,
  stringField,
  uuidField,
  uuidValue,
} from "../lib/validation.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { requireAuth } from "../middleware/requireAuth.js";
import {
  appendTripHistory,
  ensureOwnedVehicle,
  getOwnedTrip,
  recalculateTripMetrics,
  replaceTripTags,
  TRIP_WITH_TAGS_SELECT,
} from "../services/tripService.js";
import {
  dismissAiSuggestion,
  generateAiSuggestion,
  getTripSuggestions,
} from "../services/tripClassificationService.js";
import { importTripPointsFromDawarich } from "../services/dawarichService.js";
import { recalculateTripRoute, saveTripRoute } from "../services/tripEditorService.js";

export const tripRoutes = Router();

tripRoutes.use(requireAuth);

const TRIP_TYPES = [
  "business",
  "private",
  "commute",
  "unclassified",
];

const SPECIAL_CATEGORIES = [
  "medical",
  "volunteer",
  "education",
  "application",
  "moving",
  "other",
];

function parseTagIds(input) {
  const values = arrayField(
    input,
    "tagIds",
    {
      maximum: 100,
    },
  );

  if (values === undefined) {
    return undefined;
  }

  return [
    ...new Set(
      values.map((tagId) =>
        uuidValue(
          String(tagId),
          "tagId",
        ),
      ),
    ),
  ];
}

// Erstattungssatz (€/km): undefined = nicht mitgeschickt, null = leeren
function parseReimbursementRate(input) {
  return numberField(input, "reimbursementRateEur", {
    nullable: true,
    minimum: 0,
    maximum: 1000,
  });
}

// Setzt den Satz einer Fahrt explizit. Bewusst als eigenes UPDATE ohne „type“,
// damit der Trigger den Fahrzeug-Standard nicht wieder einträgt (z. B. wenn der
// Wert beim Wechsel auf Dienstfahrt absichtlich geleert wurde).
async function setTripReimbursementRate(client, userId, tripId, rate) {
  if (rate === undefined) return;
  await client.query(
    `UPDATE trips SET reimbursement_rate_eur = $3
     WHERE id = $1 AND user_id = $2`,
    [tripId, userId, rate],
  );
}

function parseTripInput(body) {
  const input = objectBody(body);
  const startedAt = dateTimeField(
    input,
    "startedAt",
    {
      required: true,
    },
  );
  const endedAt = dateTimeField(
    input,
    "endedAt",
    {
      nullable: true,
    },
  );

  if (endedAt && endedAt < startedAt) {
    throw badRequest(
      "VALIDATION_ERROR",
      "Das Enddatum darf nicht vor dem Startdatum liegen.",
    );
  }

  const category =
    input.category !== undefined
      ? enumField(
          input,
          "category",
          TRIP_TYPES,
          { required: true },
        )
      : enumField(
          input,
          "type",
          TRIP_TYPES,
        ) || "unclassified";

  return {
    vehicleId: uuidField(
      input,
      "vehicleId",
      true,
    ),
    category,
    specialCategory:
      input.specialCategory === null
        ? null
        : enumField(
            input,
            "specialCategory",
            SPECIAL_CATEGORIES,
            { nullable: true },
          ) ?? null,
    tagIds: parseTagIds(input),
    reimbursementRateEur: parseReimbursementRate(input),
    startedAt,
    endedAt: endedAt ?? null,
    // Optional IANA zones; undefined = keep (update) / user zone (create)
    startTimeZone: timeZoneField(input, "startTimeZone"),
    endTimeZone: timeZoneField(input, "endTimeZone"),
    startAddress: stringField(
      input,
      "startAddress",
      {
        nullable: true,
        maximum: 1000,
      },
    ),
    endAddress: stringField(
      input,
      "endAddress",
      {
        nullable: true,
        maximum: 1000,
      },
    ),
    purpose: stringField(
      input,
      "purpose",
      {
        nullable: true,
        maximum: 1000,
      },
    ),
    contact: stringField(
      input,
      "contact",
      {
        nullable: true,
        maximum: 1000,
      },
    ),
    notes: stringField(
      input,
      "notes",
      {
        nullable: true,
        maximum: 20_000,
      },
    ),
  };
}

/**
 * Nur beim manuellen Anlegen: Koordinaten der gewählten Adressen und die Strecke.
 * Breite und Länge gehören zusammen; ohne Strecke bleibt die Distanz leer.
 */
function parseManualTripExtras(body) {
  const input = objectBody(body);
  const coordinate = (prefix) => {
    const lat = numberField(input, `${prefix}Lat`, { nullable: true, minimum: -90, maximum: 90 });
    const lon = numberField(input, `${prefix}Lon`, { nullable: true, minimum: -180, maximum: 180 });
    if ((lat == null) !== (lon == null)) {
      throw badRequest("VALIDATION_ERROR", `${prefix}Lat und ${prefix}Lon müssen gemeinsam angegeben werden.`);
    }
    return lat == null ? null : { lat, lon };
  };
  const distanceKm = numberField(input, "distanceKm", { nullable: true, minimum: 0, maximum: 10_000 });
  return {
    start: coordinate("start"),
    end: coordinate("end"),
    distanceMeters: distanceKm == null ? null : Math.round(distanceKm * 1000),
  };
}

/** Gespeicherte Stände haben Vorrang, berechnete sind über *OdometerSource markiert. */
async function withCalculatedOdometer(userId, trips) {
  if (trips.length === 0) return trips;
  const vehicleIds = [...new Set(trips.map((trip) => trip.vehicleId))];
  const [data, timeZone] = await Promise.all([
    loadOdometerData(userId, vehicleIds),
    userTimeZone(pool, userId),
  ]);
  const values = new Map(vehicleIds.flatMap((vehicleId) => {
    const ofVehicle = (row) => row.vehicle_id === vehicleId;
    return [...fillOdometerValues(data.trips.filter(ofVehicle), data.readings.filter(ofVehicle), timeZone).values];
  }));
  const source = (value) => (value === "berechnet" ? "calculated" : "reading");
  return trips.map((trip) => {
    const value = values.get(trip.id);
    const result = { ...trip };
    for (const [key, side] of [["startOdometer", "start"], ["endOdometer", "end"]]) {
      if (trip[`${key}Km`] != null) result[`${key}Source`] = "stored";
      else if (value?.[side] != null) {
        result[`${key}Km`] = value[side] / 1000;
        result[`${key}Source`] = source(value[`${side}Source`]);
      }
    }
    return result;
  });
}

tripRoutes.get(
  "/",
  asyncHandler(async (request, response) => {
    const parameters = [request.auth.userId];
    const conditions = [
      "t.user_id = $1",
      "t.archived_at IS NULL",
      "COALESCE(t.reconciliation_status, 'canonical') = 'canonical'",
    ];

    if (request.query.vehicleId) {
      parameters.push(uuidValue(String(request.query.vehicleId), "vehicleId"));
      conditions.push(`t.vehicle_id = $${parameters.length}`);
    }

    if (request.query.type) {
      const type = String(request.query.type);

      if (!TRIP_TYPES.includes(type)) {
        throw badRequest("VALIDATION_ERROR", "Der Fahrttyp ist ungültig.");
      }

      parameters.push(type);
      conditions.push(`t.type = $${parameters.length}::trip_type`);
    }

    if (request.query.specialCategory) {
      const specialCategory = String(request.query.specialCategory);

      if (!SPECIAL_CATEGORIES.includes(specialCategory)) {
        throw badRequest("VALIDATION_ERROR", "Die Sonderkategorie ist ungültig.");
      }

      parameters.push(specialCategory);
      conditions.push(`t.special_category = $${parameters.length}`);
    }

    if (request.query.from) {
      const from = new Date(String(request.query.from));

      if (Number.isNaN(from.getTime())) {
        throw badRequest("VALIDATION_ERROR", "Der Parameter „from“ ist ungültig.");
      }

      parameters.push(from);
      conditions.push(`t.started_at >= $${parameters.length}`);
    }

    if (request.query.to) {
      const to = new Date(String(request.query.to));

      if (Number.isNaN(to.getTime())) {
        throw badRequest("VALIDATION_ERROR", "Der Parameter „to“ ist ungültig.");
      }

      parameters.push(to);
      conditions.push(`t.started_at <= $${parameters.length}`);
    }

    const limit = queryInteger(request.query.limit, "limit", {
      fallback: 100,
      minimum: 1,
      maximum: 500,
    });
    const offset = queryInteger(request.query.offset, "offset", {
      fallback: 0,
      minimum: 0,
      maximum: 10_000_000,
    });

    parameters.push(limit);
    const limitParameter = `$${parameters.length}`;
    parameters.push(offset);
    const offsetParameter = `$${parameters.length}`;

    const result = await pool.query(
      `
        SELECT ${TRIP_WITH_TAGS_SELECT}
        FROM trips t
        INNER JOIN vehicles v
          ON v.id = t.vehicle_id
        LEFT JOIN trip_tags tt
          ON tt.trip_id = t.id
          AND tt.user_id = t.user_id
        LEFT JOIN tags tag
          ON tag.id = tt.tag_id
          AND tag.user_id = t.user_id
        WHERE ${conditions.join(" AND ")}
        GROUP BY t.id, v.id
        ORDER BY t.started_at DESC, t.id DESC
        LIMIT ${limitParameter}
        OFFSET ${offsetParameter}
      `,
      parameters,
    );

    const trips = result.rows.map(mapTrip);
    // Opt-in: fehlende Stände aus Ablesungen und Fahrtstrecken berechnen
    response.json(request.query.odometer === "calculated"
      ? await withCalculatedOdometer(request.auth.userId, trips)
      : trips);
  }),
);

tripRoutes.post(
  "/",
  asyncHandler(async (request, response) => {
    const input = parseTripInput(
      request.body,
    );
    const extras = parseManualTripExtras(request.body);
    if (extras.distanceMeters != null && !input.endedAt) {
      throw badRequest("VALIDATION_ERROR", "Eine Strecke ist nur bei beendeten Fahrten möglich.");
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      if (
        !(await ensureOwnedVehicle(
          client,
          request.auth.userId,
          input.vehicleId,
          input.startedAt,
        ))
      ) {
        throw badRequest(
          "VEHICLE_NOT_FOUND",
          "Das Fahrzeug wurde nicht gefunden.",
        );
      }

      const status = input.endedAt
        ? "completed"
        : "recording";

      const durationSeconds = input.endedAt
        ? Math.max(
            0,
            Math.round(
              (input.endedAt.getTime() -
                input.startedAt.getTime()) /
                1000,
            ),
          )
        : null;

      const result = await client.query(
        `
          INSERT INTO trips (
            user_id,
            vehicle_id,
            type,
            special_category,
            status,
            started_at,
            ended_at,
            start_address,
            end_address,
            purpose,
            contact,
            notes,
            duration_seconds,
            start_timezone,
            end_timezone,
            source,
            completed_at,
            start_lat,
            start_lon,
            end_lat,
            end_lon,
            distance_meters
          )
          VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            $8, $9, $10, $11, $12, $13,
            $14, COALESCE($15, $14),
            'manual',
            CASE
              WHEN $5::trip_status = 'completed'
                THEN now()
              ELSE NULL
            END,
            $16, $17, $18, $19, $20
          )
          RETURNING id
        `,
        [
          request.auth.userId,
          input.vehicleId,
          input.category,
          input.specialCategory,
          status,
          input.startedAt,
          input.endedAt,
          input.startAddress,
          input.endAddress,
          input.purpose,
          input.contact,
          input.notes,
          durationSeconds,
          input.startTimeZone ?? null,
          input.endTimeZone ?? null,
          extras.start?.lat ?? null,
          extras.start?.lon ?? null,
          extras.end?.lat ?? null,
          extras.end?.lon ?? null,
          extras.distanceMeters,
        ],
      );

      await setTripReimbursementRate(
        client,
        request.auth.userId,
        result.rows[0].id,
        input.reimbursementRateEur,
      );

      await replaceTripTags(
        client,
        request.auth.userId,
        result.rows[0].id,
        input.tagIds || [],
      );

      const trip = await getOwnedTrip(
        client,
        request.auth.userId,
        result.rows[0].id,
      );

      await client.query("COMMIT");

      response
        .status(201)
        .json(mapTrip(trip));
    } catch (error) {
      await client.query("ROLLBACK");

      if (error?.code === "TAG_NOT_FOUND") {
        throw badRequest(
          "TAG_NOT_FOUND",
          error.message,
        );
      }

      throw error;
    } finally {
      client.release();
    }
  }),
);


tripRoutes.post(
  "/:id/split",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const splitPointId = uuidValue(request.body?.pointId, "pointId");
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      const trip = await getOwnedTrip(client, request.auth.userId, tripId);
      if (!trip) throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
      if (trip.status !== "completed") {
        throw badRequest("TRIP_NOT_COMPLETED", "Nur abgeschlossene Fahrten können geteilt werden.");
      }

      const pointsResult = await client.query(
        `SELECT * FROM track_points WHERE trip_id = $1
         ORDER BY sequence_number, recorded_at, id FOR UPDATE`,
        [tripId],
      );
      const splitIndex = pointsResult.rows.findIndex((point) => point.id === splitPointId);
      if (splitIndex <= 0 || splitIndex >= pointsResult.rows.length - 1) {
        throw badRequest("INVALID_SPLIT_POINT", "Zum Teilen muss ein innerer GPS-Punkt gewählt werden.");
      }

      const points = pointsResult.rows;
      const secondPoints = points.slice(splitIndex);
      const splitAt = new Date(points[splitIndex].recorded_at);
      const originalEnd = trip.ended_at;

      const created = await client.query(
        `INSERT INTO trips (
           user_id, vehicle_id, type, special_category, status, started_at, ended_at,
           start_lat, start_lon, end_lat, end_lon, start_address, end_address,
           purpose, contact, notes, source, completed_at, start_timezone, end_timezone
         )
         VALUES ($1,$2,$3,$4,'completed',$5,$6,$7,$8,$9,$10,NULL,$11,$12,$13,$14,$15,now(),$16,$17)
         RETURNING id`,
        [
          request.auth.userId, trip.vehicle_id, trip.type, trip.special_category, splitAt, originalEnd,
          Number(points[splitIndex].lat), Number(points[splitIndex].lon),
          trip.end_lat, trip.end_lon, trip.end_address, trip.purpose, trip.contact,
          trip.notes, trip.source,
          trip.end_timezone ?? trip.start_timezone ?? null, trip.end_timezone ?? null,
        ],
      );
      const secondId = created.rows[0].id;
      // Der Tachostand am Ziel gehört jetzt zur zweiten Fahrt
      await client.query(
        `UPDATE trips SET end_odometer_meters=(SELECT end_odometer_meters FROM trips WHERE id=$2) WHERE id=$1`,
        [secondId, tripId],
      );

      await client.query(
        `UPDATE trips SET ended_at=$3, end_lat=$4, end_lon=$5, end_address=NULL,
          end_odometer_meters=NULL,
          version=version+1, completed_at=now()
         WHERE id=$1 AND user_id=$2`,
        [tripId, request.auth.userId, splitAt, Number(points[splitIndex].lat), Number(points[splitIndex].lon)],
      );

      await client.query(
        `UPDATE track_points SET trip_id=$1, sequence_number=m.new_sequence
         FROM (
           SELECT id, row_number() OVER (ORDER BY sequence_number, recorded_at, id) - 1 AS new_sequence
           FROM track_points WHERE id = ANY($2::uuid[])
         ) m
         WHERE track_points.id=m.id`,
        [secondId, secondPoints.map((point) => point.id)],
      );

      // The selected split point belongs to both resulting routes:
      // it remains sequence 0 of the second trip and is cloned as the final
      // track point of the first trip.
      await client.query(
        `INSERT INTO track_points (
           trip_id, sequence_number, lat, lon, altitude_meters, accuracy_meters,
           speed_mps, bearing_degrees, recorded_at, point_source
         )
         SELECT $1,
                COALESCE((SELECT MAX(sequence_number) + 1 FROM track_points WHERE trip_id=$1), 0),
                lat, lon, altitude_meters, accuracy_meters, speed_mps, bearing_degrees, recorded_at, point_source
         FROM track_points
         WHERE id=$2 AND trip_id=$3`,
        [tripId, splitPointId, secondId],
      );

      const tagResult = await client.query(
        `SELECT tag_id FROM trip_tags WHERE trip_id=$1 AND user_id=$2`,
        [tripId, request.auth.userId],
      );
      await replaceTripTags(client, request.auth.userId, secondId, tagResult.rows.map((row) => row.tag_id));

      await recalculateTripMetrics(client, tripId);
      await recalculateTripMetrics(client, secondId);

      await appendTripHistory(client, {
        tripId, userId: request.auth.userId, eventType: "TRIP_SPLIT",
        metadata: { splitAt: splitAt.toISOString(), splitPointId, resultingTripIds: [tripId, secondId] },
      });
      await appendTripHistory(client, {
        tripId: secondId, userId: request.auth.userId, eventType: "TRIP_SPLIT",
        metadata: { splitAt: splitAt.toISOString(), splitPointId, sourceTripId: tripId, resultingTripIds: [tripId, secondId] },
      });

      const first = await getOwnedTrip(client, request.auth.userId, tripId);
      const second = await getOwnedTrip(client, request.auth.userId, secondId);
      await client.query("COMMIT");
      response.json({ trips: [mapTrip(first), mapTrip(second)] });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

tripRoutes.post(
  "/merge",
  asyncHandler(async (request, response) => {
    const rawIds = Array.isArray(request.body?.tripIds) ? request.body.tripIds : [];
    const tripIds = [...new Set(rawIds.map((id) => uuidValue(String(id), "tripId")))];
    if (tripIds.length < 2 || tripIds.length > 20) {
      throw badRequest("VALIDATION_ERROR", "Zum Zusammenführen müssen 2 bis 20 Fahrten gewählt werden.");
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const tripsResult = await client.query(
        `SELECT * FROM trips WHERE user_id=$1 AND id=ANY($2::uuid[]) AND archived_at IS NULL
         ORDER BY started_at, id FOR UPDATE`,
        [request.auth.userId, tripIds],
      );
      if (tripsResult.rowCount !== tripIds.length) {
        throw notFound("TRIP_NOT_FOUND", "Mindestens eine Fahrt wurde nicht gefunden.");
      }
      const trips = tripsResult.rows;
      if (trips.some((trip) => trip.status !== "completed")) {
        throw badRequest("TRIP_NOT_COMPLETED", "Nur abgeschlossene Fahrten können zusammengeführt werden.");
      }
      if (new Set(trips.map((trip) => trip.vehicle_id)).size !== 1) {
        throw badRequest("VEHICLE_MISMATCH", "Es können nur Fahrten desselben Fahrzeugs zusammengeführt werden.");
      }

      const target = trips[0];
      const sourceIds = trips.slice(1).map((trip) => trip.id);
      const last = trips[trips.length - 1];

      // Every trip starts its point sequence at 0. Moving source points to
      // the target trip without changing the sequence first violates the
      // UNIQUE (trip_id, sequence_number) constraint. Append all source
      // points behind the current target sequence with unique numbers.
      await client.query(
        `WITH target_max AS (
           SELECT COALESCE(MAX(sequence_number), -1) AS max_sequence
           FROM track_points
           WHERE trip_id=$1
         ),
         source_order AS (
           SELECT tp.id,
                  row_number() OVER (
                    ORDER BY t.started_at, tp.recorded_at, tp.sequence_number, tp.id
                  ) - 1 AS offset_sequence
           FROM track_points tp
           INNER JOIN trips t ON t.id=tp.trip_id
           WHERE tp.trip_id=ANY($2::uuid[])
         )
         UPDATE track_points tp
         SET trip_id=$1,
             sequence_number=target_max.max_sequence + 1 + source_order.offset_sequence
         FROM source_order, target_max
         WHERE tp.id=source_order.id`,
        [target.id, sourceIds],
      );

      // Normalize the merged route to a dense 0..n sequence. Use a temporary
      // offset first so the unique index cannot collide while rows are being
      // renumbered.
      const mergePointCountResult = await client.query(
        `SELECT COUNT(*)::bigint AS point_count FROM track_points WHERE trip_id=$1`,
        [target.id],
      );
      const mergePointCount = Number(mergePointCountResult.rows[0]?.point_count || 0);
      const sequenceOffset = mergePointCount + 1;

      await client.query(
        `UPDATE track_points
         SET sequence_number=sequence_number+$2
         WHERE trip_id=$1`,
        [target.id, sequenceOffset],
      );

      await client.query(
        `WITH ordered AS (
           SELECT id,
                  row_number() OVER (
                    ORDER BY recorded_at, sequence_number, id
                  ) - 1 AS seq
           FROM track_points
           WHERE trip_id=$1
         )
         UPDATE track_points
         SET sequence_number=ordered.seq
         FROM ordered
         WHERE track_points.id=ordered.id`,
        [target.id],
      );

      await client.query(
        `INSERT INTO trip_tags(user_id,trip_id,tag_id)
         SELECT $1,$2,tag_id FROM trip_tags WHERE trip_id=ANY($3::uuid[])
         ON CONFLICT (trip_id,tag_id) DO NOTHING`,
        [request.auth.userId, target.id, tripIds],
      );

      await client.query(
        `UPDATE trips SET ended_at=$3, end_lat=$4, end_lon=$5, end_address=$6,
          type=CASE WHEN NOT EXISTS (
            SELECT 1 FROM trips x WHERE x.id=ANY($7::uuid[]) AND x.type<>$8::trip_type
          ) THEN $8::trip_type ELSE 'unclassified'::trip_type END,
          special_category=CASE WHEN NOT EXISTS (
            SELECT 1 FROM trips x
            WHERE x.id=ANY($7::uuid[])
              AND x.special_category IS DISTINCT FROM $11
          ) THEN $11 ELSE NULL END,
          purpose=CASE WHEN NOT EXISTS (
            SELECT 1 FROM trips x WHERE x.id=ANY($7::uuid[]) AND x.purpose IS DISTINCT FROM $9
          ) THEN $9 ELSE NULL END,
          contact=CASE WHEN NOT EXISTS (
            SELECT 1 FROM trips x WHERE x.id=ANY($7::uuid[]) AND x.contact IS DISTINCT FROM $10
          ) THEN $10 ELSE NULL END,
          end_odometer_meters=CASE
            WHEN start_odometer_meters IS NULL OR $12::bigint >= start_odometer_meters THEN $12::bigint
          END,
          version=version+1, completed_at=now()
         WHERE id=$1 AND user_id=$2`,
        [target.id, request.auth.userId, last.ended_at, last.end_lat, last.end_lon, last.end_address,
         tripIds, target.type, target.purpose, target.contact, target.special_category,
         last.end_odometer_meters],
      );

      await client.query(
        `UPDATE trips SET archived_at=now(), version=version+1 WHERE user_id=$1 AND id=ANY($2::uuid[])`,
        [request.auth.userId, sourceIds],
      );
      await recalculateTripMetrics(client, target.id);

      await appendTripHistory(client, {
        tripId: target.id, userId: request.auth.userId, eventType: "TRIP_MERGED",
        metadata: { sourceTripIds: tripIds, resultingTripId: target.id },
      });
      for (const sourceId of sourceIds) {
        await appendTripHistory(client, {
          tripId: sourceId, userId: request.auth.userId, eventType: "TRIP_MERGED",
          metadata: { sourceTripIds: tripIds, resultingTripId: target.id },
        });
      }

      const merged = await getOwnedTrip(client, request.auth.userId, target.id);
      await client.query("COMMIT");
      response.json({ trip: mapTrip(merged), sourceTripIds: tripIds });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

tripRoutes.get(
  "/:id/assignable-drivers",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const trip = await getOwnedTrip(pool, request.auth.userId, tripId, { includeTags: false });
    if (!trip) throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
    const ownerResult = await pool.query(
      `SELECT u.id, u.username, u.display_name
       FROM vehicles v INNER JOIN users u ON u.id=v.user_id WHERE v.id=$1 LIMIT 1`,
      [trip.vehicle_id],
    );
    const owner = ownerResult.rows[0];
    const requesterIsOwner = owner?.id === request.auth.userId;
    if (!requesterIsOwner) {
      return response.json(owner ? [{
        userId: owner.id, username: owner.username, displayName: owner.display_name,
        isOwner: true, returnOnly: true,
      }] : []);
    }
    const result = await pool.query(
      `SELECT u.id, u.username, u.display_name, (u.id=v.user_id) AS is_owner
       FROM vehicles v INNER JOIN users u ON u.id=v.user_id WHERE v.id=$1
       UNION
       SELECT u.id, u.username, u.display_name, false AS is_owner
       FROM vehicle_shares s INNER JOIN users u ON u.id=s.user_id WHERE s.vehicle_id=$1
       ORDER BY is_owner DESC, display_name, username`,
      [trip.vehicle_id],
    );
    response.json(result.rows.map((row) => ({
      userId: row.id, username: row.username, displayName: row.display_name,
      isOwner: row.is_owner, returnOnly: false,
    })));
  }),
);

tripRoutes.post(
  "/:id/assign-driver",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const body = objectBody(request.body);
    const targetUserId = uuidField(body, "userId", true);
    const reason = stringField(body, "reason", { maximum: 500 });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const trip = await getOwnedTrip(client, request.auth.userId, tripId, { includeTags: false });
      if (!trip) throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
      if (trip.status !== "completed") throw badRequest("TRIP_NOT_COMPLETED", "Nur abgeschlossene Fahrten können einem Fahrer zugewiesen werden.");
      const ownerResult = await client.query(`SELECT user_id FROM vehicles WHERE id=$1 LIMIT 1`, [trip.vehicle_id]);
      const ownerUserId = ownerResult.rows[0]?.user_id;
      const requesterIsOwner = ownerUserId === request.auth.userId;
      if (!requesterIsOwner) {
        if (trip.user_id !== request.auth.userId) {
          throw badRequest("DRIVER_ASSIGNMENT_FORBIDDEN", "Nur der Fahrzeugbesitzer darf Fahrten anderer Benutzer verschieben.");
        }
        if (targetUserId !== ownerUserId) {
          throw badRequest("DRIVER_ASSIGNMENT_FORBIDDEN", "Eine geteilte Fahrt kann nur an den Fahrzeugbesitzer zurückgegeben werden.");
        }
        if (!reason?.trim()) {
          throw badRequest("RETURN_REASON_REQUIRED", "Bitte gib einen Grund für die Rückgabe an.");
        }
      } else {
        const allowed = await client.query(
          `SELECT EXISTS(
             SELECT 1 FROM vehicles v WHERE v.id=$1 AND v.user_id=$2
             UNION ALL
             SELECT 1 FROM vehicle_shares s WHERE s.vehicle_id=$1 AND s.user_id=$2
           ) AS allowed`, [trip.vehicle_id,targetUserId],
        );
        if (!allowed.rows[0]?.allowed) throw badRequest("DRIVER_NOT_ALLOWED", "Der Benutzer hat keine Freigabe für dieses Fahrzeug.");
      }
      if (targetUserId === trip.user_id) {
        const unchanged = await getOwnedTrip(client, request.auth.userId, tripId);
        await client.query("COMMIT");
        return response.json(mapTrip(unchanged));
      }
      const oldUserId = trip.user_id;
      await client.query(`DELETE FROM trip_tags WHERE trip_id=$1`, [tripId]);
      await client.query(`UPDATE trips SET user_id=$2, version=version+1 WHERE id=$1`, [tripId,targetUserId]);
      await appendTripHistory(client,{
        tripId,userId:oldUserId,actorUserId:request.auth.userId,eventType:"DRIVER_ASSIGNED",
        metadata:{
          fromUserId:oldUserId,toUserId:targetUserId,vehicleId:trip.vehicle_id,
          assignmentType:requesterIsOwner?"owner_assignment":"returned_to_owner",
          reason:reason?.trim() || null,
        }
      });
      const updated = await getOwnedTrip(client,targetUserId,tripId);
      await client.query("COMMIT");
      response.json(mapTrip(updated));
    } catch(error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }),
);

tripRoutes.get(
  "/:id/suggestions",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const trip = await getOwnedTrip(pool, request.auth.userId, tripId, { includeTags: false });
    if (!trip) throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
    response.json(await getTripSuggestions(request.auth.userId, trip));
  }),
);

// KI-Vorschlag zur Fahrtart jetzt anfordern (z. B. für ältere Fahrten) – nur ein Vorschlag
tripRoutes.post(
  "/:id/suggestions/ai",
  asyncHandler(async (request, response) => {
    if (!config.features.aiClassification) {
      throw notFound("FEATURE_DISABLED", "KI-Vorschläge sind auf diesem Server nicht aktiviert.");
    }
    const tripId = uuidValue(request.params.id);
    const trip = await getOwnedTrip(pool, request.auth.userId, tripId, { includeTags: false });
    if (!trip) throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
    let result;
    try {
      result = await generateAiSuggestion(request.auth.userId, tripId, { force: true });
    } catch (error) {
      throw serviceUnavailable("AI_FAILED", error.message || "Die KI konnte keinen Vorschlag machen.");
    }
    if (result.status === "unavailable") {
      throw badRequest("AI_NOT_CONFIGURED", "Es ist kein KI-Anbieter eingerichtet.");
    }
    if (result.status === "disabledByUser") {
      throw badRequest("AI_DISABLED_BY_USER", "KI-Vorschläge sind in deinem Profil ausgeschaltet.");
    }
    if (result.status === "skipped") {
      throw badRequest("TRIP_NOT_COMPLETED", "Nur abgeschlossene Fahrten lassen sich einordnen.");
    }
    response.json(await getTripSuggestions(request.auth.userId, trip));
  }),
);

tripRoutes.post(
  "/:id/suggestions/ai/dismiss",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const trip = await getOwnedTrip(pool, request.auth.userId, tripId, { includeTags: false });
    if (!trip) throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
    await dismissAiSuggestion(request.auth.userId, tripId);
    response.json(await getTripSuggestions(request.auth.userId, trip));
  }),
);

tripRoutes.post(
  "/:id/route-correction",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const points = Array.isArray(request.body?.points) ? request.body.points : [];
    if (points.length < 2 || points.length > 10000) {
      throw badRequest("VALIDATION_ERROR", "Die korrigierte Route muss 2 bis 10000 Punkte enthalten.");
    }
    const normalized = points.map((point, index) => {
      const lat=Number(point.latitude), lon=Number(point.longitude);
      if(!Number.isFinite(lat)||lat < -90||lat > 90||!Number.isFinite(lon)||lon < -180||lon > 180)
        throw badRequest("VALIDATION_ERROR", `Routenpunkt ${index + 1} ist ungültig.`);
      return {lat,lon};
    });
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      const trip=await getOwnedTrip(client,request.auth.userId,tripId,{includeTags:false});
      if(!trip) throw notFound("TRIP_NOT_FOUND","Die Fahrt wurde nicht gefunden.");
      if(trip.status!=="completed") throw badRequest("TRIP_NOT_COMPLETED","Nur abgeschlossene Fahrten können korrigiert werden.");
      const times=await client.query(`SELECT min(recorded_at) AS first_at,max(recorded_at) AS last_at FROM track_points WHERE trip_id=$1`,[tripId]);
      const firstAt=new Date(times.rows[0]?.first_at || trip.started_at);
      const lastAt=new Date(times.rows[0]?.last_at || trip.ended_at);
      await client.query(`DELETE FROM track_points WHERE trip_id=$1`,[tripId]);
      for(let i=0;i<normalized.length;i++){
        const ratio=normalized.length===1?0:i/(normalized.length-1);
        const at=new Date(firstAt.getTime()+(lastAt.getTime()-firstAt.getTime())*ratio);
        await client.query(`INSERT INTO track_points(trip_id,sequence_number,lat,lon,recorded_at,point_source)
          VALUES($1,$2,$3,$4,$5,'manual')`,[tripId,i,normalized[i].lat,normalized[i].lon,at]);
      }
      await recalculateTripMetrics(client,tripId);
      await appendTripHistory(client,{tripId,userId:request.auth.userId,eventType:"ROUTE_CORRECTED",
        metadata:{pointCount:normalized.length,method:"manual-map"}});
      const updated=await getOwnedTrip(client,request.auth.userId,tripId);
      await client.query("COMMIT");
      response.json(mapTrip(updated));
    } catch(error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }),
);

// Einzelne GPS-Punkte entfernen, z. B. Sprünge durch schlechten Empfang. Distanz,
// Start-/Zielkoordinaten und Dauer werden neu berechnet; die entfernten Punkte stehen
// mit Koordinaten und Zeit in der Fahrthistorie.
tripRoutes.post(
  "/:id/points/remove",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const body = objectBody(request.body);
    const ids = Array.isArray(body.pointIds) ? body.pointIds : null;
    if (!ids || ids.length < 1 || ids.length > 5000) {
      throw badRequest("VALIDATION_ERROR", "pointIds muss 1 bis 5000 Punkt-IDs enthalten.");
    }
    const pointIds = [...new Set(ids.map((id, index) => uuidValue(id, `pointIds[${index}]`)))];

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const trip = await getOwnedTrip(client, request.auth.userId, tripId, { includeTags: false });
      if (!trip) throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
      if (trip.status !== "completed") {
        throw badRequest("TRIP_NOT_COMPLETED", "Punkte können nur bei abgeschlossenen Fahrten entfernt werden.");
      }

      const counts = await client.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE id = ANY($2::uuid[]))::int AS matched
         FROM track_points WHERE trip_id = $1`,
        [tripId, pointIds],
      );
      const { total, matched } = counts.rows[0];
      if (matched !== pointIds.length) {
        throw badRequest("POINT_NOT_FOUND", "Mindestens ein Punkt gehört nicht zu dieser Fahrt.");
      }
      if (total - matched < 2) {
        throw badRequest("TOO_FEW_POINTS", "Eine Fahrt muss mindestens zwei Punkte behalten.");
      }

      const removed = await client.query(
        `DELETE FROM track_points WHERE trip_id = $1 AND id = ANY($2::uuid[])
         RETURNING sequence_number, lat, lon, recorded_at`,
        [tripId, pointIds],
      );
      // Nimmt die geänderten Punkte als Grundlage und verwirft altes Map-Matching.
      // Die Änderung an trips protokolliert der Trigger zusätzlich als UPDATED.
      await recalculateTripMetrics(client, tripId);
      const updated = await getOwnedTrip(client, request.auth.userId, tripId);
      const meters = (value) => (value == null ? null : Number(value));
      await appendTripHistory(client, {
        tripId,
        userId: request.auth.userId,
        eventType: "POINTS_REMOVED",
        changedFields: { distanceMeters: true },
        oldValues: { distanceMeters: meters(trip.distance_meters) },
        newValues: { distanceMeters: meters(updated.distance_meters) },
        metadata: {
          removedCount: removed.rowCount,
          remainingCount: total - matched,
          points: removed.rows
            .sort((a, b) => Number(a.sequence_number) - Number(b.sequence_number))
            .map((point) => ({
              sequenceNumber: Number(point.sequence_number),
              lat: Number(point.lat),
              lon: Number(point.lon),
              recordedAt: point.recorded_at,
            })),
        },
      });
      await client.query("COMMIT");
      response.json(mapTrip(updated));
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

// Fahrt-Editor: Punkte, Start/Ende und Adressen in einem Schritt speichern
tripRoutes.put(
  "/:id/route",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    response.json(await saveTripRoute(request.auth.userId, tripId, objectBody(request.body)));
  }),
);

// Erzeugte Punkte verwerfen und die Route zwischen gemessenen und gesetzten Punkten neu routen
tripRoutes.post(
  "/:id/route/recalculate",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    response.json(await recalculateTripRoute(request.auth.userId, tripId));
  }),
);

// Lücken (z. B. App vom System beendet) mit Standortpunkten aus der Dawarich-Instanz
// des Benutzers füllen; vorhandene Punkte bleiben unverändert.
tripRoutes.post(
  "/:id/dawarich-import",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const preview = request.body?.preview === true;
    response.json(await importTripPointsFromDawarich(request.auth.userId, tripId, { preview }));
  }),
);

tripRoutes.get(
  "/:id/history",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const trip = await getOwnedTrip(
      pool,
      request.auth.userId,
      tripId,
      { includeArchived: true, includeTags: false },
    );

    if (!trip) {
      throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
    }

    const result = await pool.query(
      `
        SELECT
          h.id,
          h.trip_id,
          h.user_id,
          h.actor_user_id,
          h.event_type,
          h.changed_fields,
          h.old_values,
          h.new_values,
          h.metadata,
          h.previous_hash,
          h.entry_hash,
          h.created_at,
          u.display_name AS actor_display_name,
          u.username AS actor_username,
          u.email AS actor_email
        FROM trip_history h
        LEFT JOIN users u
          ON u.id = h.actor_user_id
        WHERE h.trip_id = $1
          AND h.user_id = $2
        ORDER BY h.created_at ASC, h.id ASC
      `,
      [tripId, request.auth.userId],
    );

    response.json(
      result.rows.map((row) => ({
        id: String(row.id),
        tripId: row.trip_id,
        eventType: row.event_type,
        changedFields: row.changed_fields || {},
        oldValues: row.old_values ?? null,
        newValues: row.new_values ?? null,
        metadata: row.metadata || {},
        previousHash: row.previous_hash ?? null,
        entryHash: row.entry_hash ?? null,
        actor: row.actor_user_id
          ? {
              id: row.actor_user_id,
              displayName: row.actor_display_name ?? null,
              username: row.actor_username ?? null,
              email: row.actor_email ?? null,
            }
          : null,
        createdAt: row.created_at,
      })),
    );
  }),
);

// Auf das Straßennetz gelegte Route (Map-Matching), falls vorhanden
tripRoutes.get(
  "/:id/matched-route",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const trip = await getOwnedTrip(pool, request.auth.userId, tripId, { includeTags: false });

    if (!trip) {
      throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
    }

    const result = await pool.query(
      `SELECT status, provider, message, point_count, raw_distance_meters,
              matched_distance_meters, confidence, route, matched_at
       FROM trip_map_matches WHERE trip_id = $1`,
      [tripId],
    );

    if (!result.rowCount) {
      throw notFound("MAP_MATCH_NOT_FOUND", "Für diese Fahrt gibt es noch kein Map-Matching.");
    }

    const row = result.rows[0];
    response.json({
      tripId,
      status: row.status,
      provider: row.provider,
      message: row.message,
      pointCount: Number(row.point_count),
      rawDistanceMeters: row.raw_distance_meters == null ? null : Number(row.raw_distance_meters),
      matchedDistanceMeters: row.matched_distance_meters == null ? null : Number(row.matched_distance_meters),
      confidence: row.confidence == null ? null : Number(row.confidence),
      coordinates: row.route || [],
      matchedAt: row.matched_at,
    });
  }),
);

tripRoutes.get(
  "/:id/points",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const trip = await getOwnedTrip(pool, request.auth.userId, tripId, {
      includeTags: false,
    });

    if (!trip) {
      throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
    }

    const result = await pool.query(
      `
        SELECT *
        FROM track_points
        WHERE trip_id = $1
        ORDER BY sequence_number, recorded_at, id
      `,
      [tripId],
    );

    response.json(result.rows.map(mapTrackPoint));
  }),
);

// Tachostände einer Fahrt setzen: fehlendes Feld = unverändert, null = leeren
tripRoutes.put(
  "/:id/odometer",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const body = objectBody(request.body);
    const meters = (name) => {
      const km = numberField(body, name, { nullable: true, minimum: 0, maximum: 10_000_000 });
      return km == null ? km : Math.round(km * 1000);
    };
    const start = meters("startOdometerKm");
    const end = meters("endOdometerKm");

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        `SELECT start_odometer_meters, end_odometer_meters FROM trips
          WHERE id=$1 AND user_id=$2 AND archived_at IS NULL FOR UPDATE`,
        [tripId, request.auth.userId],
      );
      if (current.rowCount === 0) throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");

      const nextStart = start === undefined ? current.rows[0].start_odometer_meters : start;
      const nextEnd = end === undefined ? current.rows[0].end_odometer_meters : end;
      if (nextStart != null && nextEnd != null && Number(nextEnd) < Number(nextStart)) {
        throw badRequest("ODOMETER_REVERSED", "Der Endkilometerstand darf nicht kleiner als der Anfangskilometerstand sein.");
      }

      await client.query(
        `UPDATE trips SET start_odometer_meters=$3, end_odometer_meters=$4, version=version+1
          WHERE id=$1 AND user_id=$2`,
        [tripId, request.auth.userId, nextStart, nextEnd],
      );
      const trip = await getOwnedTrip(client, request.auth.userId, tripId);
      await client.query("COMMIT");
      response.json(mapTrip(trip));
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

tripRoutes.put(
  "/:id/classify",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const body = objectBody(request.body);
    const category = body.category !== undefined
      ? enumField(body, "category", TRIP_TYPES, { required: true })
      : enumField(body, "type", TRIP_TYPES, { required: true });
    const hasSpecialCategory = body.specialCategory !== undefined;
    const requestedSpecialCategory =
      body.specialCategory === null
        ? null
        : enumField(body, "specialCategory", SPECIAL_CATEGORIES, { nullable: true });
    // Fahrtzweck, Kontakt und Notiz: nur übernehmen, wenn sie mitgeschickt werden; "" löscht
    const textFields = [["purpose", 1000], ["contact", 1000], ["notes", 20_000]]
      .filter(([name]) => body[name] !== undefined)
      .map(([name, maximum]) => [name, stringField(body, name, { nullable: true, maximum }) || null]);
    const reimbursementRate = parseReimbursementRate(body);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await getOwnedTrip(client, request.auth.userId, tripId, { includeTags: false });
      if (!existing) {
        throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
      }

      const specialCategory = hasSpecialCategory
        ? requestedSpecialCategory ?? null
        : existing.special_category ?? null;

      const next = { type: category, special_category: specialCategory };
      for (const [name, value] of textFields) next[name] = value;

      const changedFields = {};
      const oldValues = {};
      const newValues = {};
      for (const [name, value] of Object.entries(next)) {
        const old = existing[name] ?? null;
        oldValues[name] = old;
        newValues[name] = value;
        if (old !== value) changedFields[name] = { old, new: value };
      }
      if (reimbursementRate !== undefined) {
        const old = existing.reimbursement_rate_eur == null ? null : Number(existing.reimbursement_rate_eur);
        oldValues.reimbursement_rate_eur = old;
        newValues.reimbursement_rate_eur = reimbursementRate;
        if (old !== reimbursementRate) {
          changedFields.reimbursement_rate_eur = { old, new: reimbursementRate };
        }
      }

      if (Object.keys(changedFields).length > 0) {
        const columns = Object.keys(next);
        await client.query(
          `UPDATE trips
           SET ${columns.map((name, index) => `${name} = $${index + 3}`).join(", ")},
               version = version + 1
           WHERE id = $1 AND user_id = $2 AND archived_at IS NULL`,
          [tripId, request.auth.userId, ...columns.map((name) => next[name])],
        );
        await setTripReimbursementRate(client, request.auth.userId, tripId, reimbursementRate);

        await appendTripHistory(client, {
          tripId,
          userId: request.auth.userId,
          actorUserId: request.auth.userId,
          eventType: "CLASSIFIED",
          changedFields,
          oldValues,
          newValues,
          metadata: { source: "trip_classification" },
        });
      }

      const trip = await getOwnedTrip(client, request.auth.userId, tripId);
      await client.query("COMMIT");
      response.json(mapTrip(trip));
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

tripRoutes.post(
  "/:id/vehicle-places",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await getOwnedTrip(client, request.auth.userId, tripId, { includeTags: false });
      if (!existing) throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
      if (!(await applyVehiclePlaces(client, request.auth.userId, tripId))) {
        throw notFound("VEHICLE_PLACES_NOT_FOUND", "Für diese Fahrt liegen keine Orte vom Fahrzeug vor.");
      }
      const trip = await getOwnedTrip(client, request.auth.userId, tripId);
      const changedFields = {};
      const oldValues = {};
      const newValues = {};
      for (const [name, column] of [["start_address", "start_address"], ["end_address", "end_address"]]) {
        if ((existing[column] ?? null) !== (trip[column] ?? null)) {
          changedFields[name] = { old: existing[column] ?? null, new: trip[column] ?? null };
          oldValues[name] = existing[column] ?? null;
          newValues[name] = trip[column] ?? null;
        }
      }
      if (Object.keys(changedFields).length > 0) {
        await appendTripHistory(client, {
          tripId,
          userId: request.auth.userId,
          actorUserId: request.auth.userId,
          eventType: "UPDATED",
          changedFields,
          oldValues,
          newValues,
          metadata: { source: "vehicle_places" },
        });
      }
      await client.query("COMMIT");
      response.json(mapTrip(trip));
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

tripRoutes.delete(
  "/:id/vehicle-places",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await getOwnedTrip(client, request.auth.userId, tripId, { includeTags: false });
      if (!existing) throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
      if (!(await revertVehiclePlaces(client, request.auth.userId, tripId))) {
        throw notFound("VEHICLE_PLACES_NOT_APPLIED", "Für diese Fahrt wurden keine Orte vom Fahrzeug übernommen.");
      }
      const trip = await getOwnedTrip(client, request.auth.userId, tripId);
      const changedFields = {};
      const oldValues = {};
      const newValues = {};
      for (const [name, column] of [["start_address", "start_address"], ["end_address", "end_address"]]) {
        if ((existing[column] ?? null) !== (trip[column] ?? null)) {
          changedFields[name] = { old: existing[column] ?? null, new: trip[column] ?? null };
          oldValues[name] = existing[column] ?? null;
          newValues[name] = trip[column] ?? null;
        }
      }
      if (Object.keys(changedFields).length > 0) {
        await appendTripHistory(client, {
          tripId,
          userId: request.auth.userId,
          actorUserId: request.auth.userId,
          eventType: "UPDATED",
          changedFields,
          oldValues,
          newValues,
          metadata: { source: "vehicle_places_revert" },
        });
      }
      await client.query("COMMIT");
      response.json(mapTrip(trip));
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

tripRoutes.put(
  "/:id/tags",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(
      request.params.id,
    );
    const body = objectBody(
      request.body,
    );
    const tagIds =
      parseTagIds(body) || [];

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const trip = await getOwnedTrip(
        client,
        request.auth.userId,
        tripId,
        { includeTags: false },
      );

      if (!trip) {
        throw notFound(
          "TRIP_NOT_FOUND",
          "Die Fahrt wurde nicht gefunden.",
        );
      }

      await replaceTripTags(
        client,
        request.auth.userId,
        tripId,
        tagIds,
      );

      const updated = await getOwnedTrip(
        client,
        request.auth.userId,
        tripId,
      );

      await client.query("COMMIT");
      response.json(mapTrip(updated));
    } catch (error) {
      await client.query("ROLLBACK");

      if (error?.code === "TAG_NOT_FOUND") {
        throw badRequest(
          "TAG_NOT_FOUND",
          error.message,
        );
      }

      throw error;
    } finally {
      client.release();
    }
  }),
);

// Archived trips remain recoverable for 90 days.
// Muss vor GET /:id stehen, sonst wird „archive“ als Fahrt-ID gelesen.
tripRoutes.get(
  "/archive",
  asyncHandler(async (request, response) => {
    const result = await pool.query(
      `SELECT ${TRIP_WITH_TAGS_SELECT}
       FROM trips t
       INNER JOIN vehicles v ON v.id = t.vehicle_id
       LEFT JOIN trip_tags tt ON tt.trip_id = t.id AND tt.user_id = t.user_id
       LEFT JOIN tags tag ON tag.id = tt.tag_id AND tag.user_id = t.user_id
       WHERE t.user_id = $1 AND t.archived_at IS NOT NULL
       GROUP BY t.id, v.id
       ORDER BY t.archived_at DESC`,
      [request.auth.userId],
    );
    response.json(result.rows.map((row) => ({
      ...mapTrip(row),
      archivedAt: row.archived_at,
      purgeAt: new Date(new Date(row.archived_at).getTime() + 90 * 86400000).toISOString(),
    })));
  }),
);

tripRoutes.get(
  "/:id",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const trip = await getOwnedTrip(pool, request.auth.userId, tripId);

    if (!trip) {
      throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
    }

    response.json(mapTrip(trip));
  }),
);

tripRoutes.put(
  "/:id",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(
      request.params.id,
    );
    const input = parseTripInput(
      request.body,
    );

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      if (
        !(await ensureOwnedVehicle(
          client,
          request.auth.userId,
          input.vehicleId,
          input.startedAt,
        ))
      ) {
        throw badRequest(
          "VEHICLE_NOT_FOUND",
          "Das Fahrzeug wurde nicht gefunden.",
        );
      }

      const status = input.endedAt
        ? "completed"
        : "recording";

      const durationSeconds = input.endedAt
        ? Math.max(
            0,
            Math.round(
              (input.endedAt.getTime() -
                input.startedAt.getTime()) /
                1000,
            ),
          )
        : null;

      const result = await client.query(
        `
          UPDATE trips
          SET
            vehicle_id = $3,
            type = $4,
            special_category = $5,
            status = $6::trip_status,
            started_at = $7,
            ended_at = $8,
            start_address = $9,
            end_address = $10,
            purpose = $11,
            contact = $12,
            notes = $13,
            duration_seconds =
              COALESCE(
                duration_seconds,
                $14
              ),
            start_timezone = CASE WHEN $15::boolean THEN $16 ELSE start_timezone END,
            end_timezone = CASE WHEN $17::boolean THEN $18 ELSE end_timezone END,
            completed_at = CASE
              WHEN $6::trip_status = 'completed'
                THEN COALESCE(
                  completed_at,
                  now()
                )
              ELSE NULL
            END,
            version = version + 1
          WHERE id = $1
            AND user_id = $2
            AND archived_at IS NULL
          RETURNING id
        `,
        [
          tripId,
          request.auth.userId,
          input.vehicleId,
          input.category,
          input.specialCategory,
          status,
          input.startedAt,
          input.endedAt,
          input.startAddress,
          input.endAddress,
          input.purpose,
          input.contact,
          input.notes,
          durationSeconds,
          input.startTimeZone !== undefined,
          input.startTimeZone ?? null,
          input.endTimeZone !== undefined,
          input.endTimeZone ?? null,
        ],
      );

      if (result.rowCount === 0) {
        throw notFound(
          "TRIP_NOT_FOUND",
          "Die Fahrt wurde nicht gefunden.",
        );
      }

      await setTripReimbursementRate(
        client,
        request.auth.userId,
        tripId,
        input.reimbursementRateEur,
      );

      if (input.tagIds !== undefined) {
        await replaceTripTags(
          client,
          request.auth.userId,
          tripId,
          input.tagIds,
        );
      }

      const trip = await getOwnedTrip(
        client,
        request.auth.userId,
        tripId,
      );

      await client.query("COMMIT");
      response.json(mapTrip(trip));
    } catch (error) {
      await client.query("ROLLBACK");

      if (error?.code === "TAG_NOT_FOUND") {
        throw badRequest(
          "TAG_NOT_FOUND",
          error.message,
        );
      }

      throw error;
    } finally {
      client.release();
    }
  }),
);


tripRoutes.post(
  "/:id/restore",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const result = await pool.query(
      `UPDATE trips SET archived_at=NULL, version=version+1
       WHERE id=$1 AND user_id=$2 AND archived_at IS NOT NULL
       RETURNING id`,
      [tripId, request.auth.userId],
    );
    if (!result.rowCount) throw notFound("TRIP_NOT_FOUND", "Die archivierte Fahrt wurde nicht gefunden.");
    response.status(204).end();
  }),
);

tripRoutes.delete(
  "/:id/permanent",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `SELECT id FROM trips WHERE id=$1 AND user_id=$2 AND archived_at IS NOT NULL FOR UPDATE`,
        [tripId, request.auth.userId],
      );
      if (!result.rowCount) throw notFound("TRIP_NOT_FOUND", "Die archivierte Fahrt wurde nicht gefunden.");
      // Preserve referential integrity: remove this trip and its dependent records
      // through the schema's ON DELETE CASCADE constraints.
      await client.query("DELETE FROM trips WHERE id=$1 AND user_id=$2", [tripId, request.auth.userId]);
      await client.query("COMMIT");
      response.status(204).end();
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

tripRoutes.delete(
  "/:id",
  asyncHandler(async (request, response) => {
    const tripId = uuidValue(request.params.id);
    const result = await pool.query(
      `
        UPDATE trips
        SET archived_at = now(), version = version + 1
        WHERE id = $1
          AND user_id = $2
          AND archived_at IS NULL
        RETURNING id
      `,
      [tripId, request.auth.userId],
    );

    if (result.rowCount === 0) {
      throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
    }

    response.status(204).end();
  }),
);
