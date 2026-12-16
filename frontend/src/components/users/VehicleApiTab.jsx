import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { useEffect, useState } from "react";

import { useI18n } from "../../i18n/I18nProvider.jsx";
import { codeKey } from "../../i18n/translate.js";
import BmwCard from "./BmwCard.jsx";
import TeslaMateCard from "./TeslaMateCard.jsx";
import {
  deleteSkodaConnection,
  getBmwConnection,
  getSkodaConnection,
  getSkodaMeasurements,
  getTeslamateConnection,
  getVehicles,
  pollSkodaConnection,
  saveSkodaConnection,
} from "../../api/app.js";

const fieldClass =
  "mt-2 block w-full rounded-lg border border-fb-border bg-fb-surface px-3 py-2.5 text-sm text-fb-text outline-none transition focus:border-fb-accent focus:ring-2 focus:ring-fb-accent-soft";
const labelClass = "block text-sm font-medium text-fb-text";
const primaryButton =
  "rounded-lg bg-fb-accent px-4 py-2.5 text-sm font-semibold text-fb-accent-text disabled:opacity-60";
const secondaryButton =
  "rounded-lg border border-fb-border px-4 py-2.5 text-sm font-semibold hover:border-fb-accent disabled:opacity-60";

const DOCS_URL = "https://public.api.connect.skoda-auto.cz/docs";
const KEYS_URL = "https://go.skoda.eu/api-keys";
const MAX_VEHICLES = 5;
const VIN_PATTERN = /^[A-HJ-NPR-Z0-9]{17}$/;
const normalizeVin = (value) => String(value || "").replace(/\s/g, "").toUpperCase();

/** Verfügbare APIs; gelistet werden nur aktivierte und bereits verbundene. */
const APIS = [
  { id: "skoda", name: "Škoda", load: getSkodaConnection },
  { id: "bmw", name: "BMW / MINI", load: getBmwConnection },
  { id: "teslamate", name: "Tesla (TeslaMate)", load: getTeslamateConnection },
];
const ENABLED_KEY = "fahrtenbuch.vehicleApis";

