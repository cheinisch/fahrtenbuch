import { Router } from "express";

import { pool } from "../database/pool.js";
import {
  badRequest,
  conflict,
  notFound,
} from "../lib/errors.js";
import {
  mapDevice,
  mapUser,
} from "../lib/mappers.js";
import {
  emailField,
  enumField,
  integerField,
  numberField,
  objectBody,
  stringField,
} from "../lib/validation.js";
import { dateTimeField, uuidValue } from "../lib/validation.js";
import { createToken, listTokens, revokeToken } from "../services/apiTokenService.js";
import { isMcpEnabled } from "../services/systemSettingsService.js";
import { timeZoneField } from "../lib/timezone.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { hashPassword, verifyPassword } from "../security/password.js";
import {
  photonReverse,
  photonSearch,
} from "../services/geocodingService.js";
import {
  getUserSettings,
  updateUserSettings,
} from "../services/userSettingsService.js";
import {
  deleteDawarichConnection,
  getDawarichConnection,
  saveDawarichConnection,
  testDawarichConnection,
} from "../services/dawarichService.js";
import {
  deleteSkodaConnection,
  getSkodaConnection,
  listSkodaMeasurements,
  pollSkodaConnection,
  saveSkodaConnection,
} from "../services/skodaService.js";
import {
  completeBmwAuth,
  deleteBmwConnection,
  getBmwConnection,
  pollBmwConnection,
  saveBmwSettings,
  startBmwAuth,
} from "../services/bmwService.js";
import {
  deleteTeslamateConnection,
  getTeslamateConnection,
  saveTeslamateConnection,
  syncTeslamateConnection,
} from "../services/teslamateService.js";
import { USER_PUBLIC_COLUMNS } from "../users/userMapper.js";

export const userRoutes = Router();

userRoutes.use(requireAuth);

async function getUser(userId) {
  const result = await pool.query(
    `
      SELECT ${USER_PUBLIC_COLUMNS}
      FROM users u
      WHERE u.id = $1
        AND u.deleted_at IS NULL
      LIMIT 1
    `,
    [userId],
  );

  return result.rows[0] || null;
}

async function updateProfile(request, response) {
  const body = objectBody(request.body);
  const current = await getUser(request.auth.userId);

  if (!current) {
    throw notFound("USER_NOT_FOUND", "Der Benutzer wurde nicht gefunden.");
  }

  const loginName =
    stringField(body, "loginName", {
      nullable: true,
      minimum: 3,
      maximum: 64,
    }) ??
    stringField(body, "username", {
      nullable: true,
      minimum: 3,
      maximum: 64,
    }) ??
    current.username;

  const displayName =
    stringField(body, "displayName", {
      nullable: true,
      maximum: 120,
    }) ?? current.display_name;

  const firstName =
    body.firstName !== undefined
      ? stringField(body, "firstName", {
          nullable: true,
          minimum: 1,
          maximum: 80,
        })
      : current.first_name;

  const lastName =
    body.lastName !== undefined
      ? stringField(body, "lastName", {
          nullable: true,
          minimum: 1,
          maximum: 80,
        })
      : current.last_name;

  const locale =
    stringField(body, "locale", {
      minimum: 2,
      maximum: 16,
    }) ?? current.locale;

  // Nur gültige IANA-Zonen, sonst schlagen AT TIME ZONE-Abfragen der Statistik fehl
  const timezone = timeZoneField(body, "timezone") ?? current.timezone;

  const themeMode =
    enumField(body, "themeMode", ["light", "dark", "system"], {
      nullable: false,
    }) ?? current.theme_mode;

  const email = body.email
    ? emailField(body, "email", true)
    : current.email;

  try {
    const result = await pool.query(
      `
        UPDATE users
        SET
          email = $2,
          username = $3,
          display_name = $4,
          first_name = $5,
          last_name = $6,
          locale = $7,
          timezone = $8,
          theme_mode = $9
        WHERE id = $1
        RETURNING
          id,
          email,
          username,
          display_name,
          first_name,
          last_name,
          role,
          status,
          locale,
          timezone,
          theme_mode,
          totp_enabled,
          totp_required,
          passkey_enabled,
          (password_hash IS NOT NULL) AS has_password,
          force_password_change,
          onboarding_completed_at,
          last_login_at,
          created_at,
          updated_at
      `,
      [
        request.auth.userId,
        email,
        loginName,
        displayName,
        firstName,
        lastName,
        locale,
        timezone,
        themeMode,
      ],
    );

    response.json(mapUser(result.rows[0]));
  } catch (error) {
    if (error?.code === "23505") {
      throw conflict(
        "USER_ALREADY_EXISTS",
        "E-Mail-Adresse oder Anmeldename wird bereits verwendet.",
      );
    }

    throw error;
  }
}

