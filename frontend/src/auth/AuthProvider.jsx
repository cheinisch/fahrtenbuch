import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  getCurrentUser,
  login as loginRequest,
  refresh as refreshRequest,
} from "../api/auth.js";
import { authenticatedFetch, configureApiAuth } from "../api/app.js";
import { scopedStorageKey } from "../lib/basePath.js";
import { isSessionRejected } from "../lib/session.js";

const STORAGE_KEY = scopedStorageKey("fahrtenbuch.auth");
const AuthContext = createContext(null);

function clearStoredAuth() {
  localStorage.removeItem(STORAGE_KEY);
  sessionStorage.removeItem(STORAGE_KEY);
}

function readStoredAuth() {
  const localValue =
    localStorage.getItem(STORAGE_KEY);
  const sessionValue =
    sessionStorage.getItem(STORAGE_KEY);

  const rawValue = localValue || sessionValue;

  if (!rawValue) {
    return null;
  }

  try {
    return JSON.parse(rawValue);
  } catch {
    clearStoredAuth();
    return null;
  }
}

function storeAuth(auth, remember) {
  clearStoredAuth();

  const storage = remember
    ? localStorage
    : sessionStorage;

  storage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      ...auth,
      remember,
    }),
  );
}

function applyTheme(themeMode) {
  const root = document.documentElement;

  if (
    themeMode === "light" ||
    themeMode === "dark"
  ) {
    root.dataset.theme = themeMode;
  } else {
    delete root.dataset.theme;
  }
}

/**
 * Ein Refresh gleichzeitig, auch über mehrere Tabs: sie teilen sich das Refresh-Token im
 * localStorage, und zwei parallele Rotationen würden die ganze Sitzung auf dem Server beenden.
 * Web Locks gibt es nur über HTTPS bzw. localhost, sonst läuft es wie bisher ohne Sperre.
 */
function withRefreshLock(action) {
  return navigator.locks
    ? navigator.locks.request(`${STORAGE_KEY}.refresh`, action)
    : action();
}

/** Tokens erneuern; hat ein anderer Tab das schon getan, dessen Tokens übernehmen. */
function renewStoredAuth(usedAccessToken) {
  return withRefreshLock(async () => {
    const storedAuth = readStoredAuth();

    if (!storedAuth?.refreshToken) {
      return null;
    }

    if (storedAuth.accessToken !== usedAccessToken) {
      return storedAuth;
    }

    const tokens = await refreshRequest(storedAuth.refreshToken);
    const renewedAuth = { ...storedAuth, ...tokens };
    storeAuth(renewedAuth, storedAuth.remember);
    return renewedAuth;
  });
}

