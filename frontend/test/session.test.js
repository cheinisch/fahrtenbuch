import assert from "node:assert/strict";
import test from "node:test";

import { isSessionRejected } from "../src/lib/session.js";

test("nur eine Ablehnung des Servers beendet die Sitzung", () => {
  assert.equal(isSessionRejected({ status: 401, code: "INVALID_REFRESH_TOKEN" }), true);
  assert.equal(isSessionRejected({ status: 401, code: "SESSION_INVALID" }), true);
});

test("Netzfehler, Serverfehler und Proxy-Antworten melden nicht ab", () => {
  assert.equal(isSessionRejected(new TypeError("Failed to fetch")), false);
  assert.equal(isSessionRejected({ status: 502, code: "REQUEST_FAILED" }), false);
  assert.equal(isSessionRejected({ status: 401, code: "REQUEST_FAILED" }), false);
  assert.equal(isSessionRejected(undefined), false);
});
