import { Router } from "express";
import { timeZoneField } from "../lib/timezone.js";

import { pool } from "../database/pool.js";
import {
  badRequest,
  conflict,
  notFound,
} from "../lib/errors.js";
import { mapTrip } from "../lib/mappers.js";
import {
  arrayField,
  dateTimeField,
  enumField,
  numberField,
  objectBody,
  uuidField,
  uuidValue,
} from "../lib/validation.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { requireAuth } from "../middleware/requireAuth.js";
import {
  ensureOwnedVehicle,
  getOwnedTrip,
  recalculateTripMetrics,
  replaceTripTags,
} from "../services/tripService.js";
import { reconcileCompletedTracking } from "../services/trackingReconciliationService.js";
import { queueAutoMapMatching } from "../services/mapMatchingService.js";
import { enqueueJob } from "../jobs/queue.js";

export const trackingRoutes = Router();

trackingRoutes.use(requireAuth);

trackingRoutes.post(
  "/start",
  asyncHandler(async (request, response) => {
    const body = objectBody(
      request.body,
    );
    const vehicleId = uuidField(
      body,
      "vehicleId",
      true,
    );
    // Vom Gerät beim Start erzeugte Fahrt-ID: macht den Start wiederholbar (idempotent)
    const clientTripId = uuidField(body, "clientTripId");
    const startedAt =
      dateTimeField(
        body,
        "startedAt",
        { nullable: true },
      ) || new Date();
    // Time zone of the device when the trip starts (IANA id, DST-aware)
    const startTimeZone = timeZoneField(body, "timeZone") ?? null;

    const category =
      body.category !== undefined
        ? enumField(
            body,
            "category",
            [
              "business",
              "private",
              "commute",
              "unclassified",
            ],
            { required: true },
          )
        : enumField(
            body,
            "type",
            [
              "business",
              "private",
              "commute",
              "unclassified",
            ],
          ) || "unclassified";

    const rawTagIds =
      arrayField(
        body,
        "tagIds",
        { maximum: 100 },
      ) || [];

    const tagIds = [
      ...new Set(
        rawTagIds.map((tagId) =>
          uuidValue(
            String(tagId),
            "tagId",
          ),
        ),
      ),
    ];

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      if (
        !(await ensureOwnedVehicle(
          client,
          request.auth.userId,
          vehicleId,
          startedAt,
        ))
      ) {
        throw badRequest(
          "VEHICLE_NOT_FOUND",
          "Das Fahrzeug wurde nicht gefunden.",
        );
      }

      // Wiederholter Start derselben Geräte-Fahrt (Antwort ging verloren): bestehende Fahrt liefern
      if (clientTripId) {
        const known = await client.query(
          `
            SELECT id
            FROM trips
            WHERE user_id = $1
              AND client_trip_id = $2
              AND archived_at IS NULL
            LIMIT 1
          `,
          [request.auth.userId, clientTripId],
        );
        if (known.rowCount > 0) {
          const trip = await getOwnedTrip(client, request.auth.userId, known.rows[0].id);
          await client.query("COMMIT");
          response.status(200).json(mapTrip(trip));
          return;
        }
      }

      // same_start: Fallback für Apps ohne clientTripId – gleiche Fahrt an Fahrzeug + Startzeit erkennen
      const existing = await client.query(
        `
          SELECT
            id,
            client_trip_id,
            started_at,
            vehicle_id,
            device_id IS NOT NULL AND device_id = $4::uuid AS same_device,
            $5::uuid IS NULL
              AND vehicle_id = $2
              AND abs(extract(epoch FROM started_at - $3::timestamptz)) < 0.001 AS same_start
          FROM trips
          WHERE user_id = $1
            AND status = 'recording'
            AND archived_at IS NULL
          LIMIT 1
        `,
        [request.auth.userId, vehicleId, startedAt, request.auth.deviceId ?? null, clientTripId ?? null],
      );

      // Wiederholter Start derselben Fahrt: idempotent die bestehende Aufzeichnung liefern
      if (existing.rowCount > 0 && existing.rows[0].same_start) {
        const trip = await getOwnedTrip(
          client,
          request.auth.userId,
          existing.rows[0].id,
        );
        await client.query("COMMIT");
        response.status(200).json(mapTrip(trip));
        return;
      }

      if (existing.rowCount > 0) {
        throw conflict(
          "TRACKING_ALREADY_ACTIVE",
          "Es wird bereits eine Fahrt aufgezeichnet.",
          {
            tripId:
              existing.rows[0].id,
            // Damit die App eigene, auf dem Gerät schon beendete oder verworfene Fahrten erkennt
            clientTripId: existing.rows[0].client_trip_id ?? null,
            sameDevice: existing.rows[0].same_device === true,
            vehicleId: existing.rows[0].vehicle_id,
            startedAt: existing.rows[0].started_at,
          },
        );
      }

      const result = await client.query(
        `
          INSERT INTO trips (
            user_id,
            vehicle_id,
            type,
            status,
            started_at,
            source,
            start_timezone,
            client_trip_id,
            device_id
          )
          VALUES (
            $1,
            $2,
            $3,
            'recording',
            $4,
            'android',
            $5,
            $6,
            $7
          )
          RETURNING id
        `,
        [
          request.auth.userId,
          vehicleId,
          category,
          startedAt,
          startTimeZone,
          clientTripId ?? null,
          request.auth.deviceId ?? null,
        ],
      );

      await replaceTripTags(
        client,
        request.auth.userId,
        result.rows[0].id,
        tagIds,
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

trackingRoutes.post(
  "/points",
  asyncHandler(async (request, response) => {
    const body = objectBody(request.body);
    const tripId = uuidField(body, "tripId", true);
    const points = arrayField(body, "points", {
      required: true,
      minimum: 1,
      maximum: 5000,
    }).map((point, index) => {
      const item = objectBody(point);

      return {
        lat: numberField(item, "lat", {
          required: true,
          minimum: -90,
          maximum: 90,
        }),
        lon: numberField(item, "lon", {
          required: true,
          minimum: -180,
          maximum: 180,
        }),
        altitude: numberField(item, "altitude", {
          nullable: true,
          minimum: -20_000,
          maximum: 100_000,
        }),
        accuracy: numberField(item, "accuracy", {
          nullable: true,
          minimum: 0,
          maximum: 1_000_000,
        }),
        speed: numberField(item, "speed", {
          nullable: true,
          minimum: 0,
          maximum: 10_000,
        }),
        bearing: numberField(item, "bearing", {
          nullable: true,
          minimum: 0,
          maximum: 360,
        }),
        recordedAt: dateTimeField(item, "recordedAt", {
          required: true,
        }),
        inputIndex: index,
      };
    });

    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      const trip = await getOwnedTrip(client, request.auth.userId, tripId, {
        includeTags: false,
      });

      if (!trip) {
        throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
      }

      if (trip.status !== "recording") {
        throw conflict(
          "TRIP_NOT_RECORDING",
          "Für diese Fahrt ist die Aufzeichnung bereits beendet.",
        );
      }

      const payload = points.map((point) => ({
        lat: point.lat,
        lon: point.lon,
        altitude_meters: point.altitude,
        accuracy_meters: point.accuracy,
        speed_mps: point.speed,
        bearing_degrees: point.bearing === 360 ? 0 : point.bearing,
        recorded_at: point.recordedAt.toISOString(),
        input_index: point.inputIndex,
      }));

      const insertResult = await client.query(
        `
          WITH current_sequence AS (
            SELECT COALESCE(max(sequence_number), -1) AS maximum
            FROM track_points
            WHERE trip_id = $1
          ),
          input AS (
            SELECT *
            FROM jsonb_to_recordset($2::jsonb) AS point (
              lat double precision,
              lon double precision,
              altitude_meters double precision,
              accuracy_meters double precision,
              speed_mps double precision,
              bearing_degrees double precision,
              recorded_at timestamptz,
              input_index integer
            )
          )
          INSERT INTO track_points (
            trip_id,
            sequence_number,
            lat,
            lon,
            altitude_meters,
            accuracy_meters,
            speed_mps,
            bearing_degrees,
            recorded_at
          )
          SELECT
            $1,
            current_sequence.maximum + row_number() OVER (ORDER BY input_index),
            lat,
            lon,
            altitude_meters,
            accuracy_meters,
            speed_mps,
            bearing_degrees,
            recorded_at
          FROM input
          CROSS JOIN current_sequence
          ORDER BY input_index
          RETURNING id
        `,
        [tripId, JSON.stringify(payload)],
      );

      await recalculateTripMetrics(client, tripId);
      await client.query("COMMIT");

      response.status(202).json({
        accepted: insertResult.rowCount,
        tripId,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

trackingRoutes.post(
  "/stop",
  asyncHandler(async (request, response) => {
    const body = objectBody(request.body);
    const tripId = uuidField(body, "tripId", true);
    // Time zone of the device when the trip ends (may differ after crossing a border)
    const endTimeZone = timeZoneField(body, "timeZone") ?? null;
    const endedAt =
      dateTimeField(body, "endedAt", { nullable: true }) || new Date();
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      const trip = await getOwnedTrip(client, request.auth.userId, tripId, {
        includeTags: false,
      });

      if (!trip) {
        throw notFound("TRIP_NOT_FOUND", "Die Fahrt wurde nicht gefunden.");
      }

      if (trip.status !== "recording") {
        throw conflict(
          "TRIP_NOT_RECORDING",
          "Die Fahrt wird nicht mehr aufgezeichnet.",
        );
      }

      if (endedAt < new Date(trip.started_at)) {
        throw badRequest(
          "VALIDATION_ERROR",
          "Das Enddatum darf nicht vor dem Startdatum liegen.",
        );
      }

      await recalculateTripMetrics(client, tripId);

      const result = await client.query(
        `
          UPDATE trips
          SET
            status = 'completed',
            ended_at = $3,
            end_timezone = COALESCE($4, end_timezone, start_timezone),
            duration_seconds = COALESCE(
              duration_seconds,
              GREATEST(0, extract(epoch FROM ($3 - started_at))::integer)
            ),
            completed_at = now(),
            version = version + 1
          WHERE id = $1
            AND user_id = $2
          RETURNING *
        `,
        [tripId, request.auth.userId, endedAt, endTimeZone],
      );

      const reconciliation = await reconcileCompletedTracking(client, tripId);
      await client.query("COMMIT");
      // Queue after commit: Redis outages must not undo a completed trip.
      await enqueueJob("trip.reverseGeocode", { tripId, userId: request.auth.userId }).catch((error) => console.warn("Trip geocoding enqueue failed:", error));
      // Optional pro Benutzer: nach dem Upload auf die Straße legen
      await queueAutoMapMatching(request.auth.userId, [tripId]);
      // Fahrzeug-APIs melden Tachostand und Parkposition mit Verzögerung: nach 5 und nach 15 Minuten abfragen
      for (const delaySeconds of [300, 900]) {
        await enqueueJob("vehicle.afterTrip", { userId: request.auth.userId, vehicleId: result.rows[0].vehicle_id }, { delaySeconds }).catch(() => {});
      }
      response.json({
        ...mapTrip(result.rows[0]),
        reconciliation,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

trackingRoutes.get(
  "/status",
  asyncHandler(async (request, response) => {
    const result = await pool.query(
      `
        SELECT *
        FROM trips
        WHERE user_id = $1
          AND status = 'recording'
          AND archived_at IS NULL
        ORDER BY started_at DESC
        LIMIT 1
      `,
      [request.auth.userId],
    );

    response.json({
      active: result.rowCount > 0,
      trip: result.rows[0] ? mapTrip(result.rows[0]) : null,
    });
  }),
);
