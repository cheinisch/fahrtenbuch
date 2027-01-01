import crypto from "node:crypto";

import { pool } from "../database/pool.js";
import { badRequest, notFound } from "../lib/errors.js";
import { parseNetworkList } from "../lib/networks.js";

export const TOKEN_MARKER = "fbtk_";
export const TOKEN_SCOPES = ["read", "write"];
const MAX_TOKENS_PER_USER = 20;

export function generateToken() {
  const secret = crypto.randomBytes(32).toString("base64url");
  return {
    token: `${TOKEN_MARKER}${secret}`,
    // Nur zum Wiedererkennen in der Liste
    prefix: `${TOKEN_MARKER}${secret.slice(0, 4)}`,
  };
}

// Token haben 256 Bit Zufall, ein schneller Hash genügt
export const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

const maskedToken = (prefix) => `${prefix}${"*".repeat(26)}`;

function mapToken(row) {
  return {
    id: row.id,
    name: row.name,
    token: maskedToken(row.token_prefix),
    scope: row.scope,
    allowedNetworks: row.allowed_networks,
    expiresAt: row.expires_at,
    expired: Boolean(row.expires_at) && new Date(row.expires_at).getTime() <= Date.now(),
    lastUsedAt: row.last_used_at,
    lastUsedIp: row.last_used_ip,
    createdAt: row.created_at,
  };
}

async function audit(userId, action, tokenId, metadata, db) {
  await db.query(
    `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, metadata)
     VALUES ($1, $2, 'api_token', $3, $4::jsonb)`,
    [userId, action, tokenId, JSON.stringify(metadata)],
  );
}

export async function listTokens(userId, db = pool) {
  const result = await db.query(
    `SELECT * FROM api_tokens WHERE user_id = $1 ORDER BY created_at DESC`,
    [userId],
  );
  return result.rows.map(mapToken);
}

export async function createToken(userId, { name, scope, allowedNetworks, expiresAt }, db = pool) {
  if (!TOKEN_SCOPES.includes(scope)) {
    throw badRequest("VALIDATION_ERROR", "Das Recht muss „read“ oder „write“ sein.");
  }
  const networks = parseNetworkList(allowedNetworks);
  if (networks.invalid.length > 0) {
    throw badRequest("INVALID_NETWORK", `Keine gültige Adresse oder Netz: ${networks.invalid.join(", ")}`);
  }
  if (networks.entries.length > 50) {
    throw badRequest("VALIDATION_ERROR", "Höchstens 50 Adressen je Token.");
  }
  if (expiresAt && expiresAt.getTime() <= Date.now()) {
    throw badRequest("VALIDATION_ERROR", "Das Ablaufdatum muss in der Zukunft liegen.");
  }
  const count = await db.query(`SELECT count(*)::integer AS count FROM api_tokens WHERE user_id = $1`, [userId]);
  if (count.rows[0].count >= MAX_TOKENS_PER_USER) {
    throw badRequest("TOKEN_LIMIT", `Höchstens ${MAX_TOKENS_PER_USER} Token je Benutzer.`);
  }

  const { token, prefix } = generateToken();
  const result = await db.query(
    `INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scope, allowed_networks, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [userId, name, hashToken(token), prefix, scope, networks.entries, expiresAt || null],
  );
  await audit(userId, "api_token.created", result.rows[0].id, { name, scope }, db);
  // Einzige Stelle, an der der Klartext das System verlässt
  return { ...mapToken(result.rows[0]), secret: token };
}

export async function revokeToken(userId, tokenId, db = pool) {
  const result = await db.query(
    `DELETE FROM api_tokens WHERE id = $1 AND user_id = $2 RETURNING name`,
    [tokenId, userId],
  );
  if (result.rowCount === 0) throw notFound("TOKEN_NOT_FOUND", "Das Token wurde nicht gefunden.");
  await audit(userId, "api_token.revoked", tokenId, { name: result.rows[0].name }, db);
}

/** Gültiges Token eines aktiven Benutzers, sonst null. */
export async function findActiveToken(token, db = pool) {
  if (typeof token !== "string" || !token.startsWith(TOKEN_MARKER) || token.length > 100) return null;
  const result = await db.query(
    `SELECT t.id, t.user_id, t.scope, t.allowed_networks
     FROM api_tokens t
     INNER JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1
       AND (t.expires_at IS NULL OR t.expires_at > now())
       AND u.status = 'active' AND u.deleted_at IS NULL
       AND NOT COALESCE(u.force_password_change, false)`,
    [hashToken(token)],
  );
  return result.rows[0] || null;
}

export async function touchToken(tokenId, ip, db = pool) {
  await db.query(`UPDATE api_tokens SET last_used_at = now(), last_used_ip = $2 WHERE id = $1`, [tokenId, ip]);
}
