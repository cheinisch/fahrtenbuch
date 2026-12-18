import assert from "node:assert/strict";
import test from "node:test";

// Die Dienste laden die Konfiguration, die ein Secret verlangt
process.env.JWT_SECRET ??= "test-secret-mit-ausreichender-laenge-0123456789";
process.env.POSTGRES_PASSWORD ??= "test";
const { parseEnergy } = await import("../src/services/skodaService.js");
const { parseDriveData } = await import("../src/services/teslamateService.js");
const { tripWindows } = await import("../src/services/tripVehicleDataService.js");


test("TeslaMate: Meilen und Fahrenheit werden umgerechnet", () => {
  const data = parseDriveData({
    battery_details: { start_battery_level: 80, end_usable_battery_level: 66 },
    speed_avg: 10, outside_temp_avg: 32, energy_consumed_net: 5.123,
  }, { unit_of_length: "mi", unit_of_temperature: "F" });
  assert.equal(data.startBatteryPercent, 80);
  assert.equal(data.endBatteryPercent, 66);
  assert.equal(data.speedAvgKmh, 16.1);
  assert.equal(data.outsideTempC, 0);
  assert.equal(data.energyKwh, 5.12);
  assert.equal(data.speedMaxKmh, null);
});

test("Škoda: Verbrenner liefert Tank, E-Auto liefert Akku", () => {
  assert.deepEqual(parseEnergy({ fuelStatus: { totalRangeInKm: 512, primaryEngineRange: { currentFuelLevelInPercent: 60 } } }),
    { batteryPercent: null, fuelPercent: 60, rangeKm: 512 });
  assert.deepEqual(parseEnergy({ charging: { status: { battery: { stateOfChargeInPercent: 71, remainingCruisingRangeInMeters: 300400 } } } }),
    { batteryPercent: 71, fuelPercent: null, rangeKm: 300 });
});

test("Zeitfenster enden an den Nachbarfahrten", () => {
  const at = (hour) => new Date(Date.UTC(2026, 0, 1, hour));
  const windows = tripWindows({ started_at: at(8), ended_at: at(9), previous_end: at(7), next_start: at(10) }, 12 * 3_600_000);
  assert.deepEqual(windows.start, [at(7), at(8)]);
  assert.deepEqual(windows.end, [at(9), at(10)]);
});

test("Tacho-Differenz wird nur bei plausibler Abweichung zur GPS-Strecke genutzt", async () => {
  const { plausibleDrivenDistance } = await import("../src/services/tripVehicleDataService.js");
  assert.equal(plausibleDrivenDistance(12000, 9400), true);
  assert.equal(plausibleDrivenDistance(300000, 9400), false);
  assert.equal(plausibleDrivenDistance(5000, null), true);
});
