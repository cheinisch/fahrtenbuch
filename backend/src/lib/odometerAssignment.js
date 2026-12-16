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
 * nicht auf die Fahrten verteilt. Ein Abschnitt bleibt leer, wenn die Fahrten mehr
 * ergeben als der Tacho, sich überschneiden oder unvollständig sind.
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
    const computed = [];
    let meters = anchor.meters;
    let problem = null;
    let previousEnd = -Infinity;

    for (const trip of segment) {
      if (trip.ended_at == null || trip.distance_meters == null) problem = "incomplete";
      else if (time(trip.started_at) < previousEnd - OVERLAP_TOLERANCE_MS) problem = "overlap";
      if (problem) break;
      previousEnd = time(trip.ended_at);
      computed.push({ id: trip.id, start: meters, end: meters + Number(trip.distance_meters) });
      meters += Number(trip.distance_meters);
    }

    const difference = next ? next.meters - meters : null;
    if (next && !problem && difference < 0) problem = "exceeds";

    // Ohne folgende Ablesung gilt alles bis zum ersten Problem
    if (!next || !problem) {
      for (const entry of computed) {
        const value = values.get(entry.id);
        if (value.start == null) Object.assign(value, { start: entry.start, startSource: "berechnet" });
        if (value.end == null) Object.assign(value, { end: entry.end, endSource: "berechnet" });
      }
    }

    if (problem || (next && difference >= MIN_DIFFERENCE_METERS)) {
      const neighbors = segment.length
        ? segment
        : sorted.slice(Math.max(0, anchor.position - 1), anchor.position + 1);
      issues.push({
        from: anchor.at,
        to: next?.at ?? null,
        problem: problem ?? "unrecorded",
        differenceMeters: problem && problem !== "exceeds" ? null : Math.abs(difference),
        tripIds: neighbors.map((trip) => trip.id),
      });
    }
  });

  return { values, issues };
}
