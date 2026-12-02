import assert from "node:assert/strict";
import { test } from "node:test";

process.env.JWT_SECRET ||= "test-secret";
process.env.POSTGRES_PASSWORD ||= "test";

const { computeSessionExpiry } = await import("../src/security/tokens.js");
const { rememberFromBody } = await import("../src/services/sessionService.js");

const NOW = Date.parse("2026-12-02T12:00:00Z");
const HOUR = 3_600_000;
const options = { now: NOW, refreshExpiresIn: "30d", shortSessionExpiresIn: "24h" };

test("mit „Angemeldet bleiben“ läuft die Sitzung gleitend 30 Tage", () => {
  const result = computeSessionExpiry({ ...options, remember: true });
  assert.equal(result.expiresAt.getTime(), NOW + 30 * 24 * HOUR);
  assert.equal(result.absoluteExpiresAt, null);
});

test("ohne „Angemeldet bleiben“ endet die Sitzung fest nach 24 Stunden", () => {
  const result = computeSessionExpiry({ ...options, remember: false });
  assert.equal(result.expiresAt.getTime(), NOW + 24 * HOUR);
  assert.equal(result.absoluteExpiresAt.getTime(), NOW + 24 * HOUR);
});

test("Rotation verlängert das feste Ende nicht", () => {
  const absoluteExpiresAt = new Date(NOW + 2 * HOUR);
  const result = computeSessionExpiry({ ...options, remember: false, absoluteExpiresAt });
  assert.equal(result.expiresAt.getTime(), NOW + 2 * HOUR);
  assert.equal(result.absoluteExpiresAt.getTime(), NOW + 2 * HOUR);
});

test("ein spätes festes Ende kürzt die gleitende Laufzeit nicht", () => {
  const absoluteExpiresAt = new Date(NOW + 90 * 24 * HOUR);
  const result = computeSessionExpiry({ ...options, absoluteExpiresAt });
  assert.equal(result.expiresAt.getTime(), NOW + 30 * 24 * HOUR);
});

test("remember fehlt → lange Sitzung, nur false schaltet sie ab", () => {
  assert.equal(rememberFromBody({}), true);
  assert.equal(rememberFromBody(undefined), true);
  assert.equal(rememberFromBody({ remember: true }), true);
  assert.equal(rememberFromBody({ remember: false }), false);
  assert.equal(rememberFromBody({ remember: "false" }), false);
});
