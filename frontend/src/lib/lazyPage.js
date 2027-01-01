import { lazy } from "react";

const RELOAD_KEY = "fahrtenbuch.chunkReload";

/**
 * Seite nachladen. Nach einem Server-Update gibt es die alten Dateien nicht mehr; ein noch
 * offener Tab lädt dann einmal neu. Schlägt es danach wieder fehl, zeigt ErrorBoundary den Fehler.
 */
export function lazyPage(load) {
  return lazy(async () => {
    try {
      const page = await load();
      try { sessionStorage.removeItem(RELOAD_KEY); } catch { /* ohne Speicher kein Merker */ }
      return page;
    } catch (error) {
      let reloaded = true;
      try {
        reloaded = sessionStorage.getItem(RELOAD_KEY) === "1";
        sessionStorage.setItem(RELOAD_KEY, "1");
      } catch { /* ohne Speicher nicht neu laden, sonst droht eine Schleife */ }
      if (reloaded) throw error;
      window.location.reload();
      return new Promise(() => {});
    }
  });
}
