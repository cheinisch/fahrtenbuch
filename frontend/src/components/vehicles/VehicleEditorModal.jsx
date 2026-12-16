import {
  Dialog,
  DialogBackdrop,
  DialogPanel,
  DialogTitle,
} from "@headlessui/react";
import { XMarkIcon } from "@heroicons/react/24/outline";
import { useEffect, useState } from "react";
import { useI18n } from "../../i18n/I18nProvider.jsx";
import { codeKey } from "../../i18n/translate.js";
import { getManufacturers, getSkodaConnection, getVehicles } from "../../api/app.js";
import { useAuth } from "../../auth/AuthProvider.jsx";

// Antriebsart je Fahrzeug, siehe Backend vehicles.fuel_type
const FUEL_TYPES = ["petrol", "diesel", "electric", "plugin_hybrid", "gas"];
const SECONDARY_FUEL_TYPES = ["petrol", "diesel", "gas"];

// Auswählbare Hersteller; alles andere läuft über „Anderer“ mit Freitext
// Rückfall, falls die Liste vom Server noch nicht geladen ist
const DEFAULT_MANUFACTURERS = ["BMW", "MINI", "Skoda", "Tesla"];
const OTHER_MANUFACTURER = "other";

function manufacturerState(value, manufacturers = DEFAULT_MANUFACTURERS) {
  const text = (value || "").trim();
  if (!text) return { manufacturer: "", customManufacturer: "" };
  const known = manufacturers.find((name) => name.toLowerCase() === text.toLowerCase().replace("š", "s"));
  return known
    ? { manufacturer: known, customManufacturer: "" }
    : { manufacturer: OTHER_MANUFACTURER, customManufacturer: text };
}

const fieldClass =
  "mt-2 block w-full rounded-lg border border-fb-border bg-fb-surface px-3 py-2.5 text-sm text-fb-text outline-none transition focus:border-fb-accent focus:ring-2 focus:ring-fb-accent-soft";

function initialState(vehicle) {
  return {
    name: vehicle?.name || "",
    ...manufacturerState(vehicle?.manufacturer),
    model: vehicle?.model || "",
    licensePlate: vehicle?.licensePlate || "",
    vin: vehicle?.vin || "",
    odometerKm: vehicle?.odometerKm ?? "",
    color: vehicle?.color || "",
    bluetoothMac: vehicle?.bluetoothMac || "",
    notes: vehicle?.notes || "",
    isDefault: Boolean(vehicle?.isDefault),
    fuelType: vehicle?.fuelType || "",
    secondaryFuelType: vehicle?.secondaryFuelType || "",
    acquisitionType: vehicle?.acquisitionType || (vehicle?.isLeased ? "leasing" : "owned"),
    leaseStartDate: vehicle?.leaseStartDate?.slice?.(0, 10) || "",
    leaseEndDate: vehicle?.leaseEndDate?.slice?.(0, 10) || "",
    leaseIncludedKm: vehicle?.leaseIncludedKm ?? "",
    leaseExcessToleranceKm: vehicle?.leaseExcessToleranceKm ?? "",
    leaseShortfallToleranceKm: vehicle?.leaseShortfallToleranceKm ?? "",
    leaseExcessRateEur: vehicle?.leaseExcessRateEur ?? "",
    leaseShortfallRateEur: vehicle?.leaseShortfallRateEur ?? "",
    businessReimbursementRateEur: vehicle?.businessReimbursementRateEur ?? "",
  };
}

