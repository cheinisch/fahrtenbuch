import { ChevronRightIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { useEffect, useMemo, useState } from "react";

import { getExpenseSummary, getTripList, getVehicles } from "../api/app.js";
import { useAuth } from "../auth/AuthProvider.jsx";
import PageHeader from "../components/PageHeader.jsx";
import TripDetailModal from "../components/trips/TripDetailModal.jsx";
import { useI18n } from "../i18n/I18nProvider.jsx";
import { useFeatures } from "../lib/features.jsx";

const EMPTY_FILTERS = { search: "", from: "", to: "", minKm: "", vehicleId: "" };
const cardClass = "rounded-xl border border-fb-border bg-fb-main";
const fieldClass =
  "mt-1 block h-10 w-full rounded-lg border border-fb-border bg-fb-surface px-3 text-sm text-fb-text outline-none focus:border-fb-accent";
// Spalten ab lg: Uhrzeit, Strecke A → B, km-Stände, Strecke, Dauer, Kraftstoff, Kosten, Pfeil
const rowClass =
  "grid grid-cols-2 gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-3 lg:grid-cols-[4rem_minmax(0,1fr)_7rem_7rem_5.5rem_5.5rem_5.5rem_5.5rem_1rem] lg:items-center";

// Formatierer je Zeitzone wiederverwenden: das Anlegen ist teuer und die Liste oft lang
const dayFormats = new Map();
function dayKey(trip) {
  const zone = trip.startTimeZone || undefined;
  if (!dayFormats.has(zone)) {
    dayFormats.set(zone, new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }));
  }
  return dayFormats.get(zone).format(new Date(trip.startedAt));
}

