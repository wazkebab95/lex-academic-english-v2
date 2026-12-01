import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";

globalThis.crypto ||= webcrypto;
const issuer = "https://teamsiuuu.cloudflareaccess.com";
const audience = "retail-student-access-test-audience";
const email = "learner@example.test";
const encoder = new TextEncoder();
const pair = await webcrypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: "SHA-256" },
  true, ["sign", "verify"]
);
const jwk = await webcrypto.subtle.exportKey("jwk", pair.publicKey);
Object.assign(jwk, { kid: "chapter3-test-key", alg: "RS256", use: "sig" });
function b64(value) {
  const bytes = typeof value === "string" ? encoder.encode(value) : new Uint8Array(value);
  let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function decode64(value) {
  const normalised = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalised + "=".repeat((4 - normalised.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}
async function token(overrides = {}, headerOverrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: "RS256", kid: "chapter3-test-key", ...headerOverrides }));
  const claims = b64(JSON.stringify({ iss: issuer, aud: [audience], email, exp: now + 3600, nbf: now - 5, iat: now, ...overrides }));
  const unsigned = header + "." + claims;
  const signature = await webcrypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, pair.privateKey, encoder.encode(unsigned));
  return unsigned + "." + b64(signature);
}
function fakeDb({ enrolled = true, failInsert = false } = {}) {
  const queries = []; const inserts = [];
  return {
    queries, inserts,
    prepare(sql) {
      const statement = { values: [], bind(...values) { this.values = values; return this; },
        async first() {
          queries.push({ sql, values: statement.values });
          if (sql.includes("SELECT l.learner_id,l.email")) return enrolled ? { learner_id: "synthetic-learner-id", email } : null;
          return null;
        },
        async run() {
          queries.push({ sql, values: statement.values });
          if (sql.includes("INSERT INTO student_submissions")) {
            if (failInsert) throw new Error("synthetic D1 failure");
            inserts.push({ sql, values: statement.values });
          }
          return { meta: { changes: 1 } };
        }
      };
      return statement;
    }
  };
}
const validPayload = { answers: { q1: { selected: "A", correct: true } }, total: 8, maximum: 18 };
async function invoke(handler, { db = fakeDb(), jwt, payload = validPayload, settings = {}, accessEmail, origin = "https://lexacademicenglish.co.uk", contentType = "application/json", rawBody, jwksPayload = { keys: [jwk] }, certsStatus = 200 } = {}) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url) === issuer + "/cdn-cgi/access/certs") return new Response(JSON.stringify(jwksPayload), { status: certsStatus });
    throw new Error("Unexpected network request");
  };
  try {
    const headers = { "Content-Type": contentType };
    if (jwt !== null) headers["Cf-Access-Jwt-Assertion"] = jwt || await token();
    if (accessEmail) headers["Cf-Access-Authenticated-User-Email"] = accessEmail;
    if (origin) headers.Origin = origin;
    const body = rawBody !== undefined ? rawBody : payload === undefined ? undefined : JSON.stringify(payload);
    const request = new Request("https://lexacademicenglish.co.uk" + handler.path, { method: "POST", headers, body });
    const response = await handler.fn({ request, env: { CF_ACCESS_TEAM_DOMAIN: issuer, RETAIL_ACCESS_AUD: audience, FEX_DB: db, ...settings } });
    return { status: response.status, body: await response.json(), db };
  } finally { globalThis.fetch = originalFetch; }
}
const handlerPaths = [
  { name: "legacy API path", path: "/api/chapter-3-submit", source: "functions/api/chapter-3-submit.js" },
  { name: "student-protected API path", path: "/students/api/chapter-3-submit", source: "functions/students/api/chapter-3-submit.js" }
];
const handlers = [];
for (const item of handlerPaths) {
  const source = await readFile(new URL("../" + item.source, import.meta.url), "utf8");
  const fn = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  handlers.push({ name: item.name, path: item.path, fn: fn.onRequestPost });
}

