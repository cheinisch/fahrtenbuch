/**
 * Dawarich-Punkte nach ihrer Zeit zwischen die vorhandenen Punkte einsortieren. `times` sind die
 * (geschätzten) Zeiten der vorhandenen Punkte.
 *
 * Ist der erste bzw. letzte Punkt eine echte GPS-Messung, rücken Start und Ende mit: Dawarich-Punkte davor
 * bzw. danach werden außen angefügt und der äußerste wird zum neuen Start- bzw. Endpunkt. Gesetzte Punkte
 * sind gewollte Start-/Zielorte und bleiben außen.
 */
export function mergeDawarichPoints(current, incoming, times) {
  const timeOf = (point) => Date.parse(point.recordedAt);
  const sorted = [...incoming].sort((a, b) => timeOf(a) - timeOf(b));
  const last = current.length - 1;
  const measured = (point) => point.origin === "gps" && point.recordedAt;
  const head = current.length && measured(current[0]) ? sorted.filter((point) => timeOf(point) < timeOf(current[0])) : [];
  const tail = last > 0 && measured(current[last]) ? sorted.filter((point) => timeOf(point) > timeOf(current[last])) : [];
  const inner = sorted.filter((point) => !head.includes(point) && !tail.includes(point));
  const merged = [...head];
  let j = 0;
  current.forEach((point, i) => {
    // Der Startpunkt bleibt vorn; danach Dawarich-Punkte vor jedem späteren Punkt einfügen
    while (i > 0 && j < inner.length && timeOf(inner[j]) < (times[i] ?? Infinity)) merged.push(inner[j++]);
    merged.push(point);
  });
  // Übrige vor den Zielpunkt
  if (j < inner.length) merged.splice(merged.length - 1, 0, ...inner.slice(j));
  merged.push(...tail);
  return merged;
}
