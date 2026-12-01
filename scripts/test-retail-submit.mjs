import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

globalThis.crypto ||= webcrypto;
const { onRequestPost } = await import("../functions/students/retail/submit.js");
const instructorEmail = "tutor@example.com";
const accessToken = "b".repeat(64);
const defaultPayload = { consentToSubmit: true, correct: 3, total: 4, role: "Buying / procurement", missedTopics: "Supplier lead times" };
function fakeDb() {
  const calls = [];
  return { calls, prepare(sql) { const statement = { values: [], bind(...values) { this.values = values; return this; },
    async first() { calls.push({ sql, values: this.values }); return sql.includes("FROM student_access_tokens") ? { learner_id: "learner-1", email: "student@example.com", course_id: "*" } : null; },
    async run() { calls.push({ sql, values: this.values }); return { success: true, meta: { changes: 1 } }; } }; return statement; } };
}
async function invoke({ payload = defaultPayload, token = accessToken, env = {}, contentType = "application/json", origin = "https://lexacademicenglish.co.uk", resendStatus = 200, db = fakeDb() } = {}) {
  const originalFetch = globalThis.fetch;
  let sentEmail = null;
  globalThis.fetch = async (input, init = {}) => {
    if (String(input) === "https://api.resend.com/emails") {
      sentEmail = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: "test-email-id" }), { status: resendStatus, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected outbound request: " + String(input));
  };
  try {
    const headers = { "Content-Type": contentType };
    if (origin) headers.Origin = origin;
    if (token) headers["X-Student-Access-Token"] = token;
    const body = typeof payload === "string" ? payload : JSON.stringify(payload);
    const request = new Request("https://lexacademicenglish.co.uk/students/retail/submit", { method: "POST", headers, body });
    const response = await onRequestPost({ request, env: { FEX_DB: db, RESEND_API_KEY: "test-resend-key", INSTRUCTOR_EMAIL: instructorEmail, ...env } });
    return { status: response.status, body: await response.json(), sentEmail, db };
  } finally { globalThis.fetch = originalFetch; }
}

test("rejects requests without a personal learner token", async () => {
  const result = await invoke({ token: null });
  assert.equal(result.status, 401);
  assert.equal(result.sentEmail, null);
});
test("rejects malformed learner tokens", async () => {
  const result = await invoke({ token: "not-a-valid-token" });
  assert.equal(result.status, 401);
});
test("derives identity from the learner token and records the assessment in D1", async () => {
  const result = await invoke({ payload: { ...defaultPayload, email: "spoofed@example.com", includeWrittenResponse: false, writtenResponse: "<script>private</script>" } });
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.recorded, true);
  assert.ok(result.body.submissionId);
  const saved = result.db.calls.find(call => call.sql.includes("INSERT INTO student_submissions"));
  assert.ok(saved);
  assert.equal(saved.values[1], "learner-1");
  assert.match(result.sentEmail.html, /student@example\.com/);
  assert.doesNotMatch(result.sentEmail.html, /spoofed@example\.com/);
  assert.doesNotMatch(result.sentEmail.html, /private/);
});
test("escapes written responses when the learner explicitly opts in", async () => {
  const responseText = '<script>alert("x")</script>';
  const result = await invoke({ payload: { ...defaultPayload, role: "<b>Buyer</b>", includeWrittenResponse: true, writtenResponse: responseText } });
  assert.equal(result.status, 200);
  assert.equal(result.body.writtenResponseIncluded, true);
  assert.ok(result.sentEmail.html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
  assert.ok(result.sentEmail.html.includes("&lt;b&gt;Buyer&lt;/b&gt;"));
});
test("requires explicit score-submission consent", async () => {
  const result = await invoke({ payload: { ...defaultPayload, consentToSubmit: false } });
  assert.equal(result.status, 400);
  assert.equal(result.sentEmail, null);
});
test("rejects invalid scores", async () => {
  const result = await invoke({ payload: { ...defaultPayload, correct: 5 } });
  assert.equal(result.status, 400);
});
test("rejects oversized request bodies", async () => {
  const result = await invoke({ payload: JSON.stringify({ correct: 3, total: 4, role: "x".repeat(20000) }) });
  assert.equal(result.status, 413);
});
test("rejects cross-origin submissions", async () => {
  const result = await invoke({ origin: "https://attacker.example" });
  assert.equal(result.status, 403);
});
test("fails closed when D1 storage is missing", async () => {
  const result = await invoke({ env: { FEX_DB: null } });
  assert.equal(result.status, 503);
});
test("does not lose a saved submission when the email provider is unavailable", async () => {
  const result = await invoke({ resendStatus: 503 });
  assert.equal(result.status, 200);
  assert.equal(result.body.recorded, true);
  assert.equal(result.body.instructorNotified, false);
  assert.ok(result.db.calls.some(call => call.sql.includes("INSERT INTO student_submissions")));
});
test("rejects non-JSON requests", async () => {
  const result = await invoke({ contentType: "text/plain" });
  assert.equal(result.status, 415);
});
test("Retail page uses the protected submission endpoint and password-free learner link", () => {
  const page = readFileSync("lexacademicenglish_multipage/students/retail/index.html", "utf8");
  assert.match(page, /student-access\.js/);
  assert.match(page, /fetch\(["']\/students\/retail\/submit["']/i);
  assert.match(page, /retail-submit-consent/);
  assert.match(page, /retail-writing-consent/);
  const scripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  for (const [, attributes, source] of scripts) if (!/\bsrc\s*=|application\/json/i.test(attributes)) new vm.Script(source, { filename: "retail/index.html" });
});