export function AuthProvider({ children }) {
  const [auth, setAuthState] = useState(null);
  const [loading, setLoading] = useState(true);
  const authRef = useRef(null);
  const refreshPromiseRef = useRef(null);

  const setAuth = useCallback((next) => {
    authRef.current = next;
    setAuthState(next);
  }, []);

  /**
   * Neue Sitzung. `sessionToken` bleibt bis zur Abmeldung gleich: Die Seiten hängen daran ihre
   * Ladevorgänge auf. Mit dem wechselnden Access-Token lüde jede Seite nach jedem Token-Refresh
   * neu und verwürfe ungespeicherte Eingaben. Das gültige Token setzt api/app.js ein.
   */
  const startSession = useCallback((next) => {
    setAuth({ ...next, sessionToken: next.accessToken });
  }, [setAuth]);

  const endSession = useCallback(() => {
    clearStoredAuth();
    setAuth(null);
  }, [setAuth]);

  useEffect(() => {
    return configureApiAuth({
      resolveAccessToken: (token) => {
        const current = authRef.current;
        return current && current.sessionToken === token ? current.accessToken : token;
      },
      refreshAccessToken: async () => {
        if (!refreshPromiseRef.current) {
          refreshPromiseRef.current = (async () => {
            try {
              const current = authRef.current;
              const renewed = await renewStoredAuth(current?.accessToken);

              if (!renewed) {
                endSession();
                throw new Error("SESSION_EXPIRED");
              }

              if (current && renewed.user?.id === current.user?.id) {
                setAuth({
                  ...authRef.current,
                  accessToken: renewed.accessToken,
                  refreshToken: renewed.refreshToken,
                });
                return renewed.accessToken;
              }

              // In einem anderen Tab hat sich inzwischen jemand anderes angemeldet: Ansicht
              // wechseln, aber die Anfrage des alten Kontos nicht mit dessen Token wiederholen
              startSession(renewed);
              return null;
            } catch (error) {
              // Nur wenn der Server die Sitzung ablehnt: ein Netzfehler, ein Server-Neustart
              // oder ein 401 des Reverse-Proxys meldet niemanden ab
              if (isSessionRejected(error)) {
                endSession();
              }
              throw error;
            } finally {
              refreshPromiseRef.current = null;
            }
          })();
        }

        return refreshPromiseRef.current;
      },
    });
  }, [endSession, setAuth, startSession]);

  useEffect(() => {
    applyTheme(auth?.user?.themeMode || "system");
  }, [auth?.user?.themeMode]);

  useEffect(() => {
    let cancelled = false;

    async function restoreSession() {
      let current = readStoredAuth();

      if (!current) {
        return;
      }

      try {
        let user;
        try {
          user = await getCurrentUser(current.accessToken);
        } catch (error) {
          if (error.status !== 401 || !current.refreshToken) {
            throw error;
          }

          current = await renewStoredAuth(current.accessToken);
          if (!current) {
            return;
          }
          user = await getCurrentUser(current.accessToken);
        }

        if (!cancelled) {
          const restored = { ...current, user };
          storeAuth(restored, restored.remember);
          startSession(restored);
        }
      } catch (error) {
        if (isSessionRejected(error) || !current?.user) {
          clearStoredAuth();
        } else if (!cancelled) {
          // Server gerade nicht erreichbar: mit dem gespeicherten Stand weiterarbeiten
          startSession(current);
        }
      }
    }

    restoreSession().finally(() => {
      if (!cancelled) {
        setLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [startSession]);

  const completeSignIn = useCallback((result, remember) => {
    const nextAuth = { ...result, remember };
    storeAuth(nextAuth, remember);
    startSession(nextAuth);
    return result.user;
  }, [startSession]);

  const signIn = useCallback(async (credentials, remember) => {
    const result = await loginRequest({ ...credentials, remember });
    return completeSignIn(result, remember);
  }, [completeSignIn]);

  const updateUser = useCallback((user) => {
    const current = authRef.current;
    if (!current) {
      return;
    }

    const { sessionToken, ...stored } = { ...current, user };
    storeAuth(stored, current.remember);
    setAuth({ ...stored, sessionToken });
  }, [setAuth]);

  const signOut = useCallback(async () => {
    const sessionToken = authRef.current?.sessionToken;
    try {
      // Mit Token-Refresh: war das Access-Token abgelaufen, bliebe die Sitzung sonst auf dem
      // Server (und in der Geräteliste) bestehen
      if (sessionToken) {
        await authenticatedFetch(sessionToken, "/api/v1/auth/logout", { method: "POST" });
      }
    } catch {
      // Die lokale Sitzung wird trotzdem entfernt.
    } finally {
      endSession();
    }
  }, [endSession]);

  const user = auth?.user || null;
  const accessToken = auth?.sessionToken || null;
  const value = useMemo(
    () => ({
      user,
      accessToken,
      isAuthenticated: Boolean(accessToken && user),
      loading,
      signIn,
      completeSignIn,
      signOut,
      updateUser,
    }),
    [user, accessToken, loading, signIn, completeSignIn, signOut, updateUser],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error(
      "useAuth muss innerhalb des AuthProvider verwendet werden.",
    );
  }

  return context;
}
