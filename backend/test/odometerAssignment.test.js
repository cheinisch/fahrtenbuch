import assert from "node:assert/strict";
import { test } from "node:test";

import { assignOdometerReadings } from "../src/lib/odometerAssignment.js";

const trip = (id, from, to) => ({ id, started_at: from, ended_at: to });
const reading = (at, km) => ({ reading_at: at, odometer_meters: String(km * 1000) });
const assign = (trips, readings) => assignOdometerReadings(trips, readings, "Europe/Berlin");

test("übernimmt Ablesungen vor und nach der Fahrt", () => {
  const result = assign(
    [trip("a", "2026-03-02T08:00:00Z", "2026-03-02T09:00:00Z")],
    [reading("2026-03-02T07:55:00Z", 100), reading("2026-03-02T09:05:00Z", 140)],
  );
  assert.deepEqual(result.get("a"), { start: 100000, end: 140000 });
});

test("ordnet nicht über eine andere Fahrt hinweg zu", () => {
  const result = assign(
    [
      trip("b", "2026-03-02T11:00:00Z", "2026-03-02T12:00:00Z"),
      trip("a", "2026-03-02T08:00:00Z", "2026-03-02T09:00:00Z"),
    ],
    [reading("2026-03-02T07:00:00Z", 100), reading("2026-03-02T12:30:00Z", 200)],
  );
  assert.deepEqual(result.get("a"), { start: 100000, end: null });
  assert.deepEqual(result.get("b"), { start: null, end: 200000 });
});

test("eine Ablesung zwischen zwei Fahrten gilt als Ende und Start", () => {
  const result = assign(
    [
      trip("a", "2026-03-02T08:00:00Z", "2026-03-02T09:00:00Z"),
      trip("b", "2026-03-02T11:00:00Z", "2026-03-02T12:00:00Z"),
    ],
    [reading("2026-03-02T10:00:00Z", 140)],
  );
  assert.equal(result.get("a").end, 140000);
  assert.equal(result.get("b").start, 140000);
});

test("ignoriert Ablesungen anderer Tage und ohne Uhrzeit", () => {
  const result = assign(
    [trip("a", "2026-03-02T08:00:00Z", "2026-03-02T09:00:00Z")],
    [reading("2026-03-01T18:00:00Z", 100), reading(null, 140)],
  );
  assert.deepEqual(result.get("a"), { start: null, end: null });
});
