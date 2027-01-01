import { checkNetworks, parseNetworkList, resolveClient } from "../lib/networks.js";

// Netzvorgaben aus der Umgebung (.env)
export function mcpNetworkConfig(env = process.env) {
  const lists = {
    allowed: parseNetworkList(env.MCP_ALLOWED_NETWORKS),
    blocked: parseNetworkList(env.MCP_BLOCKED_NETWORKS),
    trusted: parseNetworkList(env.TRUSTED_PROXIES),
  };
  const names = { allowed: "MCP_ALLOWED_NETWORKS", blocked: "MCP_BLOCKED_NETWORKS", trusted: "TRUSTED_PROXIES" };
  const errors = Object.entries(lists).flatMap(([key, list]) => list.invalid.map((entry) => `${names[key]}: ${entry}`));
  return { ...lists, errors };
}

export const networkConfig = mcpNetworkConfig();

if (networkConfig.errors.length > 0) {
  console.error(`MCP gesperrt – ungültige Netzangaben: ${networkConfig.errors.join(", ")}`);
}

export function requestClient(request, settings = networkConfig) {
  return resolveClient(request.socket?.remoteAddress, request.headers["x-forwarded-for"], settings.trusted);
}

export function networkDenial(client, tokenAllowed = null, settings = networkConfig) {
  // Lieber sperren als mit einer halb gelesenen Liste arbeiten
  if (settings.errors.length > 0) return "configuration_error";
  return checkNetworks(client, settings, tokenAllowed);
}
