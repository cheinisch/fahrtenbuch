import assert from "node:assert/strict";
import { test } from "node:test";

process.env.POSTGRES_PASSWORD ||= "test";
process.env.JWT_SECRET ||= "test";
process.env.JWT_ACCESS_SECRET ||= "test";
const { computeConsumption } = await import("../src/routes/expenseRoutes.js");

test("ungültig markierter Abschnitt zählt nicht, der nächste schon", () => {
  const full = (date, km, quantity, consumptionInvalid = false) =>
    ({ date, odometerMeters: km * 1000, quantity, quantityUnit: "l", fullTank: true, consumptionInvalid });
  const [result] = computeConsumption(
    [full("2026-01-01", 1000, 50), full("2026-01-10", 3000, 40, true), full("2026-01-20", 4000, 55)],
    "2026-01-01",
    "2026-12-31",
  );
  assert.equal(result.intervals, 1);
  assert.equal(result.per100Km, 5.5);
});

test("Volltankung ohne Menge beginnt eine neue Messung, Teiltankung ohne Menge verwirft den Abschnitt", () => {
  const entry = (date, km, quantity, fullTank = true) => ({
    category: "fuel", date, odometerMeters: km * 1000, quantity, quantityUnit: quantity == null ? null : "l", fullTank,
  });
  const run = (entries) => computeConsumption(entries, "2026-01-01", "2026-12-31");
  const [result] = run([entry("2026-10-04", 81282, 42.14), entry("2026-10-16", 82231, null), entry("2026-11-02", 83197, 51.82)]);
  assert.equal(result.distanceKm, 966);
  assert.equal(result.per100Km, 5.36);
  assert.deepEqual(run([entry("2026-10-04", 81282, 42.14), entry("2026-10-16", 82231, null, false), entry("2026-11-02", 83197, 51.82)]), []);
});
