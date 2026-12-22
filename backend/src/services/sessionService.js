import { randomUUID } from "node:crypto";

import { pool } from "../database/pool.js";
import { mapUser } from "../lib/mappers.js";
import {
  createAccessToken,
  computeSessionExpiry,
  createRefreshToken,
  isLostRotationRetry,
  getAccessTokenExpiration,
  getAccessTokenLifetimeSeconds,
  hashToken,
} from "../security/tokens.js";
import { config } from "../config.js";

/**
 * „Angemeldet bleiben“ aus dem Request-Body. Fehlt das Feld (Android-App, ältere Clients),
 * bleibt es bei der bisherigen langen Sitzung.
 */
export function rememberFromBody(body) {
  return body?.remember === false || body?.remember === "false" ? false : true;
}

function requestIp(request) {
  return request.ip || request.socket?.remoteAddress || null;
}

export async function createOrReuseDevice(
  client,
  userId,
  {
    externalId = null,
    deviceName = "Unbekanntes Gerät",
    deviceType = "unknown",
    platform = null,
    appVersion = null,
  } = {},
) {
  if (externalId) {
    const result = await client.query(
      `
        INSERT INTO devices (
          user_id,
          external_id,
          device_name,
          device_type,
          platform,
          app_version,
          last_seen_at,
          revoked_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, now(), NULL)
        ON CONFLICT (user_id, external_id)
        WHERE external_id IS NOT NULL
        DO UPDATE SET
          device_name = EXCLUDED.device_name,
          device_type = EXCLUDED.device_type,
          platform = EXCLUDED.platform,
          app_version = EXCLUDED.app_version,
          last_seen_at = now(),
          revoked_at = NULL
        RETURNING *
      `,
      [
        userId,
        externalId,
        deviceName,
        deviceType,
        platform,
        appVersion,
      ],
    );

    return result.rows[0];
  }

  const result = await client.query(
    `
      INSERT INTO devices (
        user_id,
        device_name,
        device_type,
        platform,
        app_version,
        last_seen_at
      )
      VALUES ($1, $2, $3, $4, $5, now())
      RETURNING *
    `,
    [userId, deviceName, deviceType, platform, appVersion],
  );

  return result.rows[0];
}

export async function issueTokenPair(
  client,
  user,
  request,
  {
    deviceId = null,
    tokenFamilyId = randomUUID(),
    remember = true,
    absoluteExpiresAt = null,
  } = {},
) {
  const refreshToken = createRefreshToken();
  const { expiresAt: refreshExpiration, absoluteExpiresAt: sessionEnd } =
    computeSessionExpiry({ remember, absoluteExpiresAt });

  const sessionResult = await client.query(
    `
      INSERT INTO refresh_sessions (
        user_id,
        device_id,
        token_hash,
        token_family_id,
        expires_at,
        absolute_expires_at,
        created_ip,
        user_agent,
        last_used_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
      RETURNING id
    `,
    [
      user.id,
      deviceId,
      hashToken(refreshToken),
      tokenFamilyId,
      refreshExpiration,
      sessionEnd,
      requestIp(request),
      request.get("user-agent") || null,
    ],
  );

  const sessionId = sessionResult.rows[0].id;
  const accessToken = createAccessToken(user, sessionId);
  const accessTokenExpiresAt = getAccessTokenExpiration(accessToken);

  return {
    accessToken,
    refreshToken,
    expiresIn: getAccessTokenLifetimeSeconds(),
    tokenType: "Bearer",
    accessTokenExpiresAt,
    refreshTokenExpiresAt: refreshExpiration,
    sessionId,
  };
}

/**
 * Begrenzt die aktiven Sitzungen: pro Gerät und pro Nutzer bleiben nur die neuesten übrig.
 * Eine Sitzung gilt als aktiv, solange sie weder widerrufen noch abgelaufen ist.
 */
export async function enforceSessionLimits(client, userId, deviceId) {
  const limits = [
    deviceId && {
      column: "device_id",
      value: deviceId,
      keep: config.jwt.maxSessionsPerDevice,
    },
    {
      column: "user_id",
      value: userId,
      keep: config.jwt.maxSessionsPerUser,
    },
  ].filter(Boolean);

  for (const { column, value, keep } of limits) {
    await client.query(
      `
        UPDATE refresh_sessions
        SET revoked_at = now()
        WHERE id IN (
          SELECT id
          FROM refresh_sessions
          WHERE ${column} = $1
            AND revoked_at IS NULL
            AND expires_at > now()
          ORDER BY created_at DESC
          OFFSET $2
        )
      `,
      [value, keep],
    );
  }
}

