import net from "node:net";

// Netzlisten für den MCP-Zugang: einzelne Adressen oder CIDR, IPv4 und IPv6.

/** "::ffff:192.0.2.1" → "192.0.2.1"; ungültige Werte → null. */
export function normalizeIp(value) {
  let ip = String(value || "").trim().replace(/^\[|\]$/g, "").split("%")[0];
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) ip = mapped[1];
  return net.isIP(ip) ? ip : null;
}

function parseEntry(entry) {
  const [address, prefixText, ...rest] = entry.split("/");
  const ip = normalizeIp(address);
  if (!ip || rest.length > 0) return null;
  const family = net.isIP(ip) === 4 ? "ipv4" : "ipv6";
  const maximum = family === "ipv4" ? 32 : 128;
  if (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText)) return null;
  const prefix = prefixText === undefined ? maximum : Number(prefixText);
  return prefix <= maximum ? { ip, prefix, family } : null;
}

/** Liste aus Text ("a, b/24") oder Array; `invalid` enthält nicht lesbare Einträge. */
export function parseNetworkList(value) {
  const entries = (Array.isArray(value) ? value : String(value || "").split(/[,;\s]+/))
    .map((entry) => String(entry).trim())
    .filter(Boolean);
  const list = new net.BlockList();
  const invalid = [];
  for (const entry of entries) {
    const parsed = parseEntry(entry);
    if (parsed) list.addSubnet(parsed.ip, parsed.prefix, parsed.family);
    else invalid.push(entry);
  }
  return {
    entries,
    invalid,
    empty: entries.length === 0,
    contains(ip) {
      const normalized = normalizeIp(ip);
      return Boolean(normalized) && list.check(normalized, net.isIP(normalized) === 4 ? "ipv4" : "ipv6");
    },
  };
}

/**
 * Client-Adresse hinter Reverse-Proxys. X-Forwarded-For zählt nur, soweit die jeweils
 * vorherige Station in `trusted` steht (von rechts nach links gelesen).
 * `hops` sind alle belegten Stationen: Gegenstelle, Proxys, Client.
 */
export function resolveClient(peerAddress, forwardedFor, trusted) {
  const peer = normalizeIp(peerAddress);
  const chain = String(forwardedFor || "").split(",").map((value) => value.trim()).filter(Boolean);
  const hops = [peer];
  let client = peer;
  while (client && chain.length > 0 && trusted.contains(client)) {
    client = normalizeIp(chain.pop());
    hops.push(client);
  }
  return {
    ip: client,
    hops,
    // Weitergeleitet, aber die Gegenstelle ist kein bekannter Proxy: Client-Adresse unbekannt
    unverifiedForward: Boolean(String(forwardedFor || "").trim()) && !trusted.contains(peer),
  };
}

/**
 * Netzprüfung: Verbotsliste (jede Station) vor Erlaubtliste und Token-Adressen (Client).
 * Liefert null oder den Ablehnungsgrund.
 */
export function checkNetworks(client, { allowed, blocked }, tokenAllowed = null) {
  if (!client.ip || client.hops.includes(null)) return "unknown_address";
  if (client.hops.some((hop) => blocked.contains(hop))) return "blocked";
  const restrictions = [allowed, tokenAllowed].filter((list) => list && !list.empty);
  if (restrictions.length === 0) return null;
  if (client.unverifiedForward) return "untrusted_proxy";
  return restrictions.every((list) => list.contains(client.ip)) ? null : "not_allowed";
}
