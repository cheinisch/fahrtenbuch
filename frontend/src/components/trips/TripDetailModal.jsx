import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { ChevronLeftIcon, ChevronRightIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { useState } from "react";
import { Link } from "react-router-dom";

import { distanceMeters } from "../../lib/distance.js";
import { applyTripVehiclePlaces, classifyTrip, revertTripVehiclePlaces } from "../../api/app.js";
import { useI18n } from "../../i18n/I18nProvider.jsx";
import TripEditor from "../../pages/TripEditor.jsx";
import TripMiniMap from "./TripMiniMap.jsx";

const TYPES = ["business", "commute", "private", "unclassified"];
const SPECIAL_CATEGORIES = ["medical", "volunteer", "education", "application", "moving", "other"];
const SOURCES = { teslamate: "TeslaMate", skoda: "Škoda" };
const fieldClass =
  "mt-1 block w-full rounded-lg border border-fb-border bg-fb-surface px-3 py-2.5 text-sm font-normal text-fb-text outline-none focus:border-fb-accent";
const labelClass = "block text-sm font-semibold";
const iconButton = "rounded-lg border border-fb-border p-2.5 hover:border-fb-accent disabled:opacity-40";

const formOf = (trip) => ({
  category: trip.category || "unclassified",
  specialCategory: trip.specialCategory || "",
  purpose: trip.purpose || "",
  contact: trip.contact || "",
  notes: trip.notes || "",
});

/** Werte aus der Fahrzeug-Schnittstelle, nur die vorhandenen. */
function vehicleRows(data, t, number) {
  const range = (start, end, unit) =>
    start == null && end == null ? null : `${start == null ? "–" : number(start, 0)} → ${end == null ? "–" : number(end, 0)} ${unit}`;
  return [
    ["battery", range(data.startBatteryPercent, data.endBatteryPercent, "%")],
    ["fuel", range(data.startFuelPercent, data.endFuelPercent, "%")],
    ["range", range(data.startRangeKm, data.endRangeKm, "km")],
    ["energy", data.energyKwh == null ? null : `${number(data.energyKwh)} kWh`],
    ["speedAvg", data.speedAvgKmh == null ? null : `${number(data.speedAvgKmh, 0)} km/h`],
    ["speedMax", data.speedMaxKmh == null ? null : `${number(data.speedMaxKmh, 0)} km/h`],
    ["outsideTemp", data.outsideTempC == null ? null : `${number(data.outsideTempC)} °C`],
  ].filter(([, value]) => value != null).map(([key, value]) => [t(`trips.detail.${key}`), value]);
}

/**
 * Fahrtdetails zum schnellen Zuordnen. Der Aufrufer setzt key={trip.id}, damit das
 * Formular beim Blättern neu beginnt.
 */
export default function TripDetailModal({ accessToken, trip, onClose, onPrevious, onNext, onSaved, onRouteClosed, onPlacesApplied, number, duration }) {
  const { t, locale } = useI18n();
  const [form, setForm] = useState(() => formOf(trip));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editingRoute, setEditingRoute] = useState(false);

  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(trip));
  const leave = (action) => () => {
    if (!busy && (!dirty || window.confirm(t("trips.detail.discard")))) action();
  };
  const set = (name) => (event) => setForm((previous) => ({ ...previous, [name]: event.target.value }));

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { category, specialCategory, ...texts } = form;
      onSaved(await classifyTrip(accessToken, trip.id, category, specialCategory || null, texts));
    } catch (saveError) {
      setError(saveError.message);
      setBusy(false);
    }
  }

  const time = (value, zone) =>
    value ? new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: zone || undefined }).format(new Date(value)) : "–";
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone: trip.startTimeZone || undefined }).format(new Date(trip.startedAt));
  const odometer = (value, source) => (value == null ? "–" : `${source === "calculated" ? "~ " : ""}${number(value, 0)} km`);
  const data = trip.vehicleData;
  const places = [["start", data?.startPlace, trip.startAddress, trip.startLat, trip.startLon], ["end", data?.endPlace, trip.endAddress, trip.endLat, trip.endLon]].filter(([, place]) => place);
  const applied = Boolean(data?.placesAppliedAt);
  // Weicht ein Ort der App ab, wird die Übernahme angeboten
  const placesDiffer = !applied && places.some(([, place, current]) => (current || "").trim() !== place.address.trim());
  async function changePlaces(action) {
    setBusy(true);
    setError("");
    try {
      onPlacesApplied(await action(accessToken, trip.id));
    } catch (placeError) {
      setError(placeError.message);
    } finally {
      setBusy(false);
    }
  }
  const rows = data ? vehicleRows(data, t, number) : [];
  const tile = (label, value) => (
    <div key={label} className="rounded-lg bg-fb-surface px-3 py-2">
      <dt className="text-xs text-fb-muted">{label}</dt>
      <dd className="text-sm font-semibold tabular-nums">{value}</dd>
    </div>
  );

  // Routen-Editor über der Seite; das Formular hier bleibt dabei erhalten
  if (editingRoute) {
    return (
      // Escape soll im Editor keine ungespeicherten Änderungen verwerfen
      <Dialog open onClose={() => {}} className="relative z-[70]">
        <DialogPanel className="fixed inset-0 overflow-auto bg-fb-main text-fb-text">
          <TripEditor tripId={trip.id} onClose={() => { setEditingRoute(false); onRouteClosed(); }} />
        </DialogPanel>
      </Dialog>
    );
  }

  return (
    <Dialog open onClose={leave(onClose)} className="relative z-[70]">
      <DialogBackdrop className="fixed inset-0 bg-black/60 backdrop-blur-sm" />
      <div className="fixed inset-0 overflow-y-auto p-3 sm:p-6">
        <div className="flex min-h-full items-center justify-center">
          <DialogPanel className="w-full max-w-4xl rounded-2xl border border-fb-border bg-fb-main text-fb-text shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-fb-border p-4 sm:px-6">
              <div className="min-w-0">
                <p className="text-sm text-fb-muted">
                  {[date, `${time(trip.startedAt, trip.startTimeZone)} – ${time(trip.endedAt, trip.endTimeZone)}`, trip.vehicleName].filter(Boolean).join(" · ")}
                </p>
                <DialogTitle className="text-lg font-bold">{trip.startAddress || "–"} → {trip.endAddress || "–"}</DialogTitle>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <button type="button" onClick={onPrevious && leave(onPrevious)} disabled={!onPrevious || busy} aria-label={t("trips.detail.previous")} className={iconButton}><ChevronLeftIcon className="size-4" /></button>
                <button type="button" onClick={onNext && leave(onNext)} disabled={!onNext || busy} aria-label={t("trips.detail.next")} className={iconButton}><ChevronRightIcon className="size-4" /></button>
                <button type="button" onClick={leave(onClose)} aria-label={t("trips.detail.close")} className={iconButton}><XMarkIcon className="size-4" /></button>
              </div>
            </div>

            <form onSubmit={save}>
              <div className="grid gap-6 p-4 sm:px-6 md:grid-cols-2">
                <div className="space-y-3">
                  <TripMiniMap accessToken={accessToken} trip={trip} />
                  {trip.status === "completed" && (
                    <button type="button" onClick={() => setEditingRoute(true)} disabled={busy} className="w-full rounded-lg border border-fb-border px-3 py-2.5 text-sm font-semibold hover:border-fb-accent">
                      {t("trips.detail.editRoute")}
                    </button>
                  )}
                  <dl className="grid grid-cols-2 gap-2">
                    {tile(t("trips.distance"), `${number((trip.distanceMeters || 0) / 1000)} km`)}
                    {tile(t("trips.duration"), duration(trip.durationSeconds))}
                    {tile(t("trips.startOdometer"), odometer(trip.startOdometerKm, trip.startOdometerSource))}
                    {tile(t("trips.endOdometer"), odometer(trip.endOdometerKm, trip.endOdometerSource))}
                  </dl>
                </div>
                <div className="space-y-3">
                  {error && <div role="alert" className="rounded-lg border border-fb-danger px-3 py-2 text-sm text-fb-danger">{error}</div>}
                  <fieldset>
                    <legend className={labelClass}>{t("trips.detail.type")}</legend>
                    <div className="mt-1 grid grid-cols-2 gap-2">
                      {TYPES.map((type) => (
                        <button key={type} type="button" aria-pressed={form.category === type} onClick={() => setForm((previous) => ({ ...previous, category: type }))}
                          className={`rounded-lg border-2 px-2 py-2.5 text-sm font-semibold ${form.category === type ? "border-fb-accent bg-fb-accent-soft" : "border-fb-border hover:border-fb-accent"}`}>
                          {t(`dashboard.tripTypes.${type}`)}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <label className={labelClass}>{t("tripDetails.specialCategory")}
                    <select value={form.specialCategory} onChange={set("specialCategory")} className={fieldClass}>
                      <option value="">{t("dashboard.specialCategories.none")}</option>
                      {SPECIAL_CATEGORIES.map((category) => <option key={category} value={category}>{t(`dashboard.specialCategories.${category}`)}</option>)}
                    </select>
                  </label>
                  <label className={labelClass}>{t("trips.detail.purpose")}
                    <input value={form.purpose} onChange={set("purpose")} maxLength={1000} className={fieldClass} />
                  </label>
                  <label className={labelClass}>{t("trips.detail.contact")}
                    <input value={form.contact} onChange={set("contact")} maxLength={1000} className={fieldClass} />
                  </label>
                  <label className={labelClass}>{t("trips.detail.notes")}
                    <textarea value={form.notes} onChange={set("notes")} rows={2} maxLength={20000} className={fieldClass} />
                  </label>
                </div>
              </div>

              {(rows.length > 0 || places.length > 0) && (
                <section className="mx-4 mb-4 rounded-xl bg-fb-accent-soft p-4 sm:mx-6">
                  <h3 className="text-sm font-bold">{t("trips.detail.vehicleData")} · {SOURCES[data.source] || data.source}</h3>
                  {places.length > 0 && (
                    <div className="mt-2 grid gap-3 border-b border-fb-border pb-3 sm:grid-cols-2">
                      {places.map(([side, place, current, lat, lon]) => {
                        const meters = applied ? null : distanceMeters({ lat, lon }, { lat: place.lat, lon: place.lon });
                        return (
                        <div key={side}>
                          <p className="text-xs text-fb-muted">
                            {t(`trips.detail.${side}Place`)}{place.reportedAt ? ` · ${time(place.reportedAt, trip[`${side}TimeZone`])}` : ""}
                          </p>
                          <p className="text-sm font-semibold">{place.address}</p>
                          {!applied && (current || "").trim() !== place.address.trim() && (
                            <p className="text-xs text-fb-muted">
                              {t("trips.detail.appPlace", { address: current || "–" })}
                              {meters != null && ` · ${t("trips.detail.apart", { meters: number(Math.round(meters), 0) })}`}
                            </p>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  )}
                  {places.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs text-fb-muted">{placesDiffer ? t("trips.detail.placesDiffer") : applied ? t("trips.detail.placesApplied") : t("trips.detail.placesSame")}</p>
                      {placesDiffer && (
                        <button type="button" onClick={() => changePlaces(applyTripVehiclePlaces)} disabled={busy} className="rounded-lg bg-fb-accent px-4 py-2.5 text-sm font-semibold text-fb-accent-text disabled:opacity-60">
                          {t("trips.detail.applyPlaces")}
                        </button>
                      )}
                      {applied && (
                        <button type="button" onClick={() => changePlaces(revertTripVehiclePlaces)} disabled={busy} className="rounded-lg border border-fb-accent bg-fb-main px-4 py-2.5 text-sm font-semibold text-fb-accent-strong disabled:opacity-60">
                          {t("trips.detail.revertPlaces")}
                        </button>
                      )}
                    </div>
                  )}
                  <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {rows.map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-xs text-fb-muted">{label}</dt>
                        <dd className="text-sm font-semibold tabular-nums">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  {data.source === "skoda" && <p className="mt-2 text-xs text-fb-muted">{t("trips.detail.snapshotHint")}</p>}
                </section>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-fb-border p-4 sm:px-6">
                <Link to={`/?trip=${encodeURIComponent(trip.id)}`} className="text-sm font-semibold text-fb-accent underline">{t("trips.detail.fullEdit")}</Link>
                <div className="flex gap-3">
                  <button type="button" onClick={leave(onClose)} disabled={busy} className="rounded-lg border border-fb-border px-4 py-2.5 text-sm font-semibold hover:border-fb-accent">{t("common.cancel")}</button>
                  <button type="submit" disabled={busy || !dirty} className="rounded-lg bg-fb-accent px-4 py-2.5 text-sm font-semibold text-fb-accent-text disabled:opacity-60">{t("common.save")}</button>
                </div>
              </div>
            </form>
          </DialogPanel>
        </div>
      </div>
    </Dialog>
  );
}
