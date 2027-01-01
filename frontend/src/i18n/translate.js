import { parse as parseJsonc } from "jsonc-parser";
import deJson from "./locales/de/translation.json?raw";
import { LANGUAGE_CODES } from "./languages.js";

// Übersetzungsdateien sind JSONC (Kommentare erlaubt) – daher ?raw + jsonc-parser
// statt Vites JSON-Import.
function loadJsonc(source, file) {
  const errors = [];
  const data = parseJsonc(source, errors, { allowTrailingComma: true });
  if (errors.length) throw new Error(`Invalid translation file ${file} (offset ${errors[0].offset})`);
  return data;
}

// Deutsch ist Referenz und Fallback und immer dabei; die übrigen Sprachen werden erst bei
// Bedarf geladen, statt bei jedem Seitenaufruf alle zwölf Dateien zu laden und zu parsen.
const loaders = import.meta.glob(["./locales/*/translation.json", "!./locales/de/translation.json"], {
  query: "?raw",
  import: "default",
});

const dictionaries = { de: loadJsonc(deJson, "de/translation.json") };

/** Lädt eine Sprache und liefert ihren Code; unbekannte oder nicht ladbare Sprachen ergeben "de". */
export async function loadLanguage(language) {
  if (dictionaries[language]) return language;
  const load = LANGUAGE_CODES.includes(language) && loaders[`./locales/${language}/translation.json`];
  if (!load) return "de";
  try {
    dictionaries[language] = loadJsonc(await load(), `${language}/translation.json`);
    return language;
  } catch (error) {
    console.error(`Sprache ${language} konnte nicht geladen werden:`, error);
    return "de";
  }
}

let activeLanguage = "de";
export function setActiveLanguage(language) {
  activeLanguage = dictionaries[language] ? language : "de";
}

function read(obj, key) {
  return key.split(".").reduce((value, part) => value?.[part], obj);
}

export function translateIn(language, key, paramsOrFallback, fallback) {
  const params = paramsOrFallback && typeof paramsOrFallback === "object" ? paramsOrFallback : {};
  const fb = typeof paramsOrFallback === "string" ? paramsOrFallback : fallback;
  const template = read(dictionaries[language], key) ?? read(dictionaries.de, key) ?? fb ?? key;
  return typeof template === "string"
    ? template.replace(/\{(\w+)\}/g, (_, name) => params[name] ?? `{${name}}`)
    : template;
}

// Für Code außerhalb von React (api/, lib/): nutzt die vom I18nProvider gesetzte Sprache.
export function translate(key, paramsOrFallback, fallback) {
  return translateIn(activeLanguage, key, paramsOrFallback, fallback);
}

// Server-Codes (OAUTH_NOT_LINKED) und DB-Felder (vehicle_id) als camelCase-Key-Segment.
export function codeKey(code) {
  const parts = String(code || "").toLowerCase().split("_").filter(Boolean);
  return parts.map((part, index) => (index ? part[0].toUpperCase() + part.slice(1) : part)).join("");
}