async function changePassword(request, response) {
  const body = objectBody(request.body);
  const currentPassword = stringField(body, "currentPassword", {
    required: true,
    minimum: 1,
    maximum: 1024,
    trim: false,
  });
  const newPassword = stringField(body, "newPassword", {
    required: true,
    minimum: 8,
    maximum: 1024,
    trim: false,
  });

  const result = await pool.query(
    `
      SELECT password_hash
      FROM users
      WHERE id = $1
        AND status = 'active'
        AND deleted_at IS NULL
      LIMIT 1
    `,
    [request.auth.userId],
  );

  if (
    !result.rows[0]?.password_hash ||
    !(await verifyPassword(currentPassword, result.rows[0].password_hash))
  ) {
    throw badRequest(
      "CURRENT_PASSWORD_INVALID",
      "Das aktuelle Passwort ist nicht korrekt.",
    );
  }

  const passwordHash = await hashPassword(newPassword);
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(
      `
        UPDATE users
        SET
          password_hash = $2,
          password_changed_at = now(),
          force_password_change = false
        WHERE id = $1
      `,
      [request.auth.userId, passwordHash],
    );
    await client.query(
      `
        UPDATE refresh_sessions
        SET revoked_at = COALESCE(revoked_at, now())
        WHERE user_id = $1
          AND id <> $2
      `,
      [request.auth.userId, request.auth.sessionId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  response.json({ changed: true });
}

// API-Token für den MCP-Zugang. Liste und Widerruf gehen auch bei abgeschaltetem MCP.
userRoutes.get("/me/api-tokens", asyncHandler(async (request, response) => {
  response.json({ enabled: isMcpEnabled(), tokens: await listTokens(request.auth.userId) });
}));

userRoutes.post("/me/api-tokens", asyncHandler(async (request, response) => {
  if (!isMcpEnabled()) throw notFound("FEATURE_DISABLED", "MCP ist auf diesem Server nicht aktiviert.");
  const body = objectBody(request.body);
  const token = await createToken(request.auth.userId, {
    name: stringField(body, "name", { required: true, minimum: 1, maximum: 80 }),
    scope: enumField(body, "scope", ["read", "write"]) || "read",
    allowedNetworks: stringField(body, "allowedNetworks", { nullable: true, maximum: 2000 }) || "",
    expiresAt: dateTimeField(body, "expiresAt", { nullable: true }) || null,
  });
  response.setHeader("Cache-Control", "no-store");
  response.status(201).json(token);
}));

userRoutes.delete("/me/api-tokens/:id", asyncHandler(async (request, response) => {
  await revokeToken(request.auth.userId, uuidValue(request.params.id, "id"));
  response.status(204).end();
}));

userRoutes.get(
  "/me",
  asyncHandler(async (request, response) => {
    const user = await getUser(request.auth.userId);

    if (!user) {
      throw notFound("USER_NOT_FOUND", "Der Benutzer wurde nicht gefunden.");
    }

    response.json(mapUser(user));
  }),
);

userRoutes.put("/me", asyncHandler(updateProfile));
userRoutes.patch("/me/profile", asyncHandler(updateProfile));
// Einrichtungsassistent beim ersten Login abgeschlossen (bzw. übersprungen)
userRoutes.post(
  "/me/onboarding",
  asyncHandler(async (request, response) => {
    const result = await pool.query(
      `
        UPDATE users u
        SET onboarding_completed_at = COALESCE(onboarding_completed_at, now())
        WHERE u.id = $1
          AND u.deleted_at IS NULL
        RETURNING ${USER_PUBLIC_COLUMNS}
      `,
      [request.auth.userId],
    );

    if (!result.rowCount) {
      throw notFound("USER_NOT_FOUND", "Der Benutzer wurde nicht gefunden.");
    }

    response.json(mapUser(result.rows[0]));
  }),
);

userRoutes.put("/me/password", asyncHandler(changePassword));
userRoutes.post("/me/password", asyncHandler(changePassword));

userRoutes.get(
  "/me/devices",
  asyncHandler(async (request, response) => {
    const result = await pool.query(
      `
        SELECT
          d.*,
          EXISTS (
            SELECT 1
            FROM refresh_sessions rs
            WHERE rs.id = $2
              AND rs.device_id = d.id
          ) AS is_current
        FROM devices d
        WHERE d.user_id = $1
          AND d.revoked_at IS NULL
        ORDER BY
          d.last_seen_at DESC NULLS LAST,
          d.created_at DESC
      `,
      [request.auth.userId, request.auth.sessionId],
    );

    response.json(result.rows.map(mapDevice));
  }),
);

userRoutes.delete(
  "/me/devices/:deviceId",
  asyncHandler(async (request, response) => {
    const deviceId = String(request.params.deviceId || "");
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      const result = await client.query(
        `
          SELECT d.id
          FROM devices d
          WHERE d.user_id = $1
            AND (d.id::text = $2 OR d.external_id = $2)
          LIMIT 1
          FOR UPDATE
        `,
        [request.auth.userId, deviceId],
      );

      const internalId = result.rows[0]?.id;

      if (!internalId) {
        throw notFound("DEVICE_NOT_FOUND", "Das Gerät wurde nicht gefunden.");
      }

      if (internalId === request.auth.deviceId) {
        throw badRequest(
          "CURRENT_DEVICE",
          "Das aktuell verwendete Gerät kann hier nicht entfernt werden.",
        );
      }

      await client.query(
        `UPDATE devices SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1`,
        [internalId],
      );
      await client.query(
        `
          UPDATE refresh_sessions
          SET revoked_at = COALESCE(revoked_at, now())
          WHERE device_id = $1
        `,
        [internalId],
      );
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

userRoutes.get(
  "/me/settings",
  asyncHandler(async (request, response) => {
    const [user, settings] = await Promise.all([
      getUser(request.auth.userId),
      getUserSettings(request.auth.userId),
    ]);

    response.json({
      user: mapUser(user),
      settings,
    });
  }),
);

userRoutes.patch(
  "/me/settings",
  asyncHandler(async (request, response) => {
    const body = objectBody(request.body);

    if (body.timeFormat !== undefined && !["12h", "24h"].includes(body.timeFormat)) {
      throw badRequest("VALIDATION_ERROR", "Das Uhrzeitformat muss 12h oder 24h sein.");
    }

    if (body.speedUnit !== undefined && !["kmh", "mph"].includes(body.speedUnit)) {
      throw badRequest("VALIDATION_ERROR", "Die Geschwindigkeitseinheit muss kmh oder mph sein.");
    }

    if (body.dateFormat !== undefined && !["EU", "US"].includes(body.dateFormat)) {
      throw badRequest("VALIDATION_ERROR", "Das Datumsformat muss EU oder US sein.");
    }

    if (body.gravatarEnabled !== undefined && typeof body.gravatarEnabled !== "boolean") {
      throw badRequest("VALIDATION_ERROR", "gravatarEnabled muss true oder false sein.");
    }
    // Nur zur Anzeige, wird nicht gespeichert
    delete body.gravatarAvailable;

    if (body.monthlyReportEnabled !== undefined && typeof body.monthlyReportEnabled !== "boolean") {
      throw badRequest("VALIDATION_ERROR", "monthlyReportEnabled muss true oder false sein.");
    }
    delete body.monthlyReportAvailable;

    if (body.distanceUnit !== undefined && !["km", "mi"].includes(body.distanceUnit)) {
      throw badRequest("VALIDATION_ERROR", "Die Entfernungseinheit muss km oder mi sein.");
    }

    if (body.language !== undefined && !["de","en","da","es","fi","fr","it","nb","nl","pl","pt","sv",null].includes(body.language)) {
      throw badRequest("VALIDATION_ERROR", "Die Spracheinstellung ist ungültig.");
    }

    if (
      body.trackingAccuracyMode !== undefined &&
      !["high", "balanced", "battery"].includes(body.trackingAccuracyMode)
    ) {
      throw badRequest(
        "VALIDATION_ERROR",
        "Der Genauigkeitsmodus ist ungültig.",
      );
    }

    if (body.stopDelaySeconds !== undefined) {
      integerField(body, "stopDelaySeconds", {
        minimum: 0,
        maximum: 3600,
      });
    }

    if (body.locationRecognitionRadiusMeters !== undefined) {
      integerField(body, "locationRecognitionRadiusMeters", {
        minimum: 25,
        maximum: 5000,
      });
    }

    response.json(
      await updateUserSettings(request.auth.userId, body),
    );
  }),
);

userRoutes.post(
  "/me/home-location/search",
  asyncHandler(async (request, response) => {
    const body = objectBody(request.body);
    const query = stringField(body, "query", {
      required: true,
      minimum: 3,
      maximum: 250,
    });
    const result = await photonSearch(query, body.language || "de", 6);

    response.json({
      candidates: result.results.map((entry) => ({
        address: entry.address,
        latitude: entry.latitude,
        longitude: entry.longitude,
        source: "manual",
      })),
    });
  }),
);

userRoutes.post(
  "/me/home-location/reverse",
  asyncHandler(async (request, response) => {
    const body = objectBody(request.body);
    const latitude = numberField(body, "latitude", {
      required: true,
      minimum: -90,
      maximum: 90,
    });
    const longitude = numberField(body, "longitude", {
      required: true,
      minimum: -180,
      maximum: 180,
    });
    const result = await photonReverse(latitude, longitude, body.language || "de");

    response.json({
      candidate: {
        address:
          result.result?.address ||
          `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
        latitude,
        longitude,
        source: "gps",
      },
    });
  }),
);

// Wohnort und Arbeitsort unterscheiden sich nur im Schlüssel der Einstellungen.
// Die Pfade bleiben unten ausgeschrieben, damit die OpenAPI-Prüfung sie findet.
function saveLocation(key) {
  return asyncHandler(async (request, response) => {
    const body = objectBody(request.body);
    const address = stringField(body, "address", {
      required: true,
      minimum: 1,
      maximum: 500,
    });
    const latitude = numberField(body, "latitude", {
      required: true,
      minimum: -90,
      maximum: 90,
    });
    const longitude = numberField(body, "longitude", {
      required: true,
      minimum: -180,
      maximum: 180,
    });
    const source = enumField(body, "source", ["manual", "gps"], {
      required: true,
    });

    const settings = await updateUserSettings(request.auth.userId, {
      [key]: {
        address,
        latitude,
        longitude,
        source,
        updatedAt: new Date().toISOString(),
      },
    });

    response.json({ [key]: settings[key] });
  });
}

function deleteLocation(key) {
  return asyncHandler(async (request, response) => {
    await pool.query(
      `
        UPDATE user_settings
        SET settings = COALESCE(settings, '{}'::jsonb) - $2::text
        WHERE user_id = $1
      `,
      [request.auth.userId, key],
    );

    response.status(204).end();
  });
}

userRoutes.put("/me/home-location", saveLocation("homeLocation"));
userRoutes.delete("/me/home-location", deleteLocation("homeLocation"));
userRoutes.put("/me/work-location", saveLocation("workLocation"));
userRoutes.delete("/me/work-location", deleteLocation("workLocation"));

// MyŠkoda Public API: Kilometerstände der eigenen Fahrzeuge; der Key kommt nie zurück
userRoutes.get(
  "/me/bmw",
  asyncHandler(async (request, response) => {
    response.json(await getBmwConnection(request.auth.userId));
  }),
);

userRoutes.put(
  "/me/bmw",
  asyncHandler(async (request, response) => {
    response.json(await saveBmwSettings(request.auth.userId, request.body || {}));
  }),
);

userRoutes.post(
  "/me/bmw/auth",
  asyncHandler(async (request, response) => {
    response.json(await startBmwAuth(request.auth.userId, request.body || {}));
  }),
);

userRoutes.post(
  "/me/bmw/auth/complete",
  asyncHandler(async (request, response) => {
    response.json(await completeBmwAuth(request.auth.userId));
  }),
);

userRoutes.post(
  "/me/bmw/poll",
  asyncHandler(async (request, response) => {
    response.json(await pollBmwConnection(request.auth.userId));
  }),
);

userRoutes.delete(
  "/me/bmw",
  asyncHandler(async (request, response) => {
    await deleteBmwConnection(request.auth.userId);
    response.status(204).end();
  }),
);

userRoutes.get(
  "/me/teslamate",
  asyncHandler(async (request, response) => {
    response.json(await getTeslamateConnection(request.auth.userId));
  }),
);

userRoutes.put(
  "/me/teslamate",
  asyncHandler(async (request, response) => {
    response.json(await saveTeslamateConnection(request.auth.userId, request.body || {}));
  }),
);

userRoutes.delete(
  "/me/teslamate",
  asyncHandler(async (request, response) => {
    await deleteTeslamateConnection(request.auth.userId);
    response.status(204).end();
  }),
);

userRoutes.post(
  "/me/teslamate/sync",
  asyncHandler(async (request, response) => {
    response.json(await syncTeslamateConnection(request.auth.userId));
  }),
);

userRoutes.get(
  "/me/skoda",
  asyncHandler(async (request, response) => {
    response.json(await getSkodaConnection(request.auth.userId));
  }),
);

userRoutes.put(
  "/me/skoda",
  asyncHandler(async (request, response) => {
    const body = objectBody(request.body);
    response.json(await saveSkodaConnection(request.auth.userId, {
      username: stringField(body, "username", { nullable: true, maximum: 200 }),
      apiKey: stringField(body, "apiKey", { nullable: true, maximum: 500 }),
      vins: body.vins,
      pollsPerHour: body.pollsPerHour,
      assignments: body.assignments,
    }));
  }),
);

userRoutes.delete(
  "/me/skoda",
  asyncHandler(async (request, response) => {
    await deleteSkodaConnection(request.auth.userId);
    response.status(204).end();
  }),
);

userRoutes.get(
  "/me/skoda/measurements",
  asyncHandler(async (request, response) => {
    response.json(await listSkodaMeasurements(request.auth.userId));
  }),
);

userRoutes.post(
  "/me/skoda/poll",
  asyncHandler(async (request, response) => {
    response.json(await pollSkodaConnection(request.auth.userId));
  }),
);

// Persönliche Dawarich-Verbindung: Standortdaten von dort füllen Lücken in Fahrten.
// Der API-Key wird nie zurückgegeben, nur seine letzten vier Zeichen.
userRoutes.get(
  "/me/dawarich",
  asyncHandler(async (request, response) => {
    response.json(await getDawarichConnection(request.auth.userId));
  }),
);

userRoutes.put(
  "/me/dawarich",
  asyncHandler(async (request, response) => {
    const body = objectBody(request.body);
    const baseUrl = stringField(body, "baseUrl", { required: true, minimum: 1, maximum: 500 });
    const apiKey = stringField(body, "apiKey", { nullable: true, maximum: 500 });
    response.json(await saveDawarichConnection(request.auth.userId, { baseUrl, apiKey }));
  }),
);

userRoutes.delete(
  "/me/dawarich",
  asyncHandler(async (request, response) => {
    await deleteDawarichConnection(request.auth.userId);
    response.status(204).end();
  }),
);

userRoutes.post(
  "/me/dawarich/test",
  asyncHandler(async (request, response) => {
    response.json(await testDawarichConnection(request.auth.userId));
  }),
);
