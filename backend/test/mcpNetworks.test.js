import assert from "node:assert/strict";
import test from "node:test";

import { checkNetworks, parseNetworkList, resolveClient } from "../src/lib/networks.js";

const list = parseNetworkList;
const rules = (allowed = "", blocked = "") => ({ allowed: list(allowed), blocked: list(blocked) });
const direct = (ip) => resolveClient(ip, undefined, list(""));

test("Adressen und Netze, IPv4, IPv6 und IPv4-mapped", () => {
  const networks = list("192.168.178.25, 10.0.0.0/8 fd00::/8");
  assert.equal(networks.contains("192.168.178.25"), true);
  assert.equal(networks.contains("192.168.178.26"), false);
  assert.equal(networks.contains("::ffff:10.1.2.3"), true);
  assert.equal(networks.contains("fd12::1"), true);
  assert.deepEqual(list("1.2.3.4/33, abc, 10.0.0.0/8/1, 10.0.0.0/").invalid.length, 4);
});

test("Verbotsliste hat Vorrang, Token schränkt nur ein", () => {
  const settings = rules("192.168.178.0/24", "192.168.178.40");
  assert.equal(checkNetworks(direct("192.168.178.10"), settings), null);
  assert.equal(checkNetworks(direct("192.168.178.40"), settings), "blocked");
  assert.equal(checkNetworks(direct("192.168.178.10"), settings, list("192.168.178.11")), "not_allowed");
  assert.equal(checkNetworks(direct("10.0.0.1"), settings, list("10.0.0.1")), "not_allowed");
  assert.equal(checkNetworks(direct("203.0.113.5"), rules()), null);
});

test("X-Forwarded-For nur von vertrauten Proxys", () => {
  const trusted = list("172.18.0.0/16");
  const proxied = resolveClient("172.18.0.5", "192.168.178.10, 203.0.113.9", trusted);
  assert.equal(proxied.ip, "203.0.113.9");
  const spoofed = resolveClient("203.0.113.9", "192.168.178.10", trusted);
  assert.equal(spoofed.ip, "203.0.113.9");
  assert.equal(checkNetworks(spoofed, rules("192.168.178.0/24")), "untrusted_proxy");
  // Nicht eingetragener Proxy im erlaubten Netz darf nicht alle durchlassen
  const unknownProxy = resolveClient("192.168.178.2", "203.0.113.9", list(""));
  assert.equal(checkNetworks(unknownProxy, rules("192.168.178.0/24")), "untrusted_proxy");
});

test("Verbotsliste trifft auch die direkte Gegenstelle (Tunnel)", () => {
  const client = resolveClient("172.18.0.5", "203.0.113.9", list("172.18.0.0/16"));
  assert.equal(checkNetworks(client, rules("", "172.18.0.5")), "blocked");
  assert.equal(checkNetworks(resolveClient("172.18.0.5", "quatsch", list("172.18.0.5")), rules()), "unknown_address");
});
