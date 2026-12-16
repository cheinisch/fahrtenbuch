// Gemeinsame Anzeige-Formatierer
import { translate } from "../i18n/translate.js";

// Zeitpunkt mit Uhrzeit, ohne Wert "nie"
export function formatDateTimeOrNever(value) {
  if (!value) {
    return translate("users.never");
  }

  return new Intl.DateTimeFormat(document.documentElement.lang || "de", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

// Kalendertag (YYYY-MM-DD) ohne Zeitzonenverschiebung
export function formatCalendarDate(value, locale) {
  if (!value) return "–";
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium" }).format(new Date(`${value}T00:00:00Z`));
}

export function formatKm(value, locale) {
  if (value == null) return "–";
  return `${Number(value).toLocaleString(locale, { maximumFractionDigits: 1 })} km`;
}
