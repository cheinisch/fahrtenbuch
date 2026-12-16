import { localIsoInTimeZone, resolveTimeZone } from "./timezone.js";

/**
 * Ordnet abgelesene Tachostände (mit Uhrzeit) den Fahrten eines Fahrzeugs zu.
 * Übernommen werden nur echte Ablesungen, nichts wird aus der GPS-Strecke errechnet:
 * - Start: letzte Ablesung nach dem Ende der vorherigen und vor Beginn der Fahrt
 * - Ende: erste Ablesung nach Ende der Fahrt und vor Beginn der nächsten
 * jeweils nur am selben Kalendertag (Zeitzone der Fahrt), damit nicht erfasste
 * Fahrten an anderen Tagen keine falschen Werte liefern.
 *
 * `trips` muss alle Fahrten des Fahrzeugs enthalten (nicht nur die gefilterten),
 * `readings` hat die Felder reading_at und odometer_meters.
 */
export function assignOdometerReadings(trips, readings, userTimeZone) {
  const time = (value) => (value == null ? null : new Date(value).getTime());
  const day = (value, zone) => localIsoInTimeZone(value, zone).slice(0, 10);

  const sorted = [...trips].sort((a, b) => time(a.started_at) - time(b.started_at));
  const timed = readings
    .filter((reading) => reading.reading_at != null)
    .sort((a, b) => time(a.reading_at) - time(b.reading_at));

  const result = new Map();
  let previousEnd = -Infinity;

  sorted.forEach((trip, index) => {
    const start = time(trip.started_at);
    // Eine laufende Fahrt hat noch kein Ende: danach lässt sich nichts zuordnen
    const end = time(trip.ended_at) ?? Infinity;
    const nextStart = index + 1 < sorted.length ? time(sorted[index + 1].started_at) : Infinity;
    const startZone = resolveTimeZone(trip.start_timezone, userTimeZone);
    const endZone = resolveTimeZone(trip.end_timezone, trip.start_timezone, userTimeZone);

    const before = timed.findLast((reading) => {
      const at = time(reading.reading_at);
      return at >= previousEnd && at <= start
        && day(reading.reading_at, startZone) === day(trip.started_at, startZone);
    });
    const after = timed.find((reading) => {
      const at = time(reading.reading_at);
      return at >= end && at <= nextStart
        && day(reading.reading_at, endZone) === day(trip.ended_at, endZone);
    });

    result.set(trip.id, {
      start: before ? Number(before.odometer_meters) : null,
      end: after ? Number(after.odometer_meters) : null,
    });
    previousEnd = Math.max(previousEnd, end);
  });

  return result;
}
