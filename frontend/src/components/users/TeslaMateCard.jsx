import { useEffect, useState } from "react";

import { useI18n } from "../../i18n/I18nProvider.jsx";
import {
  deleteTeslamateConnection,
  getTeslamateConnection,
  getVehicles,
  saveTeslamateConnection,
  syncTeslamateConnection,
} from "../../api/app.js";

const fieldClass =
  "mt-2 block w-full rounded-lg border border-fb-border bg-fb-surface px-3 py-2.5 text-sm text-fb-text outline-none transition focus:border-fb-accent focus:ring-2 focus:ring-fb-accent-soft";
const labelClass = "block text-sm font-medium text-fb-text";
const primaryButton =
  "rounded-lg bg-fb-accent px-4 py-2.5 text-sm font-semibold text-fb-accent-text disabled:opacity-60";
const secondaryButton =
  "rounded-lg border border-fb-border px-4 py-2.5 text-sm font-semibold hover:border-fb-accent disabled:opacity-60";

/** Fahrten aus TeslaMate über TeslaMateApi importieren. */
export default function TeslaMateCard({ accessToken }) {
  const { t, locale } = useI18n();
  const [connection, setConnection] = useState(null);
  const [vehicles, setVehicles] = useState([]);
  const [form, setForm] = useState({ baseUrl: "", username: "", secret: "", importFrom: "", assignments: {} });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function show(value) {
    setConnection(value);
    setForm({
      baseUrl: value.baseUrl || "",
      username: value.username || "",
      secret: "",
      importFrom: value.importFrom || "",
      assignments: Object.fromEntries((value.cars || []).map((car) => [car.carId, car.vehicleId || ""])),
    });
  }

  useEffect(() => {
    let active = true;
    getTeslamateConnection(accessToken)
      .then((value) => { if (active) show(value); })
      .catch((loadError) => { if (active) setError(loadError.message); });
    getVehicles(accessToken)
      .then((value) => { if (active) setVehicles(value.filter((vehicle) => vehicle.isOwner)); })
      .catch(() => {});
    return () => { active = false; };
  }, [accessToken]);

  async function run(action) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (actionError) {
      setError(actionError.message);
    } finally {
      setBusy(false);
    }
  }

  function save(event) {
    event.preventDefault();
    const connected = connection?.connected && connection.baseUrl === form.baseUrl;
    run(async () => show(await saveTeslamateConnection(accessToken, {
      baseUrl: form.baseUrl.trim(),
      username: form.username.trim() || null,
      secret: form.secret || null,
      importFrom: form.importFrom || null,
      // Beim ersten Verbinden ordnet der Server über die Fahrgestellnummer zu
      ...(connected ? { assignments: form.assignments } : {}),
    })));
  }

  function disconnect() {
    if (!window.confirm(t("profile.teslamate.disconnectConfirm"))) return;
    run(async () => {
      await deleteTeslamateConnection(accessToken);
      show({ connected: false });
    });
  }

  const set = (name) => (event) => setForm((previous) => ({ ...previous, [name]: event.target.value }));
  const lastError = error || connection?.lastError;

  return (
    <section className="rounded-xl border border-fb-border bg-fb-main p-[22px]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold">TeslaMate</h2>
        {connection?.connected && (
          <span className="rounded-lg bg-fb-accent-soft px-2.5 py-1.5 text-sm font-semibold text-fb-accent">✓ {t("profile.teslamate.connected")}</span>
        )}
      </div>
      <p className="mt-1 text-sm text-fb-muted">{t("profile.teslamate.description")}</p>
      {lastError && <div role="alert" className="mt-3 rounded-xl border border-fb-danger px-4 py-3 text-sm text-fb-danger">{lastError}</div>}

      <form onSubmit={save} className="mt-4 space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <label className={labelClass}>{t("profile.teslamate.url")}
            <input type="url" required value={form.baseUrl} onChange={set("baseUrl")} placeholder="https://teslamateapi.example.com" className={fieldClass} />
          </label>
          <label className={labelClass}>{t("profile.teslamate.importFrom")}
            <input type="date" value={form.importFrom} onChange={set("importFrom")} className={fieldClass} />
          </label>
          <label className={labelClass}>{t("profile.teslamate.username")}
            <input value={form.username} onChange={set("username")} autoComplete="off" maxLength={200} className={fieldClass} />
          </label>
          <label className={labelClass}>{t("profile.teslamate.secret")}
            <input type="password" value={form.secret} onChange={set("secret")} autoComplete="new-password" placeholder={connection?.hasSecret ? "••••••••" : ""} className={fieldClass} />
          </label>
        </div>
        <p className="text-sm text-fb-muted">{t("profile.teslamate.authHint")}</p>

        {connection?.connected && connection.cars.map((car) => (
          <label key={car.carId} className={labelClass}>{t("profile.teslamate.assign", { car: car.name })}
            <select
              value={form.assignments[car.carId] || ""}
              onChange={(event) => setForm((previous) => ({ ...previous, assignments: { ...previous.assignments, [car.carId]: event.target.value } }))}
              className={fieldClass}
            >
              <option value="">{t("profile.teslamate.assignNone")}</option>
              {vehicles.map((vehicle) => (
                <option key={vehicle.id} value={vehicle.id}>{[vehicle.name, vehicle.licensePlate].filter(Boolean).join(" · ")}</option>
              ))}
            </select>
          </label>
        ))}

        {connection?.lastSyncAt && (
          <p className="text-sm text-fb-muted">
            {t("profile.teslamate.lastSync", {
              date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(connection.lastSyncAt)),
              imported: connection.lastResult?.imported ?? 0,
              matched: connection.lastResult?.matched ?? 0,
            })}
          </p>
        )}

        <div className="flex flex-wrap justify-end gap-3">
          {connection?.connected && (
            <>
              <button type="button" onClick={disconnect} disabled={busy} className={secondaryButton}>{t("profile.teslamate.disconnect")}</button>
              <button type="button" onClick={() => run(async () => show(await syncTeslamateConnection(accessToken)))} disabled={busy} className={secondaryButton}>{t("profile.teslamate.syncNow")}</button>
            </>
          )}
          <button type="submit" disabled={busy || !connection} className={primaryButton}>{t("common.save")}</button>
        </div>
      </form>
    </section>
  );
}
