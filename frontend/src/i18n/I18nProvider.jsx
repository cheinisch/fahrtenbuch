import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { getPublicLanguageSettings } from "../api/app.js";
import { useAuth } from "../auth/AuthProvider.jsx";
import { languageLocale } from "./languages.js";
import { loadLanguage, setActiveLanguage, translateIn } from "./translate.js";

const I18nContext = createContext(null);

export function I18nProvider({ children }) {
  const { isAuthenticated, user } = useAuth();
  const [language, setLoadedLanguage] = useState("de");
  const [ready, setReady] = useState(false);
  const requestRef = useRef(0);
  // Angemeldet: Sprache aus dem Profil (users.locale); sonst Standard des Admins
  const userLocale = isAuthenticated ? user?.locale : null;

  // Erst umschalten, wenn die Übersetzung geladen ist; die zuletzt gewählte Sprache gewinnt
  const setLanguage = useCallback(async (wanted) => {
    const request = ++requestRef.current;
    const loaded = await loadLanguage(wanted);
    if (request !== requestRef.current) return;
    setLoadedLanguage(loaded);
    setReady(true);
  }, []);

  useEffect(() => {
    if (userLocale) {
      setLanguage(userLocale);
      return undefined;
    }
    let active = true;
    getPublicLanguageSettings()
      .then((settings) => settings?.defaultLanguage || "de", () => "de")
      .then((wanted) => { if (active) setLanguage(wanted); });
    return () => { active = false; };
  }, [userLocale, setLanguage]);

  useEffect(() => { document.documentElement.lang = language; }, [language]);
  setActiveLanguage(language);

  const locale = languageLocale(language);
  const value = useMemo(() => ({
    language,
    locale,
    setLanguage,
    t: (key, paramsOrFallback, fallback) => translateIn(language, key, paramsOrFallback, fallback),
    number: (input, options) => new Intl.NumberFormat(locale, options).format(input),
    date: (input, options) => new Intl.DateTimeFormat(locale, options).format(input instanceof Date ? input : new Date(input)),
  }), [language, locale, setLanguage]);

  // Beim Start mit gespeicherter Sitzung kurz warten, statt erst deutsche Texte zu zeigen
  if (!ready && userLocale && userLocale !== language) return null;

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n requires I18nProvider");
  return value;
}
