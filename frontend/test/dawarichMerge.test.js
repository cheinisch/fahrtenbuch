import assert from "node:assert/strict";
import test from "node:test";

import { mergeDawarichPoints } from "../src/lib/dawarichMerge.js";

const at = (minute) => new Date(Date.UTC(2026, 0, 1, 8, minute)).toISOString();
const gps = (id, minute) => ({ id, origin: "gps", recordedAt: at(minute) });
const set = (id) => ({ id, origin: "set", recordedAt: null });
const ids = (list) => list.map((point) => point.id).join(",");
const msOf = (minute) => Date.parse(at(minute));

test("GPS-Endpunkt rückt auf den letzten Dawarich-Punkt", () => {
  const current = [gps("a", 0), gps("b", 10)];
  const merged = mergeDawarichPoints(current, [gps("x", 5), gps("y", 20), gps("z", 30)], [msOf(0), msOf(10)]);
  assert.equal(ids(merged), "a,x,b,y,z");
});

test("GPS-Start rückt auf den ersten Dawarich-Punkt", () => {
  const merged = mergeDawarichPoints([gps("a", 10), gps("b", 20)], [gps("x", 0), gps("y", 5)], [msOf(10), msOf(20)]);
  assert.equal(ids(merged), "x,y,a,b");
});

test("Gesetzter Zielpunkt bleibt am Ende", () => {
  const merged = mergeDawarichPoints([gps("a", 0), set("end")], [gps("x", 10), gps("y", 20)], [msOf(0), msOf(30)]);
  assert.equal(ids(merged), "a,x,y,end");
});