/** Tagesgrenze als ISO-Zeitpunkt; halb eingetippte, ungültige Jahre filtern nicht, statt abzustürzen. */
function dayBound(day, time) {
  const date = day ? new Date(`${day}T${time}`) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

/**
 * Verbrauch und Preis je Fahrzeug aus den Tankungen/Ladungen. Fahrten haben keine
 * eigenen Verbrauchswerte, die Angaben je Fahrt sind daher Schätzungen.
 */
function consumptionProfile(summary) {
  return (summary.consumption || []).map((entry) => {
    const price = (summary.energy || []).find((energy) => energy.unit === entry.unit);
    return { unit: entry.unit, per100Km: entry.per100Km, price: price?.averagePricePerUnit ?? null, currency: price?.currency };
  });
}

function estimate(trip, profiles) {
  const km = (trip.distanceMeters || 0) / 1000;
  return (profiles[trip.vehicleId] || []).map((profile) => {
    const quantity = (km * profile.per100Km) / 100;
    return { ...profile, km, quantity, cost: profile.price == null ? null : quantity * profile.price };
  });
}

function sumBy(entries, key, value) {
  const sums = new Map();
  for (const entry of entries) {
    if (entry[value] == null) continue;
    sums.set(entry[key], (sums.get(entry[key]) || 0) + entry[value]);
  }
  return [...sums.entries()];
}

export default function Trips() {
  const { accessToken } = useAuth();
  const { t, locale } = useI18n();
  const { features } = useFeatures();
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [trips, setTrips] = useState([]);
  const [vehicles, setVehicles] = useState([]);
  const [profiles, setProfiles] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState(null);
  // Nach dem Bearbeiten der Route: Zeiten, Adressen und Strecke neu laden
  const [reloadKey, setReloadKey] = useState(0);

  const { from, to, vehicleId } = filters;
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    getTripList(accessToken, {
      vehicleId,
      from: dayBound(from, "00:00:00"),
      to: dayBound(to, "23:59:59.999"),
    })
      .then((value) => { if (active) setTrips(value); })
      .catch((loadError) => { if (active) setError(loadError.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [accessToken, from, to, vehicleId, reloadKey]);

  useEffect(() => {
    let active = true;
    getVehicles(accessToken)
      .then(async (list) => {
        if (!active) return;
        setVehicles(list);
        if (!features.expenses) return;
        const entries = await Promise.all(list.filter((vehicle) => vehicle.isOwner).map((vehicle) =>
          getExpenseSummary(accessToken, { vehicleId: vehicle.id, from: "2000-01-01", to: "2999-12-31" })
            .then((summary) => [vehicle.id, consumptionProfile(summary)])
            .catch(() => [vehicle.id, []])));
        if (active) setProfiles(Object.fromEntries(entries));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [accessToken, features.expenses]);

  const visible = useMemo(() => {
    const needle = filters.search.trim().toLocaleLowerCase(locale);
    const minMeters = Number(String(filters.minKm).replace(",", ".")) * 1000 || 0;
    return trips.filter((trip) =>
      trip.status !== "cancelled" &&
      (trip.distanceMeters || 0) >= minMeters &&
      (!needle || [trip.startAddress, trip.endAddress, trip.purpose, trip.contact, trip.notes]
        .some((text) => text?.toLocaleLowerCase(locale).includes(needle))));
  }, [trips, filters.search, filters.minKm, locale]);

  const days = useMemo(() => {
    const groups = new Map();
    for (const trip of visible) {
      const key = dayKey(trip);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(trip);
    }
    return [...groups.entries()];
  }, [visible]);

  const number = (value, digits = 1) =>
    new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  const money = (value, currency) => new Intl.NumberFormat(locale, { style: "currency", currency: currency || "EUR" }).format(value);
  const unitLabel = (unit) => (unit === "kwh" ? "kWh" : unit);
  const duration = (seconds) => {
    if (seconds == null) return "–";
    const minutes = Math.round(seconds / 60);
    return minutes < 60
      ? t("trips.minutes", { minutes })
      : t("trips.hoursMinutes", { hours: Math.floor(minutes / 60), minutes: String(minutes % 60).padStart(2, "0") });
  };
  // Reihenfolge wie in der Liste, damit Blättern zur benachbarten Zeile führt
  const ordered = days.flatMap(([, list]) => list);
  const openIndex = ordered.findIndex((trip) => trip.id === openId);
  const open = openIndex < 0 ? null : ordered[openIndex];
  const step = (offset) => (ordered[openIndex + offset] ? () => setOpenId(ordered[openIndex + offset].id) : null);

  function saved(updated) {
    // Nur die Zuordnung übernehmen: berechnete km-Stände liefert die Antwort nicht mit
    const { category, type, specialCategory, purpose, contact, notes } = updated;
    setTrips((list) => list.map((trip) => (trip.id === updated.id
      ? { ...trip, category, type, specialCategory, purpose, contact, notes }
      : trip)));
    setOpenId(null);
  }

  const distanceOf = (list) => list.reduce((sum, trip) => sum + (trip.distanceMeters || 0), 0) / 1000;

  const estimates = visible.flatMap((trip) => estimate(trip, profiles));
  const fuelTotals = sumBy(estimates, "unit", "quantity");
  const costTotals = sumBy(estimates, "currency", "cost");
  const averages = fuelTotals.map(([unit, quantity]) => {
    const km = estimates.filter((entry) => entry.unit === unit).reduce((sum, entry) => sum + entry.km, 0);
    return km > 0 ? `${number((quantity / km) * 100)} ${unitLabel(unit)}/100 km` : null;
  }).filter(Boolean);

  const stats = [
    ["found", String(visible.length)],
    ["totalDistance", `${number(distanceOf(visible), 0)} km`],
    ["totalDuration", duration(visible.reduce((sum, trip) => sum + (trip.durationSeconds || 0), 0))],
    ["totalFuel", fuelTotals.map(([unit, quantity]) => `${number(quantity)} ${unitLabel(unit)}`).join(" · ") || "–"],
    ["averageFuel", averages.join(" · ") || "–"],
    ["totalCost", costTotals.map(([currency, cost]) => money(cost, currency)).join(" · ") || "–"],
  ];

  const set = (name) => (event) => setFilters((previous) => ({ ...previous, [name]: event.target.value }));

  function dayTitle(key) {
    const relative = [0, -1].find((offset) => {
      const date = new Date();
      date.setDate(date.getDate() + offset);
      return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(date) === key;
    });
    const date = new Date(`${key}T12:00:00Z`);
    if (relative !== undefined) {
      const word = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(relative, "day");
      return [word.charAt(0).toLocaleUpperCase(locale) + word.slice(1), new Intl.DateTimeFormat(locale, { timeZone: "UTC" }).format(date)];
    }
    return [
      new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(date),
      date.getUTCFullYear(),
    ];
  }

  const cell = (label, value) => (
    <div>
      <div className="text-xs text-fb-muted">{label}</div>
      <div className="text-sm font-semibold tabular-nums">{value}</div>
    </div>
  );
  const km = (value, source) => (value == null ? "–" : `${source === "calculated" ? "~ " : ""}${number(value, 0)}`);

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 px-4 py-8 sm:px-6">
      <PageHeader title={t("trips.title")} />

      <section className={`${cardClass} grid items-end gap-3 p-4 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_auto]`}>
        <label className="text-xs font-semibold text-fb-muted">{t("trips.search")}
          <input value={filters.search} onChange={set("search")} placeholder={t("trips.searchPlaceholder")} className={fieldClass} />
        </label>
        <label className="text-xs font-semibold text-fb-muted">{t("trips.from")}
          <input type="date" value={filters.from} onChange={set("from")} className={fieldClass} />
        </label>
        <label className="text-xs font-semibold text-fb-muted">{t("trips.to")}
          <input type="date" value={filters.to} onChange={set("to")} className={fieldClass} />
        </label>
        <label className="text-xs font-semibold text-fb-muted">{t("trips.minDistance")}
          <input type="number" min="0" inputMode="decimal" value={filters.minKm} onChange={set("minKm")} placeholder="km" className={fieldClass} />
        </label>
        <button type="button" onClick={() => setFilters(EMPTY_FILTERS)} className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-fb-border px-3 text-sm font-semibold hover:border-fb-accent">
          <XMarkIcon className="size-4" />{t("trips.reset")}
        </button>
        {vehicles.length > 1 && (
          <label className="text-xs font-semibold text-fb-muted">{t("trips.vehicle")}
            <select value={filters.vehicleId} onChange={set("vehicleId")} className={fieldClass}>
              <option value="">{t("trips.allVehicles")}</option>
              {vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.name}</option>)}
            </select>
          </label>
        )}
      </section>

      {error && <div role="alert" className="rounded-xl border border-fb-danger px-4 py-3 text-sm text-fb-danger">{error}</div>}

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {stats.map(([key, value]) => (
          <div key={key} className={`${cardClass} p-4`}>
            <div className="text-xs font-semibold text-fb-muted">{t(`trips.${key}`)}</div>
            <div className="mt-1 text-2xl font-bold tabular-nums">{value}</div>
            {key === "totalCost" && <div className="mt-1 text-xs text-fb-muted">{t("trips.estimateHint")}</div>}
          </div>
        ))}
      </section>

      {visible.some((trip) => trip.startOdometerSource === "calculated" || trip.endOdometerSource === "calculated") && (
        <p className="text-xs text-fb-muted">{t("trips.calculatedHint")}</p>
      )}

      {loading && <p className="text-sm text-fb-muted">{t("common.loading")}</p>}
      {!loading && !error && visible.length === 0 && <p className="text-sm text-fb-muted">{t("trips.empty")}</p>}

      {days.map(([key, list]) => {
        const [title, suffix] = dayTitle(key);
        return (
          <section key={key}>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-bold">{title}<span className="font-normal text-fb-muted"> · {suffix}</span></h2>
              <span className="text-xs text-fb-muted">{number(distanceOf(list))} km · {list.length === 1 ? t("trips.countOne") : t("trips.count", { count: list.length })}</span>
            </div>
            <ul className={`${cardClass} divide-y divide-fb-border overflow-hidden`}>
              {list.map((trip) => {
                const entries = estimate(trip, profiles);
                return (
                  <li key={trip.id}>
                    <button type="button" onClick={() => setOpenId(trip.id)} className={`${rowClass} w-full text-left hover:bg-fb-surface`}>
                      <div className="text-sm font-bold tabular-nums">
                        {new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: trip.startTimeZone || undefined }).format(new Date(trip.startedAt))}
                      </div>
                      <div className="order-first col-span-full text-sm font-semibold lg:order-none lg:col-span-1">
                        {trip.startAddress || "–"} → {trip.endAddress || "–"}
                      </div>
                      {cell(t("trips.startOdometer"), km(trip.startOdometerKm, trip.startOdometerSource))}
                      {cell(t("trips.endOdometer"), km(trip.endOdometerKm, trip.endOdometerSource))}
                      {cell(t("trips.distance"), `${number((trip.distanceMeters || 0) / 1000)} km`)}
                      {cell(t("trips.duration"), duration(trip.durationSeconds))}
                      {cell(t("trips.fuel"), entries.map((entry) => `${number(entry.quantity)} ${unitLabel(entry.unit)}`).join(" · ") || "–")}
                      {cell(t("trips.cost"), entries.filter((entry) => entry.cost != null).map((entry) => money(entry.cost, entry.currency)).join(" · ") || "–")}
                      <ChevronRightIcon className="hidden size-4 text-fb-muted lg:block" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}

      {open && (
        <TripDetailModal
          key={open.id}
          accessToken={accessToken}
          trip={open}
          number={number}
          duration={duration}
          onClose={() => setOpenId(null)}
          onPrevious={step(-1)}
          onNext={step(1)}
          onSaved={saved}
          onRouteClosed={() => setReloadKey((value) => value + 1)}
        />
      )}
    </div>
  );
}
