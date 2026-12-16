import { useEffect, useState } from "react";

import { useI18n } from "../../i18n/I18nProvider.jsx";
import { codeKey } from "../../i18n/translate.js";
import {
  completeBmwAuth,
  deleteBmwConnection,
  getBmwConnection,
  getVehicles,
  pollBmwConnection,
  saveBmwSettings,
  startBmwAuth,
} from "../../api/app.js";

const fieldClass =
  "mt-2 block w-full rounded-lg border border-fb-border bg-fb-surface px-3 py-2.5 text-sm text-fb-text outline-none transition focus:border-fb-accent focus:ring-2 focus:ring-fb-accent-soft";
const labelClass = "block text-sm font-medium text-fb-text";
const primaryButton =
  "rounded-lg bg-fb-accent px-4 py-2.5 text-sm font-semibold text-fb-accent-text disabled:opacity-60";
const secondaryButton =
  "rounded-lg border border-fb-border px-4 py-2.5 text-sm font-semibold hover:border-fb-accent disabled:opacity-60";

const PORTAL_URL = "https://bmw-cardata.bmwgroup.com/customer/public/home";
const normalizeVin = (value) => String(value || "").replace(/\s/g, "").toUpperCase();

/** BMW CarData (auch MINI): liest den Kilometerstand. */
export default function BmwCard({ accessToken }) {
  const { t, locale } = useI18n();
  const [connection, setConnection] = useState(null);
  const [vehicles, setVehicles] = useState([]);
  const [clientId, setClientId] = useState("");
  const [pollsPerDay, setPollsPerDay] = useState("4");
  const [assignments, setAssignments] = useState({}); // nur geänderte: FIN → Fahrzeug-ID
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function show(value) {
    setConnection(value);
    setClientId(value.clientId || "");
    setPollsPerDay(String(value.pollsPerDay || 4));
    setAssignments({});
  }

  const loadVehicles = () =>
    getVehicles(accessToken).then((value) => setVehicles(value.filter((vehicle) => vehicle.isOwner)));

  useEffect(() => {
    let active = true;
    getBmwConnection(accessToken)
      .then((value) => { if (active) show(value); })
      .catch((loadError) => { if (active) setError(loadError.message); });
    loadVehicles().catch(() => {});
    return () => { active = false; };
  }, [accessToken]);

  async function run(action) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (actionError) {
      setError(actionError.message);
      // Fehlerstand der Verbindung nachladen
      getBmwConnection(accessToken).then(setConnection).catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  function disconnect() {
    if (!window.confirm(t("profile.bmw.disconnectConfirm"))) return;
    run(async () => {
      await deleteBmwConnection(accessToken);
      show({ connected: false });
    });
  }

  const vehicleFor = (vin) => vehicles.find((vehicle) => normalizeVin(vehicle.vin) === vin);
  const resultFor = (vin) => (connection?.results || []).find((entry) => entry.vin === vin);
  const lastError = error || connection?.lastError;
  const pending = connection?.pending;

  return (
    <section className="rounded-xl border border-fb-border bg-fb-main p-[22px]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold">BMW / MINI</h2>
        {connection?.connected && (
          <span className="rounded-lg bg-fb-accent-soft px-2.5 py-1.5 text-sm font-semibold text-fb-accent">✓ {t("profile.bmw.connected")}</span>
        )}
      </div>
      <p className="mt-1 text-sm text-fb-muted">{t("profile.bmw.description")}</p>
      {lastError && <div role="alert" className="mt-3 rounded-xl border border-fb-danger px-4 py-3 text-sm text-fb-danger">{lastError}</div>}

      <form
        className="mt-4 space-y-3"
        onSubmit={(event) => { event.preventDefault(); run(async () => show(await startBmwAuth(accessToken, { clientId: clientId.trim() }))); }}
      >
        <label className={labelClass}>{t("profile.bmw.clientId")}
          <input required value={clientId} onChange={(event) => setClientId(event.target.value)} autoComplete="off" spellCheck={false} className={`${fieldClass} font-mono`} />
        </label>
        <p className="text-sm text-fb-muted">{t("profile.bmw.clientIdHint")}</p>
        <a href={PORTAL_URL} target="_blank" rel="noreferrer" className="inline-block text-sm text-fb-accent underline">↗ {t("profile.bmw.portalLink")}</a>
        <div className="flex justify-end">
          <button type="submit" disabled={busy || !connection} className={connection?.connected ? secondaryButton : primaryButton}>
            {t(connection?.connected ? "profile.bmw.reconnect" : "profile.bmw.requestCode")}
          </button>
        </div>
      </form>

      {pending && (
        <div className="mt-4 rounded-lg border border-fb-accent px-4 py-3 text-sm">
          <p>{t("profile.bmw.confirmHint")}</p>
          <p className="mt-2 font-mono text-xl font-bold">{pending.userCode}</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <a href={pending.verificationUrl} target="_blank" rel="noreferrer" className="text-fb-accent underline">↗ {t("profile.bmw.openLogin")}</a>
            <button type="button" disabled={busy} className={primaryButton}
              onClick={() => run(async () => { show(await completeBmwAuth(accessToken)); await loadVehicles(); })}>
              {t("profile.bmw.confirmed")}
            </button>
          </div>
        </div>
      )}

      {connection?.connected && (
        <form
          className="mt-5 space-y-4 border-t border-fb-border pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              show(await saveBmwSettings(accessToken, { pollsPerDay: Number(pollsPerDay), assignments }));
              await loadVehicles();
            });
          }}
        >
          {connection.vins.map((vin) => {
            const result = resultFor(vin);
            return (
              <label key={vin} className={labelClass}>{t("profile.bmw.assign", { vin })}
                <select
                  value={assignments[vin] ?? vehicleFor(vin)?.id ?? ""}
                  onChange={(event) => setAssignments((previous) => ({ ...previous, [vin]: event.target.value }))}
                  className={fieldClass}
                >
                  <option value="">{t("profile.bmw.assignNone")}</option>
                  {vehicles.map((vehicle) => (
                    <option key={vehicle.id} value={vehicle.id}>{[vehicle.name, vehicle.licensePlate].filter(Boolean).join(" · ")}</option>
                  ))}
                </select>
                {result && (
                  <span className="mt-1 block text-xs font-normal text-fb-muted">
                    {result.lastOdometerKm != null && `${new Intl.NumberFormat(locale).format(result.lastOdometerKm)} km`}
                    {result.status !== "ok" && result.status !== "unchanged" && ` · ${t(`profile.bmw.status.${codeKey(result.status)}`)}`}
                  </span>
                )}
              </label>
            );
          })}
          <label className={labelClass}>{t("profile.bmw.pollsPerDay")}
            <input type="number" min="1" max="24" required value={pollsPerDay} onChange={(event) => setPollsPerDay(event.target.value)} className={fieldClass} />
          </label>
          <p className="text-sm text-fb-muted">{t("profile.bmw.limitHint")}</p>
          {connection.lastPollAt && (
            <p className="text-sm text-fb-muted">
              {t("profile.bmw.lastPoll", { date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(connection.lastPollAt)) })}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" onClick={disconnect} disabled={busy} className={secondaryButton}>{t("profile.bmw.disconnect")}</button>
            <button type="button" onClick={() => run(async () => show(await pollBmwConnection(accessToken)))} disabled={busy} className={secondaryButton}>{t("profile.bmw.pollNow")}</button>
            <button type="submit" disabled={busy} className={primaryButton}>{t("common.save")}</button>
          </div>
        </form>
      )}
    </section>
  );
}