export async function issueAuthResponse(
  client,
  userRow,
  request,
  options = {},
) {
  const tokens = await issueTokenPair(client, userRow, request, options);

  // Neue Anmeldung: zu viele alte Sitzungen desselben Geräts bzw. Nutzers beenden
  await enforceSessionLimits(client, userRow.id, options.deviceId ?? null);

  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresIn: tokens.expiresIn,
    tokenType: tokens.tokenType,
    accessTokenExpiresAt: tokens.accessTokenExpiresAt,
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
    user: mapUser(userRow),
  };
}

export async function rotateRefreshToken(refreshToken, request) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `
        SELECT
          rs.*,
          u.id AS auth_user_id,
          u.email,
          u.username,
          u.display_name,
          u.role,
          u.status AS user_status,
          u.locale,
          u.timezone,
          u.theme_mode,
          u.totp_enabled,
          u.force_password_change,
          u.onboarding_completed_at,
          u.last_login_at,
          u.created_at AS user_created_at,
          u.updated_at AS user_updated_at
        FROM refresh_sessions rs
        INNER JOIN users u ON u.id = rs.user_id
        WHERE rs.token_hash = $1
        LIMIT 1
        FOR UPDATE
      `,
      [hashToken(refreshToken)],
    );

    const session = result.rows[0];

    if (!session) {
      await client.query("ROLLBACK");
      return null;
    }

    let successor = null;
    if (session.revoked_at && session.replaced_by_session_id) {
      const successorResult = await client.query(
        `SELECT id, revoked_at FROM refresh_sessions WHERE id = $1 FOR UPDATE`,
        [session.replaced_by_session_id],
      );
      successor = successorResult.rows[0] ?? null;
    }
    const lostRotation = isLostRotationRetry(session, successor);

    if (lostRotation) {
      // Der nie angekommene Nachfolger wird ungültig, gleich entsteht ein neuer
      await client.query(
        `UPDATE refresh_sessions SET revoked_at = now() WHERE id = $1`,
        [successor.id],
      );
    } else if (session.revoked_at) {
      await client.query(
        `
          UPDATE refresh_sessions
          SET revoked_at = COALESCE(revoked_at, now())
          WHERE token_family_id = $1
        `,
        [session.token_family_id],
      );
      await client.query("COMMIT");
      return null;
    }

    if (
      new Date(session.expires_at).getTime() <= Date.now() ||
      session.user_status !== "active"
    ) {
      await client.query(
        `UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1`,
        [session.id],
      );
      await client.query("COMMIT");
      return null;
    }

    const user = {
      id: session.auth_user_id,
      email: session.email,
      username: session.username,
      display_name: session.display_name,
      role: session.role,
      status: session.user_status,
      locale: session.locale,
      timezone: session.timezone,
      theme_mode: session.theme_mode,
      totp_enabled: session.totp_enabled,
      force_password_change: session.force_password_change,
      onboarding_completed_at: session.onboarding_completed_at,
      last_login_at: session.last_login_at,
      created_at: session.user_created_at,
      updated_at: session.user_updated_at,
    };

    const tokens = await issueTokenPair(client, user, request, {
      deviceId: session.device_id,
      tokenFamilyId: session.token_family_id,
      // Festes Sitzungsende bleibt bei der Rotation erhalten
      remember: session.absolute_expires_at === null,
      absoluteExpiresAt: session.absolute_expires_at,
    });

    await client.query(
      `
        UPDATE refresh_sessions
        SET
          revoked_at = COALESCE(revoked_at, now()),
          replaced_by_session_id = $2,
          last_used_at = now()
        WHERE id = $1
      `,
      [session.id, tokens.sessionId],
    );

    if (session.device_id) {
      await client.query(
        `UPDATE devices SET last_seen_at = now() WHERE id = $1`,
        [session.device_id],
      );
    }

    await client.query("COMMIT");

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
      tokenType: tokens.tokenType,
      accessTokenExpiresAt: tokens.accessTokenExpiresAt,
      refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
