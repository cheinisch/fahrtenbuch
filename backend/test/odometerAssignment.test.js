import assert from "node:assert/strict";
import { test } from "node:test";

import { assignOdometerReadings, fillOdometerValues } from "../src/lib/odometerAssignment.js";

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

const driven = (id, from, to, km) => ({ ...trip(id, from, to), distance_meters: String(km * 1000) });
const fill = (trips, readings) => fillOdometerValues(trips, readings, "Europe/Berlin");
const two = [
  driven("a", "2026-03-02T08:00:00Z", "2026-03-02T09:00:00Z", 40),
  driven("b", "2026-03-03T08:00:00Z", "2026-03-03T09:00:00Z", 30),
];

test("rechnet ab der letzten Ablesung weiter und markiert das", () => {
  const { values, issues } = fill(two, [reading("2026-03-02T07:00:00Z", 100)]);
  assert.deepEqual(values.get("a"), { start: 100000, end: 140000, startSource: "abgelesen", endSource: "berechnet" });
  assert.deepEqual(values.get("b"), { start: 140000, end: 170000, startSource: "berechnet", endSource: "berechnet" });
  assert.deepEqual(issues, []);
});

test("meldet die Differenz zur nächsten Ablesung, ohne sie zu verteilen", () => {
  const { values, issues } = fill(two, [reading("2026-03-02T07:00:00Z", 100), reading("2026-03-04T07:00:00Z", 180)]);
  assert.equal(values.get("b").end, 170000);
  assert.equal(issues[0].problem, "unrecorded");
  assert.equal(issues[0].differenceMeters, 10000);
});

test("rechnet auch weiter, wenn die Fahrten mehr ergeben als der Tacho", () => {
  const { values, issues } = fill(two, [reading("2026-03-02T07:00:00Z", 100), reading("2026-03-04T07:00:00Z", 150)]);
  assert.equal(values.get("a").end, 140000);
  assert.equal(values.get("b").end, 170000);
  assert.equal(issues[0].problem, "exceeds");
  assert.equal(issues[0].differenceMeters, 20000);
});

test("rechnet bei überschneidenden Fahrten weiter und meldet sie", () => {
  const { values, issues } = fill(
    [two[0], driven("x", "2026-03-02T08:00:00Z", "2026-03-02T09:00:00Z", 40)],
    [reading("2026-03-02T07:00:00Z", 100)],
  );
  assert.equal(issues[0].problem, "overlap");
  assert.equal([...values.values()].filter((value) => value.end != null).length, 2);
});

test("ohne vorherige Ablesung bleibt alles leer", () => {
  const { values } = fill(two, []);
  assert.equal(values.get("a").start, null);
});

test("rechnet ab einem an der Fahrt gespeicherten Stand weiter", () => {
  const { values } = fill(
    [{ ...two[0], end_odometer_meters: "150000" }, two[1]],
    [reading("2026-03-02T07:00:00Z", 100)],
  );
  assert.equal(values.get("b").start, 150000);
  assert.equal(values.get("b").end, 180000);
});