for (const handler of handlers) {
  test(handler.name + ": rejects requests without a signed Access token", async () => {
    const r = await invoke(handler, { jwt: null });
    assert.equal(r.status, 401);
    assert.equal(r.db.queries.length, 0);
  });
  test(handler.name + ": fails closed when Access audience configuration is missing", async () => {
    const r = await invoke(handler, { settings: { RETAIL_ACCESS_AUD: "" } });
    assert.equal(r.status, 503);
  });
  test(handler.name + ": rejects an invalid JWT signature", async () => {
    const valid = await token(); const parts = valid.split(".");
    const signature = decode64(parts[2]); signature[0] ^= 1; parts[2] = b64(signature);
    const r = await invoke(handler, { jwt: parts.join(".") });
    assert.equal(r.status, 401);
  });
  test(handler.name + ": rejects a token for the wrong audience", async () => {
    const r = await invoke(handler, { jwt: await token({ aud: ["wrong-audience"] }) });
    assert.equal(r.status, 401);
  });
  test(handler.name + ": rejects expired tokens", async () => {
    const r = await invoke(handler, { jwt: await token({ exp: Math.floor(Date.now() / 1000) - 1 }) });
    assert.equal(r.status, 401);
  });
  test(handler.name + ": rejects a token from a different issuer", async () => {
    const r = await invoke(handler, { jwt: await token({ iss: "https://other-team.cloudflareaccess.com" }) });
    assert.equal(r.status, 401);
  });
  test(handler.name + ": rejects not-before claims more than 60 seconds in the future", async () => {
    const r = await invoke(handler, { jwt: await token({ nbf: Math.floor(Date.now() / 1000) + 120 }) });
    assert.equal(r.status, 401);
  });
  test(handler.name + ": rejects issued-at claims more than 60 seconds in the future", async () => {
    const r = await invoke(handler, { jwt: await token({ iat: Math.floor(Date.now() / 1000) + 120 }) });
    assert.equal(r.status, 401);
  });
  test(handler.name + ": rejects tokens without an expiry claim", async () => {
    const r = await invoke(handler, { jwt: await token({ exp: undefined }) });
    assert.equal(r.status, 401);
  });
  test(handler.name + ": rejects a non-RS256 token header", async () => {
    const r = await invoke(handler, { jwt: await token({}, { alg: "HS256" }) });
    assert.equal(r.status, 401);
  });
  test(handler.name + ": rejects a token whose signing key is not in the JWKS", async () => {
    const r = await invoke(handler, { jwt: await token({}, { kid: "unknown-key" }) });
    assert.equal(r.status, 401);
  });
  test(handler.name + ": fails closed when JWKS verification service is unavailable", async () => {
    const r = await invoke(handler, { certsStatus: 503 });
    assert.equal(r.status, 503);
    assert.equal(r.db.queries.length, 0);
  });
  test(handler.name + ": accepts verified identity without relying on the email header", async () => {
    const db = fakeDb();
    const r = await invoke(handler, { db, jwt: await token() });
    assert.equal(r.status, 200);
    assert.equal(db.inserts.length, 1);
    assert.equal(db.inserts[0].values[1], "synthetic-learner-id");
  });
  test(handler.name + ": rejects a mismatched Access identity header", async () => {
    const r = await invoke(handler, { accessEmail: "different@example.test" });
    assert.equal(r.status, 401);
  });
  test(handler.name + ": rejects cross-origin writes", async () => {
    const r = await invoke(handler, { origin: "https://attacker.example" });
    assert.equal(r.status, 403);
  });
  test(handler.name + ": rejects non-JSON content types", async () => {
    const r = await invoke(handler, { contentType: "text/plain", rawBody: "not json" });
    assert.equal(r.status, 415);
  });
  test(handler.name + ": rejects malformed JSON", async () => {
    const r = await invoke(handler, { rawBody: "{" });
    assert.equal(r.status, 400);
  });
  test(handler.name + ": rejects oversized payloads", async () => {
    const r = await invoke(handler, { rawBody: "x".repeat(16001) });
    assert.equal(r.status, 413);
  });
  test(handler.name + ": rejects invalid score or answer structure", async () => {
    const invalid = [
      { answers: null, total: 8, maximum: 18 },
      { answers: {}, total: 19, maximum: 18 },
      { answers: {}, total: 8, maximum: 17 }
    ];
    for (const payload of invalid) {
      const r = await invoke(handler, { payload });
      assert.equal(r.status, 400);
    }
  });
  test(handler.name + ": rejects accounts without active course enrolment", async () => {
    const r = await invoke(handler, { db: fakeDb({ enrolled: false }) });
    assert.equal(r.status, 403);
    assert.equal(r.db.inserts.length, 0);
  });
  test(handler.name + ": saves a synthetic enrolled learner result using verified identity", async () => {
    const db = fakeDb();
    const r = await invoke(handler, { db, accessEmail: email.toUpperCase(), payload: { ...validPayload, studentEmail: "attacker@example.test" } });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.score, 8);
    assert.equal(r.body.maximum, 18);
    assert.equal(db.inserts.length, 1);
    const insert = db.inserts[0];
    assert.equal(insert.values[1], "synthetic-learner-id");
    assert.equal(insert.values[2], "retail-business-english");
    assert.equal(insert.values[3], "assessment");
    assert.equal(insert.values[7], 8);
    assert.match(insert.values[6], /q1/);
    assert.match(insert.values[11], /retail-chapter-3/);
    assert.ok(insert.values[12]);
  });
  test(handler.name + ": returns a generic error when D1 insert fails", async () => {
    const r = await invoke(handler, { db: fakeDb({ failInsert: true }) });
    assert.equal(r.status, 500);
    assert.equal(r.body.error, "Results could not be saved. Please try again.");
  });
}
test("mirrored Pages Functions files remain identical", async () => {
  const rootLegacy = await readFile(new URL("../functions/api/chapter-3-submit.js", import.meta.url), "utf8");
  const mirrorLegacy = await readFile(new URL("../lexacademicenglish_multipage/functions/api/chapter-3-submit.js", import.meta.url), "utf8");
  const rootProtected = await readFile(new URL("../functions/students/api/chapter-3-submit.js", import.meta.url), "utf8");
  const mirrorProtected = await readFile(new URL("../lexacademicenglish_multipage/functions/students/api/chapter-3-submit.js", import.meta.url), "utf8");
  assert.equal(mirrorLegacy, rootLegacy);
  assert.equal(mirrorProtected, rootProtected);
});
test("Chapter 3 page submits to the student-protected route", async () => {
  const page = await readFile(new URL("../lexacademicenglish_multipage/students/retail/chapter-3.html", import.meta.url), "utf8");
  assert.ok(page.includes("/students/api/chapter-3-submit"));
  assert.ok(!page.includes("fetch('/api/chapter-3-submit'"));
});
