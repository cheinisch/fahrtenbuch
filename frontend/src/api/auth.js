import { translate } from "../i18n/translate.js";
import { withBasePath } from "../lib/basePath.js";
export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function request(path, options = {}) {
  const response = await fetch(withBasePath(path), {
    ...options,
    headers: {
      Accept: "application/json",
      ...(options.body
        ? { "Content-Type": "application/json" }
        : {}),
      ...options.headers,
    },
  });

  const body = await response.json().catch(() => null);

  if (!response.ok) {
    // Server liefert { error: "CODE", message }; ältere Form { error: { code, message } } weiter unterstützen
    const code = typeof body?.error === "string" ? body.error : body?.error?.code;
    throw new ApiError(
      body?.message || body?.error?.message || translate("common.requestFailed"),
      response.status,
      code || "REQUEST_FAILED",
    );
  }

  return body;
}

export function getAuthMethods() {
  return request("/api/v1/auth/methods");
}

export function getOAuthProviders() {
  return request("/api/v1/auth/oauth/providers");
}

export function startOAuthLogin(provider) {
  return request(`/api/v1/auth/oauth/${encodeURIComponent(provider)}/login`, {
    method: "POST",
    credentials: "same-origin",
  });
}

const DEVICE_ID_KEY = "fahrtenbuch.deviceId";

function randomUuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

// Stabile Kennung dieses Browsers: ein Browser bleibt ein Gerät in der Geräteliste,
// statt bei jedem Login einen neuen Eintrag anzulegen
function webDeviceId() {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      // randomUUID gibt es nur über HTTPS bzw. localhost; ohne Kennung entstünde bei jeder
      // Anmeldung über HTTP ein neues Gerät
      id = crypto.randomUUID?.() ?? randomUuid();
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

export function exchangeOAuthTicket(ticket, totpCode, remember = true) {
  return request("/api/v1/auth/oauth/exchange", {
    method: "POST",
    body: JSON.stringify({
      ticket,
      totpCode: totpCode || null,
      deviceId: webDeviceId(),
      deviceName: "Webbrowser",
      platform: navigator.userAgentData?.platform || navigator.platform || "web",
      remember,
    }),
  });
}

export function login(credentials) {
  return request("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({
      email: credentials.email,
      password: credentials.password,
      totpCode: credentials.totpCode || null,
      deviceId: webDeviceId(),
      deviceName: "Webbrowser",
      remember: credentials.remember ?? true,
    }),
  });
}

export function refresh(refreshToken) {
  return request("/api/v1/auth/refresh", {
    method: "POST",
    body: JSON.stringify({ refreshToken }),
  });
}

export function getCurrentUser(accessToken) {
  return request("/api/v1/users/me", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
}

export function getPasskeyLoginOptions() {
  return request("/api/v1/auth/passkeys/login/options", {
    method: "POST",
  });
}

export function verifyPasskeyLogin(credential, remember = true) {
  return request("/api/v1/auth/passkeys/login/verify", {
    method: "POST",
    body: JSON.stringify({
      ...credential,
      deviceId: webDeviceId(),
      deviceName: "Webbrowser",
      platform: navigator.userAgentData?.platform || navigator.platform || "web",
      remember,
    }),
  });
}

export function requestPasswordReset(email) {
  return request("/api/v1/auth/password/forgot", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export function resetPassword(token, password) {
  return request("/api/v1/auth/password/reset", {
    method: "POST",
    body: JSON.stringify({ token, password }),
  });
}