function storedApis() {
  try {
    const value = JSON.parse(localStorage.getItem(ENABLED_KEY));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/**
 * Profil-Tab „Fahrzeug-APIs“: Verbindungen zu Herstellerdiensten, derzeit Škoda.
 */
export default function VehicleApiTab({ accessToken }) {
  const { t, locale } = useI18n();
  const [connection, setConnection] = useState(null);
  const [vehicles, setVehicles] = useState([]);
  const [form, setForm] = useState(null); // null = Modal geschlossen
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [measurements, setMeasurements] = useState([]);
  const [enabled, setEnabled] = useState(storedApis);
  const [connectedApis, setConnectedApis] = useState([]);
  const [choosing, setChoosing] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(ENABLED_KEY, JSON.stringify(enabled));
    } catch {
      // Ohne Speicher gilt die Auswahl nur bis zum Neuladen
    }
  }, [enabled]);

  // Beim Öffnen der Auswahl erneut prüfen: Verbinden/Trennen passiert in den Karten
  useEffect(() => {
    let active = true;
    Promise.all(APIS.map((api) => api.load(accessToken)
      .then((value) => (value?.connected ? api.id : null))
      .catch(() => null)))
      .then((ids) => {
        if (!active) return;
        const connected = ids.filter(Boolean);
        setConnectedApis(connected);
        setEnabled((previous) => [...new Set([...previous, ...connected])]);
      });
    return () => { active = false; };
  }, [accessToken, choosing]);

  const toggleApi = (id) =>
    setEnabled((previous) => (previous.includes(id) ? previous.filter((entry) => entry !== id) : [...previous, id]));

  // Nach jeder Abfrage (lastPollAt) das Protokoll neu laden
  useEffect(() => {
    let active = true;
    getSkodaMeasurements(accessToken)
      .then((value) => { if (active) setMeasurements(value); })
      .catch(() => {});
    return () => { active = false; };
  }, [accessToken, connection?.lastPollAt, connection?.connected]);

  useEffect(() => {
    let active = true;
    getSkodaConnection(accessToken)
      .then((value) => { if (active) setConnection(value); })
      .catch((loadError) => { if (active) setError(loadError.message); });
    getVehicles(accessToken)
      .then((value) => { if (active) setVehicles(value); })
      .catch(() => {});
    return () => { active = false; };
  }, [accessToken]);

  const ownVehicles = vehicles.filter((vehicle) => vehicle.isOwner);
  const vehicleFor = (vin) => ownVehicles.find((vehicle) => normalizeVin(vehicle.vin) === vin);
  const resultFor = (vin) => (connection?.results || []).find((entry) => entry.vin === vin);

  function openSettings() {
    setError("");
    // Beim ersten Einrichten die Fahrgestellnummern der angelegten Fahrzeuge vorschlagen
    const vins = connection?.connected
      ? connection.vins
      : [...new Set(vehicles.map((vehicle) => normalizeVin(vehicle.vin)).filter((vin) => VIN_PATTERN.test(vin)))].slice(0, MAX_VEHICLES);
    setForm({
      username: connection?.username || "",
      apiKey: "",
      replaceKey: !connection?.connected,
      vins,
      newVin: "",
      assignments: {}, // nur geänderte Zuordnungen: FIN → Fahrzeug-ID oder ""
      pollsPerHour: String(connection?.pollsPerHour || 1),
    });
  }

  async function run(kind, action) {
    setBusy(kind);
    setError("");
    try {
      await action();
    } catch (actionError) {
      setError(actionError.message);
    } finally {
      setBusy("");
    }
  }

  /** Eingetippte FIN in die Liste übernehmen; null = ungültig. */
  function withNewVin() {
    const vin = normalizeVin(form.newVin);
    if (!vin) return form.vins;
    if (!VIN_PATTERN.test(vin)) {
      setError(t("profile.vehicleApis.invalidVin"));
      return null;
    }
    return [...new Set([...form.vins, vin])].slice(0, MAX_VEHICLES);
  }

  function addVehicle() {
    setError("");
    const vins = withNewVin();
    if (vins) setForm((previous) => ({ ...previous, vins, newVin: "" }));
  }

  function save(event) {
    event.preventDefault();
    setError("");
    const vins = withNewVin();
    if (!vins) return;
    run("save", async () => {
      setConnection(await saveSkodaConnection(accessToken, {
        username: form.username.trim() || null,
        apiKey: form.apiKey.trim() || null,
        vins,
        pollsPerHour: Number(form.pollsPerHour),
        assignments: Object.fromEntries(Object.entries(form.assignments).filter(([vin]) => vins.includes(vin))),
      }));
      setVehicles(await getVehicles(accessToken));
      setForm(null);
    });
  }

  function disconnect() {
    if (!window.confirm(t("profile.vehicleApis.disconnectConfirm"))) return;
    run("delete", async () => {
      await deleteSkodaConnection(accessToken);
      setConnection({ connected: false });
    });
  }

  const dateTime = (value) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  const set = (name) => (event) => setForm((previous) => ({ ...previous, [name]: event.target.value }));
  const errorBox = error && <div role="alert" className="rounded-xl border border-fb-danger px-4 py-3 text-sm text-fb-danger">{error}</div>;

  const assignedId = (vin) => form.assignments[vin] ?? vehicleFor(vin)?.id ?? "";

  function assign(vin, vehicleId) {
    setForm((previous) => {
      // Ein Fahrzeug kann nur eine FIN haben
      const others = Object.fromEntries(previous.vins
        .filter((other) => other !== vin && vehicleId && assignedId(other) === vehicleId)
        .map((other) => [other, ""]));
      return { ...previous, assignments: { ...previous.assignments, ...others, [vin]: vehicleId } };
    });
  }

  function vehicleCard(vin, onRemove) {
    const editable = Boolean(onRemove);
    const name = editable
      ? ownVehicles.find((vehicle) => vehicle.id === assignedId(vin))?.name
      : vehicleFor(vin)?.name;
    const result = resultFor(vin);
    const expires = connection?.keyExpiresAt ? new Date(connection.keyExpiresAt) : null;
    const days = expires ? Math.floor((expires - Date.now()) / 86_400_000) : null;
    const good = result?.status === "ok" || result?.status === "unchanged";
    const row = (label, value) => (
      <div className="flex flex-wrap justify-between gap-x-3">
        <dt className="text-fb-muted">{label}</dt>
        <dd className="font-medium">{value}</dd>
      </div>
    );
    return (
      <div key={vin} className="rounded-lg border border-fb-border bg-fb-surface px-3 py-2.5 text-sm">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold">{name || "Škoda"}</span>
          {result && (
            <span className={`rounded-full px-2 py-0.5 text-xs ${good ? "bg-fb-accent-soft text-fb-accent" : "border border-fb-danger text-fb-danger"}`}>
              {good ? "✓ OK" : t(`profile.vehicleApis.status.${codeKey(result.status)}`)}
            </span>
          )}
        </div>
        <dl className="space-y-1">
          {row("VIN", <span className="font-mono">{vin}</span>)}
          {expires && row(t("profile.vehicleApis.keyExpiry"), (
            <>
              {new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(expires)}
              <span className={`ml-2 text-xs ${days < 30 ? "text-fb-danger" : "text-fb-accent"}`}>
                {days < 0 ? t("profile.vehicleApis.expired") : t("profile.vehicleApis.daysLeft", { count: days })}
              </span>
            </>
          ))}
          {row(t("profile.vehicleApis.lastMeasurement"), result?.lastSuccessAt ? dateTime(result.lastSuccessAt) : "–")}
          {result?.lastOdometerKm != null && row(t("profile.vehicleApis.odometer"), `${new Intl.NumberFormat(locale).format(result.lastOdometerKm)} km`)}
        </dl>
        {editable && (
          <label className={`${labelClass} mt-3`}>{t("profile.vehicleApis.assign")}
            <select value={assignedId(vin)} onChange={(event) => assign(vin, event.target.value)} className={fieldClass}>
              <option value="">{t("profile.vehicleApis.assignNone")}</option>
              {ownVehicles.map((vehicle) => (
                <option key={vehicle.id} value={vehicle.id}>
                  {[vehicle.name, vehicle.licensePlate].filter(Boolean).join(" · ")}
                </option>
              ))}
            </select>
          </label>
        )}
        {onRemove && (
          <div className="mt-2 flex justify-end">
            <button type="button" onClick={onRemove} disabled={Boolean(busy)} className="text-xs text-fb-danger hover:underline">
              {t("profile.vehicleApis.remove")}
            </button>
          </div>
        )}
      </div>
    );
  }

  /** Vollständiges Protokoll samt Rohdaten zum Auswerten speichern. */
  function downloadLog() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(measurements, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "skoda-messprotokoll.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  const connectedBadge = (
    <span className="rounded-lg bg-fb-accent-soft px-2.5 py-1.5 text-sm font-semibold text-fb-accent">✓ {t("profile.vehicleApis.connected")}</span>
  );
  const links = (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {[[DOCS_URL, "docsLink"], [KEYS_URL, "keysLink"]].map(([url, key]) => (
        <a key={key} href={url} target="_blank" rel="noreferrer" className="text-fb-accent underline">↗ {t(`profile.vehicleApis.${key}`)}</a>
      ))}
    </div>
  );

  return (
    <>
      {!form && errorBox}
      <section className="rounded-xl border border-fb-border bg-fb-main p-[22px]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold">{t("profile.vehicleApis.tab")}</h2>
          <button type="button" onClick={() => setChoosing((previous) => !previous)} aria-expanded={choosing} className={primaryButton}>
            {t(choosing ? "profile.vehicleApis.chooseDone" : "profile.vehicleApis.choose")}
          </button>
        </div>
        {choosing ? (
          <ul className="mt-3 divide-y divide-fb-border">
            {APIS.map((api) => {
              const on = enabled.includes(api.id);
              const connected = connectedApis.includes(api.id);
              return (
                <li key={api.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                  <div>
                    <span className="font-semibold">{api.name}</span>
                    {connected && <p className="text-xs text-fb-muted">{t("profile.vehicleApis.disconnectFirst")}</p>}
                  </div>
                  <button type="button" onClick={() => toggleApi(api.id)} disabled={connected} className={secondaryButton}>
                    {t(on ? "profile.vehicleApis.deactivate" : "profile.vehicleApis.activate")}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          enabled.length === 0 && <p className="mt-2 text-sm text-fb-muted">{t("profile.vehicleApis.noneActive")}</p>
        )}
      </section>

      {enabled.includes("skoda") && (
        <section className="rounded-xl border border-fb-border bg-fb-main p-[22px]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold">Škoda</h2>
            {connection?.connected && connectedBadge}
          </div>
          <p className="mt-1 text-sm text-fb-muted">{t("profile.vehicleApis.description")}</p>

          {connection?.connected && (
            <div className="mt-4 space-y-3">
              <p className="text-sm text-fb-muted">
                {connection.username && `${connection.username} · `}
                {connection.lastPollAt
                  ? t("profile.vehicleApis.lastPoll", { date: dateTime(connection.lastPollAt) })
                  : t("profile.vehicleApis.neverPolled")}
              </p>
              <div className="grid gap-3 md:grid-cols-2">{connection.vins.map((vin) => vehicleCard(vin))}</div>
            </div>
          )}

          <div className="mt-6 flex flex-wrap justify-end gap-3">
            {connection?.connected && (
              <>
                <button type="button" onClick={disconnect} disabled={Boolean(busy)} className={secondaryButton}>
                  {t("profile.vehicleApis.disconnect")}
                </button>
                <button type="button" onClick={() => run("poll", async () => setConnection(await pollSkodaConnection(accessToken)))} disabled={Boolean(busy)} className={secondaryButton}>
                  {t("profile.vehicleApis.pollNow")}
                </button>
              </>
            )}
            <button type="button" onClick={openSettings} disabled={!connection || Boolean(busy)} className={primaryButton}>
              {t("profile.vehicleApis.settings")}
            </button>
          </div>
        </section>
      )}

      {enabled.includes("skoda") && connection?.connected && (
        <section className="rounded-xl border border-fb-border bg-fb-main p-[22px]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold">{t("profile.vehicleApis.logTitle")}</h2>
            {measurements.length > 0 && (
              <button type="button" onClick={downloadLog} className={secondaryButton}>{t("profile.vehicleApis.logDownload")}</button>
            )}
          </div>
          <p className="mt-1 text-sm text-fb-muted">{t("profile.vehicleApis.logHint")}</p>
          {measurements.length === 0 ? (
            <p className="mt-3 text-sm text-fb-muted">{t("profile.vehicleApis.logEmpty")}</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-fb-muted">
                  <tr>
                    {["logVehicle", "logCaptured", "logReceived", "odometer", "logParking"].map((key) => (
                      <th key={key} className="whitespace-nowrap py-1 pr-4 font-medium">{t(`profile.vehicleApis.${key}`)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {measurements.slice(0, 50).map((entry) => (
                    <tr key={`${entry.vin}-${entry.receivedAt}`} className="border-t border-fb-border">
                      <td className="py-1.5 pr-4">{vehicleFor(entry.vin)?.name || entry.vin}</td>
                      <td className="whitespace-nowrap py-1.5 pr-4">{entry.capturedAt ? dateTime(entry.capturedAt) : "–"}</td>
                      <td className="whitespace-nowrap py-1.5 pr-4">{dateTime(entry.receivedAt)}</td>
                      <td className="whitespace-nowrap py-1.5 pr-4 tabular-nums">{new Intl.NumberFormat(locale).format(entry.odometerKm)} km</td>
                      <td className="py-1.5">{entry.parkingAddress || entry.parkingState || "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {enabled.includes("bmw") && <BmwCard accessToken={accessToken} />}

      {enabled.includes("teslamate") && <TeslaMateCard accessToken={accessToken} />}

      <Dialog open={Boolean(form)} onClose={() => { if (!busy) setForm(null); }} className="relative z-[70]">
        <DialogBackdrop className="fixed inset-0 bg-black/60 backdrop-blur-sm" />
        <div className="fixed inset-0 overflow-y-auto p-4 sm:p-6">
          <div className="flex min-h-full items-center justify-center">
            <DialogPanel className="w-full max-w-2xl rounded-2xl border border-fb-border bg-fb-main p-5 text-fb-text shadow-2xl sm:p-6">
              <DialogTitle className="text-xl font-bold">{t("profile.vehicleApis.modalTitle")}</DialogTitle>
              {form && (
                <form onSubmit={save} className="mt-4 space-y-5">
                  {errorBox}
                  <div className="space-y-3">
                    {connection?.connected && (
                      <div className="flex flex-wrap items-center gap-3">
                        {connectedBadge}
                        <button type="button" onClick={() => setForm((previous) => ({ ...previous, replaceKey: !previous.replaceKey, apiKey: "" }))} className={secondaryButton}>
                          {t("profile.vehicleApis.replaceKey")}
                        </button>
                      </div>
                    )}
                    {form.replaceKey && (
                      <label className={labelClass}>{t("profile.vehicleApis.apiKey")}
                        <input type="password" value={form.apiKey} onChange={set("apiKey")} autoComplete="off" required className={fieldClass} />
                      </label>
                    )}
                    <p className="text-sm text-fb-muted">{t("profile.vehicleApis.apiKeyHint")}</p>
                    {links}
                    <label className={labelClass}>{t("profile.vehicleApis.username")}
                      <input value={form.username} onChange={set("username")} maxLength={200} autoComplete="off" className={fieldClass} />
                    </label>
                  </div>

                  <div className="space-y-3 border-t border-fb-border pt-4">
                    <h3 className="font-semibold">{t("profile.vehicleApis.vehicles", { count: form.vins.length, max: MAX_VEHICLES })}</h3>
                    <p className="text-sm text-fb-muted">{t("profile.vehicleApis.assignHint")}</p>
                    {form.vins.map((vin) => vehicleCard(vin, () => setForm((previous) => ({ ...previous, vins: previous.vins.filter((entry) => entry !== vin) }))))}
                    {form.vins.length < MAX_VEHICLES && (
                      <>
                        <p className="text-sm text-fb-muted">{t("profile.vehicleApis.oneKeyHint")}</p>
                        <div className="flex flex-wrap items-end gap-3">
                          <label className={`${labelClass} min-w-0 flex-1`}>{t("profile.vehicleApis.vin")}
                            <input value={form.newVin} onChange={set("newVin")} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addVehicle(); } }} maxLength={25} spellCheck={false} autoComplete="off" className={`${fieldClass} font-mono uppercase`} />
                          </label>
                          <button type="button" onClick={addVehicle} disabled={!form.newVin.trim()} className={primaryButton}>+ {t("profile.vehicleApis.addVehicle")}</button>
                        </div>
                      </>
                    )}
                  </div>

                  <div className="space-y-2 border-t border-fb-border pt-4">
                    <h3 className="font-semibold">{t("profile.vehicleApis.polling")}</h3>
                    <label className={labelClass}>{t("profile.vehicleApis.pollsPerHour")}
                      <input type="number" min="1" max="20" step="1" required value={form.pollsPerHour} onChange={set("pollsPerHour")} className={fieldClass} />
                    </label>
                    {Number(form.pollsPerHour) >= 1 && Number(form.pollsPerHour) <= 20 && (
                      <p className="text-sm text-fb-muted">{t("profile.vehicleApis.pollInfo", { minutes: Math.round(60 / Number(form.pollsPerHour)) })}</p>
                    )}
                  </div>

                  <div className="flex justify-end gap-3">
                    <button type="button" onClick={() => setForm(null)} disabled={Boolean(busy)} className={secondaryButton}>{t("common.cancel")}</button>
                    <button type="submit" disabled={Boolean(busy) || (form.vins.length === 0 && !form.newVin.trim())} className={primaryButton}>{t("common.save")}</button>
                  </div>
                </form>
              )}
            </DialogPanel>
          </div>
        </div>
      </Dialog>
    </>
  );
}