export default function VehicleEditorModal({
  open,
  vehicle,
  saving,
  onClose,
  onSubmit,
}) {
  const { t } = useI18n();
  const [form, setForm] = useState(initialState(vehicle));
  const [error, setError] = useState("");
  const { accessToken } = useAuth();
  // Fahrgestellnummern aus der Škoda-API-Verbindung zum Zuordnen
  const [skoda, setSkoda] = useState({ vins: [], vehicles: [] });
  const normalizedVin = form.vin.replace(/\s/g, "").toUpperCase();

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    Promise.all([getSkodaConnection(accessToken), getVehicles(accessToken)])
      .then(([connection, vehicles]) => {
        if (active) setSkoda({ vins: connection.vins || [], vehicles: vehicles.filter((entry) => entry.isOwner) });
      })
      .catch(() => {});
    return () => { active = false; };
  }, [open, accessToken]);

  const [manufacturers, setManufacturers] = useState(DEFAULT_MANUFACTURERS);
  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    getManufacturers(accessToken)
      .then((value) => {
        if (!active) return;
        const names = value.manufacturers.map((entry) => entry.name);
        setManufacturers(names);
        setForm((current) => (current.manufacturer === OTHER_MANUFACTURER
          ? { ...current, ...manufacturerState(current.customManufacturer, names) }
          : current));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [open, accessToken]);

  const usedBy = (vin) => skoda.vehicles.find((entry) => entry.id !== vehicle?.id
    && (entry.vin || "").replace(/\s/g, "").toUpperCase() === vin);

  useEffect(() => {
    if (open) {
      setForm(initialState(vehicle));
      setError("");
    }
  }, [open, vehicle]);

  function update(name, value) {
    setForm((current) => ({ ...current, [name]: value }));
  }

  async function submit(event) {
    event.preventDefault();
    setError("");

    if (!form.name.trim()) {
      setError(t("vehicleEditor.nameRequired"));
      return;
    }

    const payload = {
      name: form.name.trim(),
      manufacturer: (form.manufacturer === OTHER_MANUFACTURER ? form.customManufacturer.trim() : form.manufacturer) || null,
      model: form.model.trim() || null,
      licensePlate: form.licensePlate.trim() || null,
      vin: form.vin.trim() || null,
      odometerKm:
        form.odometerKm === "" ? null : Number(form.odometerKm),
      color: form.color.trim() || null,
      bluetoothMac: form.bluetoothMac.trim() || null,
      notes: form.notes.trim() || null,
      isDefault: form.isDefault,
      fuelType: form.fuelType || null,
      // Nur der Verbrenner eines Plug-in-Hybriden hat eine zweite Kraftstoffart
      secondaryFuelType: form.fuelType === "plugin_hybrid" ? form.secondaryFuelType || null : null,
      acquisitionType: form.acquisitionType,
      leaseStartDate: form.acquisitionType !== "owned" && form.leaseStartDate ? form.leaseStartDate : null,
      leaseEndDate: form.acquisitionType !== "owned" && form.leaseEndDate ? form.leaseEndDate : null,
      leaseIncludedKm: form.acquisitionType !== "owned" && form.leaseIncludedKm !== "" ? Number(form.leaseIncludedKm) : null,
      leaseExcessToleranceKm: form.acquisitionType !== "owned" && form.leaseExcessToleranceKm !== "" ? Number(form.leaseExcessToleranceKm) : null,
      leaseShortfallToleranceKm: form.acquisitionType !== "owned" && form.leaseShortfallToleranceKm !== "" ? Number(form.leaseShortfallToleranceKm) : null,
      leaseExcessRateEur: form.acquisitionType !== "owned" && form.leaseExcessRateEur !== "" ? Number(form.leaseExcessRateEur) : null,
      leaseShortfallRateEur: form.acquisitionType !== "owned" && form.leaseShortfallRateEur !== "" ? Number(form.leaseShortfallRateEur) : null,
      businessReimbursementRateEur: form.businessReimbursementRateEur === "" ? null : Number(String(form.businessReimbursementRateEur).replace(",", ".")),
    };

    const contractStarted = form.acquisitionType !== "owned" && (form.leaseStartDate || form.leaseEndDate || form.leaseIncludedKm !== "");
    if (contractStarted && (!form.leaseStartDate || !form.leaseEndDate || !payload.leaseIncludedKm)) {
      setError(t("vehicleEditor.contractIncomplete"));
      return;
    }
    if (contractStarted && form.leaseEndDate <= form.leaseStartDate) {
      setError(t("vehicleEditor.contractDateOrder"));
      return;
    }

    try {
      await onSubmit(payload);
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : t("vehicleEditor.saveFailed"),
      );
    }
  }

  return (
    <Dialog open={open} onClose={saving ? () => {} : onClose} className="relative z-[70]">
      <DialogBackdrop className="fixed inset-0 bg-black/60 backdrop-blur-sm" />
      <div className="fixed inset-0 overflow-y-auto p-4 sm:p-6">
        <div className="flex min-h-full items-center justify-center">
          <DialogPanel className="w-full max-w-3xl overflow-hidden rounded-2xl border border-fb-border bg-fb-main shadow-2xl">
            <header className="flex items-start justify-between border-b border-fb-border px-5 py-4 sm:px-6">
              <div>
                <DialogTitle className="text-xl font-bold">
                  {vehicle ? t("vehicleEditor.edit") : t("vehicleEditor.create")}
                </DialogTitle>
                <p className="mt-1 text-sm text-fb-muted">
                  {t("vehicleEditor.ownerHint")}
                </p>
              </div>
              <button type="button" onClick={onClose} disabled={saving} className="rounded-lg p-2 text-fb-muted hover:bg-fb-surface hover:text-fb-text disabled:opacity-50">
                <span className="sr-only">{t("common.close")}</span>
                <XMarkIcon className="size-5" />
              </button>
            </header>

            <form onSubmit={submit}>
              <div className="space-y-5 p-5 sm:p-6">
                {error && <div className="rounded-lg border border-fb-danger px-3 py-2 text-sm text-fb-danger">{error}</div>}
                <div className="grid gap-5 sm:grid-cols-2">
                  <label className="text-sm font-medium">{t("vehicleEditor.name")}<input value={form.name} onChange={(e) => update("name", e.target.value)} required maxLength={120} className={fieldClass} placeholder={t("vehicleEditor.nameExample")} /></label>
                  <label className="text-sm font-medium">{t("vehicleEditor.plate")}<input value={form.licensePlate} onChange={(e) => update("licensePlate", e.target.value)} maxLength={64} className={fieldClass} placeholder="RÜD-AB 123" /></label>
                  <label className="text-sm font-medium">{t("vehicleEditor.manufacturer")}
                    <select value={form.manufacturer} onChange={(e) => update("manufacturer", e.target.value)} className={fieldClass}>
                      <option value="">{t("vehicleEditor.manufacturerNone")}</option>
                      {manufacturers.map((name) => <option key={name} value={name}>{name}</option>)}
                      <option value={OTHER_MANUFACTURER}>{t("vehicleEditor.manufacturerOther")}</option>
                    </select>
                  </label>
                  {form.manufacturer === OTHER_MANUFACTURER && (
                    <label className="text-sm font-medium">{t("vehicleEditor.manufacturerCustom")}<input value={form.customManufacturer} onChange={(e) => update("customManufacturer", e.target.value)} maxLength={120} className={fieldClass} /></label>
                  )}
                  <label className="text-sm font-medium">{t("vehicleEditor.model")}<input value={form.model} onChange={(e) => update("model", e.target.value)} maxLength={120} className={fieldClass} /></label>
                  <label className="text-sm font-medium">{t("vehicleEditor.odometer")}<input type="number" min="0" step="0.1" value={form.odometerKm} onChange={(e) => update("odometerKm", e.target.value)} className={fieldClass} /></label>
                  <label className="text-sm font-medium">{t("vehicleEditor.color")}<input value={form.color} onChange={(e) => update("color", e.target.value)} maxLength={64} className={fieldClass} /></label>
                  <label className="text-sm font-medium">{t("vehicleEditor.fuelType")}
                    <select value={form.fuelType} onChange={(e) => update("fuelType", e.target.value)} className={fieldClass}>
                      <option value="">{t("vehicleEditor.fuelTypeNone")}</option>
                      {FUEL_TYPES.map((type) => <option key={type} value={type}>{t(`vehicleEditor.fuelTypes.${codeKey(type)}`)}</option>)}
                    </select>
                  </label>
                  {form.fuelType === "plugin_hybrid" && (
                    <label className="text-sm font-medium">{t("vehicleEditor.secondaryFuelType")}
                      <select value={form.secondaryFuelType} onChange={(e) => update("secondaryFuelType", e.target.value)} className={fieldClass}>
                        <option value="">{t("vehicleEditor.fuelTypeNone")}</option>
                        {SECONDARY_FUEL_TYPES.map((type) => <option key={type} value={type}>{t(`vehicleEditor.fuelTypes.${type}`)}</option>)}
                      </select>
                    </label>
                  )}
                  <label className="text-sm font-medium">{t("vehicleEditor.vin")}<input value={form.vin} onChange={(e) => update("vin", e.target.value)} maxLength={64} className={fieldClass} /></label>
                  {skoda.vins.length > 0 && (
                    <label className="text-sm font-medium">{t("vehicleEditor.skodaLink")}
                      <select value={skoda.vins.includes(normalizedVin) ? normalizedVin : ""} onChange={(e) => update("vin", e.target.value)} className={fieldClass}>
                        <option value="">{t("vehicleEditor.skodaLinkNone")}</option>
                        {skoda.vins.map((vin) => {
                          const other = usedBy(vin);
                          return <option key={vin} value={vin} disabled={Boolean(other)}>{other ? `${vin} (${other.name})` : vin}</option>;
                        })}
                      </select>
                    </label>
                  )}
                  <label className="text-sm font-medium">{t("vehicleEditor.bluetooth")}<input value={form.bluetoothMac} onChange={(e) => update("bluetoothMac", e.target.value)} maxLength={64} className={fieldClass} placeholder="AA:BB:CC:DD:EE:FF" /></label>
                </div>
                <div className="rounded-xl border border-fb-border bg-fb-surface p-4">
                  <label className="block text-sm font-semibold">{t("vehicleEditor.acquisition")}
                    <select value={form.acquisitionType} onChange={(e) => update("acquisitionType", e.target.value)} className={fieldClass}>
                      <option value="owned">{t("vehicleEditor.owned")}</option>
                      <option value="leasing">{t("vehicleEditor.leasing")}</option>
                      <option value="financing">{t("vehicleEditor.financing")}</option>
                    </select>
                  </label>
                  {form.acquisitionType !== "owned" && <>
                    <p className="mt-3 text-xs text-fb-muted">{t("vehicleEditor.contractHint")}</p>
                    <div className="mt-4 grid gap-4 sm:grid-cols-3">
                      <label className="text-sm font-medium">{t("vehicleEditor.contractStart")}<input type="date" value={form.leaseStartDate} onChange={(e) => update("leaseStartDate", e.target.value)} className={fieldClass} /></label>
                      <label className="text-sm font-medium">{t("vehicleEditor.contractEnd")}<input type="date" value={form.leaseEndDate} min={form.leaseStartDate || undefined} onChange={(e) => update("leaseEndDate", e.target.value)} className={fieldClass} /></label>
                      <label className="text-sm font-medium">{t("vehicleEditor.kmLimit")}<input type="number" min="1" step="1" value={form.leaseIncludedKm} onChange={(e) => update("leaseIncludedKm", e.target.value)} className={fieldClass} placeholder={t("vehicleEditor.kmExample")} /></label>
                    </div>
                    {form.acquisitionType !== "owned" && <div className="mt-4 grid gap-4 sm:grid-cols-2">
                      <label className="text-sm font-medium">{t("vehicleEditor.excessTolerance")}<input type="number" min="0" step="1" value={form.leaseExcessToleranceKm} onChange={(e) => update("leaseExcessToleranceKm", e.target.value)} className={fieldClass} /></label>
                      <label className="text-sm font-medium">{t("vehicleEditor.shortfallTolerance")}<input type="number" min="0" step="1" value={form.leaseShortfallToleranceKm} onChange={(e) => update("leaseShortfallToleranceKm", e.target.value)} className={fieldClass} /></label>
                      <label className="text-sm font-medium">{t("vehicleEditor.excessRate")}<input type="number" min="0" step="0.0001" value={form.leaseExcessRateEur} onChange={(e) => update("leaseExcessRateEur", e.target.value)} className={fieldClass} /></label>
                      <label className="text-sm font-medium">{t("vehicleEditor.shortfallRate")}<input type="number" min="0" step="0.0001" value={form.leaseShortfallRateEur} onChange={(e) => update("leaseShortfallRateEur", e.target.value)} className={fieldClass} /></label>
                    </div>}
                  </>}
                </div>
                <div className="rounded-xl border border-fb-border bg-fb-surface p-4">
                  <div className="text-sm font-semibold">{t("vehicleEditor.businessTrips")}</div>
                  <p className="mt-1 text-xs text-fb-muted">{t("vehicleEditor.reimbursementHint")}</p>
                  <label className="mt-3 block text-sm font-medium sm:max-w-xs">{t("vehicleEditor.reimbursementRate")}<input type="number" min="0" step="0.01" value={form.businessReimbursementRateEur} onChange={(e) => update("businessReimbursementRateEur", e.target.value)} className={fieldClass} placeholder={t("vehicleEditor.reimbursementExample")} /></label>
                </div>
                <label className="block text-sm font-medium">{t("vehicleEditor.notes")}<textarea value={form.notes} onChange={(e) => update("notes", e.target.value)} rows={3} className={fieldClass} /></label>
                <label className="flex items-start gap-3 rounded-lg border border-fb-border bg-fb-surface p-4">
                  <input type="checkbox" checked={form.isDefault} onChange={(e) => update("isDefault", e.target.checked)} className="mt-0.5 size-4 accent-[var(--color-accent)]" />
                  <span><span className="block text-sm font-semibold">{t("vehicleEditor.default")}</span><span className="mt-1 block text-xs text-fb-muted">{t("vehicleEditor.defaultHint")}</span></span>
                </label>
              </div>
              <footer className="flex justify-end gap-3 border-t border-fb-border bg-fb-surface px-5 py-4 sm:px-6">
                <button type="button" onClick={onClose} disabled={saving} className="rounded-lg border border-fb-border px-4 py-2.5 text-sm font-semibold">{t("common.cancel")}</button>
                <button type="submit" disabled={saving} className="rounded-lg bg-fb-accent px-4 py-2.5 text-sm font-semibold text-fb-accent-text hover:bg-fb-accent-secondary disabled:opacity-60">{saving ? t("common.saving") : t("vehicleEditor.save")}</button>
              </footer>
            </form>
          </DialogPanel>
        </div>
      </div>
    </Dialog>
  );
}
