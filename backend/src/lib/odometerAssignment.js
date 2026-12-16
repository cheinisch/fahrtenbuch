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

const MIN_DIFFERENCE_METERS = 100;
const OVERLAP_TOLERANCE_MS = 60_000;

/**
 * Wie assignOdometerReadings, füllt aber die Lücken: vom letzten abgelesenen Stand
 * aus werden die Fahrtstrecken addiert. Berechnete Werte sind als solche markiert,
 * Ablesungen haben Vorrang. Die Differenz zur nächsten Ablesung wird gemeldet und
 * nicht auf die Fahrten verteilt. Auch wenn die Fahrten mehr ergeben als der Tacho
 * oder sich überschneiden, wird weitergerechnet, damit man den Fehler findet.
 * Nur ohne Ende oder Strecke einer Fahrt ist der folgende Stand unbekannt.
 */
export function fillOdometerValues(trips, readings, userTimeZone) {
  const time = (value) => new Date(value).getTime();
  const sorted = [...trips].sort((a, b) => time(a.started_at) - time(b.started_at));
  const exact = assignOdometerReadings(sorted, readings, userTimeZone);

  const values = new Map(sorted.map((trip) => {
    const { start, end } = exact.get(trip.id);
    return [trip.id, {
      start,
      end,
      startSource: start == null ? null : "abgelesen",
      endSource: end == null ? null : "abgelesen",
    }];
  }));

  // Position der Ablesung = erste Fahrt danach; Ablesungen während einer Fahrt zählen nicht
  const anchors = readings
    .filter((reading) => reading.reading_at != null)
    .sort((a, b) => time(a.reading_at) - time(b.reading_at))
    .flatMap((reading) => {
      const at = time(reading.reading_at);
      const position = sorted.filter((trip) => time(trip.started_at) < at).length;
      const driving = sorted.slice(0, position)
        .some((trip) => trip.ended_at == null || time(trip.ended_at) > at);
      return driving ? [] : [{ position, at: reading.reading_at, meters: Number(reading.odometer_meters) }];
    });

  const issues = [];
  anchors.forEach((anchor, index) => {
    const next = anchors[index + 1];
    const segment = sorted.slice(anchor.position, next?.position);
    let meters = anchor.meters;
    let incomplete = false;
    let previousEnd = -Infinity;
    const overlaps = [];

    for (const trip of segment) {
      if (trip.ended_at == null || trip.distance_meters == null) {
        incomplete = true;
        break;
      }
      if (time(trip.started_at) < previousEnd - OVERLAP_TOLERANCE_MS) overlaps.push(trip);
      previousEnd = Math.max(previousEnd, time(trip.ended_at));

      // An der Fahrt gespeicherte Stände haben Vorrang vor dem Weiterrechnen
      if (trip.start_odometer_meters != null) meters = Number(trip.start_odometer_meters);
      const end = trip.end_odometer_meters != null
        ? Number(trip.end_odometer_meters)
        : meters + Number(trip.distance_meters);
      const value = values.get(trip.id);
      if (value.start == null) Object.assign(value, { start: meters, startSource: "berechnet" });
      if (value.end == null) Object.assign(value, { end, endSource: "berechnet" });
      meters = end;
    }

    const neighbors = segment.length
      ? segment
      : sorted.slice(Math.max(0, anchor.position - 1), anchor.position + 1);
    const report = (problem, differenceMeters = null, at = anchor.at) => issues.push({
      from: at,
      to: next?.at ?? null,
      problem,
      differenceMeters,
      tripIds: neighbors.map((trip) => trip.id),
    });

    for (const trip of overlaps) report("overlap", null, trip.started_at);
    if (incomplete) {
      report("incomplete");
    } else if (next) {
      const difference = next.meters - meters;
      if (difference < 0) report("exceeds", -difference);
      else if (difference >= MIN_DIFFERENCE_METERS) report("unrecorded", difference);
    }
  });

  return { values, issues };
}
