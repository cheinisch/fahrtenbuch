import test from "node:test";
import assert from "node:assert/strict";

process.env.JWT_SECRET ||= "test-secret";
process.env.POSTGRES_PASSWORD ||= "test";
const { isLostRotationRetry } = await import("../src/security/tokens.js");

const now = Date.parse("2026-12-22T12:00:00Z");
const rotated = { revoked_at: "2026-12-22T11:00:00Z" };

test("unbenutzter Nachfolger: altes Token wird noch einmal angenommen", () => {
  assert.equal(isLostRotationRetry(rotated, { revoked_at: null }, now), true);
});

test("benutzter oder widerrufener Nachfolger: Wiederverwendung wird abgelehnt", () => {
  assert.equal(isLostRotationRetry(rotated, { revoked_at: "2026-12-22T11:30:00Z" }, now), false);
});

test("ohne Nachfolger (Logout) oder nach 24 Stunden: abgelehnt", () => {
  assert.equal(isLostRotationRetry(rotated, null, now), false);
  assert.equal(isLostRotationRetry({ revoked_at: "2026-12-21T11:00:00Z" }, { revoked_at: null }, now), false);
});
