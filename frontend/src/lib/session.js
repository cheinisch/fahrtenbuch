// Codes, mit denen der Fahrtenbuch-Server eine Sitzung endgültig ablehnt
const REJECTED = new Set([
  "INVALID_REFRESH_TOKEN",
  "INVALID_ACCESS_TOKEN",
  "SESSION_INVALID",
  "UNAUTHORIZED",
]);

/**
 * Hat der Server die Sitzung abgelehnt? Nur dann wird abgemeldet. Netzfehler, 5xx und Antworten
 * ohne bekannten Code (z. B. die Anmeldeseite eines Reverse-Proxys) zählen nicht dazu.
 */
export function isSessionRejected(error) {
  return [400, 401, 403].includes(error?.status) && REJECTED.has(error?.code);
}
