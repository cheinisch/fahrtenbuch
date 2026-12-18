import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";

import { getMapSettings, getPersonalSettings, getTripPoints } from "../../api/app.js";
import { useI18n } from "../../i18n/I18nProvider.jsx";
import { createMapStyle } from "../../lib/mapStyle.js";

const coordinate = (lat, lon) => (lat == null || lon == null ? null : [Number(lon), Number(lat)]);

/** Kleine Karte einer Fahrt: GPS-Verlauf, sonst nur Start und Ziel (gestrichelt). */
export default function TripMiniMap({ accessToken, trip }) {
  const { t } = useI18n();
  const container = useRef(null);
  const [state, setState] = useState({ tripId: null });

  useEffect(() => {
    let active = true;
    Promise.all([
      getTripPoints(accessToken, trip.id).catch(() => []),
      getMapSettings(accessToken),
      getPersonalSettings(accessToken).then((result) => result.settings?.mapStyle || "osm").catch(() => "osm"),
    ]).then(([points, settings, style]) => {
      if (!active) return;
      let line = points.map((point) => coordinate(point.lat, point.lon)).filter(Boolean);
      const recorded = line.length > 1;
      if (!recorded) line = [coordinate(trip.startLat, trip.startLon), coordinate(trip.endLat, trip.endLon)].filter(Boolean);
      // Škoda-Positionen (orange), solange sie nicht in die Fahrt übernommen sind
      const data = trip.vehicleData;
      const vehicle = data?.placesAppliedAt ? [] : [data?.startPlace, data?.endPlace].map((place) => place && coordinate(place.lat, place.lon)).filter(Boolean);
      setState({ tripId: trip.id, line, vehicle, recorded, style: createMapStyle(settings, style) });
    }).catch(() => { if (active) setState({ tripId: trip.id, line: [] }); });
    return () => { active = false; };
  }, [accessToken, trip.id, trip.startLat, trip.startLon, trip.endLat, trip.endLon, trip.vehicleData]);

  const ready = state.tripId === trip.id;
  const hasLocation = ready && state.line.length > 0;

  useEffect(() => {
    if (!hasLocation || !container.current) return undefined;
    const { line, vehicle = [], recorded, style } = state;
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim() || "#0284c7";
    const bounds = [...line, ...vehicle].reduce((result, point) => result.extend(point), new maplibregl.LngLatBounds(line[0], line[0]));
    const map = new maplibregl.Map({
      container: container.current, style, bounds,
      fitBoundsOptions: { padding: 32, maxZoom: 15 },
      attributionControl: { compact: true },
    });
    const markers = [[line[0], "#1d1d1d", 0.8], [line.at(-1), accent, 0.8], ...vehicle.map((point) => [point, "#b45309", 0.6])].map(([point, color, scale]) =>
      new maplibregl.Marker({ color, scale }).setLngLat(point).addTo(map));
    map.on("load", () => {
      if (line.length < 2) return;
      map.addSource("trip", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line } } });
      map.addLayer({
        id: "trip", type: "line", source: "trip",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": accent, "line-width": 4, ...(recorded ? {} : { "line-dasharray": [2, 2] }) },
      });
    });
    const observer = new ResizeObserver(() => map.resize());
    observer.observe(container.current);
    return () => {
      observer.disconnect();
      markers.forEach((marker) => marker.remove());
      map.remove();
    };
  }, [hasLocation, state]);

  if (!hasLocation) {
    return (
      <div className="flex h-56 items-center justify-center rounded-xl border border-fb-border bg-fb-surface text-sm text-fb-muted">
        {t(ready ? "trips.detail.noLocation" : "common.loading")}
      </div>
    );
  }
  return (
    <div>
      <div ref={container} className="h-56 overflow-hidden rounded-xl border border-fb-border" />
      {state.vehicle?.length > 0 && <p className="mt-1 text-xs text-fb-muted">{t("trips.detail.vehicleMarker")}</p>}
      {!state.recorded && <p className="mt-1 text-xs text-fb-muted">{t("trips.detail.noRoute")}</p>}
    </div>
  );
}
