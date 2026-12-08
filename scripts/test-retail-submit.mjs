import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

globalThis.crypto ||= webcrypto;
const helper = readFileSync("functions/_shared/student-access.js", "utf8");
const source = readFileSync("functions/students/retail/submit.js", "utf8")
  .replace('import { verifyStudentAccess } from "../../_shared/student-access.js";', helper);
const { onRequestPost } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
const token = "a".repeat(64);
const identity = {
  learner_id: "learner-1",
  email: "student@example.com",
  course_id: "retail-business-english"
};

function fakeDb() {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const statement = {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ sql, values: this.values });
          return sql.includes("student_access_tokens") ? identity : null;
        },
        async run() {
          calls.push({ sql, values: this.values });
          return { success: true, meta: { changes: 1 } };
        }
      };
      return statement;
    }
  };
}

const basePayload = {
  consentToSubmit: true,
  correct: 3,
  total: 4,
  role: "Buying / procurement",
  missedTopics: "Supplier lead times"
};

async function invoke({
  accessToken = token,
  payload = basePayload,
  origin = "https://lexacademicenglish.co.uk",
  resendStatus = 200,
  db = fakeDb()
} = {}) {
  let sentEmail = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === "https://api.resend.com/emails") {
      sentEmail = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: "email-test" }), { status: resendStatus });
    }
    throw new Error("Unexpected outbound request: " + url);
  };
  try {
    const headers = { "Content-Type": "application/json", "X-Student-Access-Token": accessToken || "" };
    if (origin) headers.Origin = origin;
    const request = new Request("https://lexacademicenglish.co.uk/students/retail/submit", {
      method: "POST", headers, body: JSON.stringify(payload)
    });
    const response = await onRequestPost({
      request,
      env: { FEX_DB: db, INSTRUCTOR_EMAIL: "tutor@example.com", RESEND_API_KEY: "test-key" }
    });
    return { status: response.status, body: await response.json(), sentEmail, db };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("rejects submissions without a personal learner link", async () => {
  const result = await invoke({ accessToken: null });
  assert.equal(result.status, 401);
  assert.equal(result.sentEmail, null);
});

test("saves the score against the D1 learner identity rather than a supplied email", async () => {
  const result = await invoke({
    payload: { ...basePayload, email: "spoofed@example.com", includeWrittenResponse: false, writtenResponse: "private" }
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.recorded, true);
  assert.ok(result.body.submissionId);
  const insert = result.db.calls.find(call => call.sql.includes("INSERT INTO student_submissions"));
  assert.ok(insert);
  assert.equal(insert.values[1], identity.learner_id);
  assert.equal(insert.values[3], "Retail foundation assessment");
  assert.match(result.sentEmail.html, /student@example\\.com/);
  assert.doesNotMatch(result.sentEmail.html, /spoofed@example\\.com|private/);
});

test("escapes optional written work in the instructor email", async () => {
  const answer = '<script>alert("x")</script>';
  const result = await invoke({
    payload: { ...basePayload, includeWrittenResponse: true, writtenResponse: answer }
  });
  assert.equal(result.status, 200);
  assert.match(result.sentEmail.html, /&lt;script&gt;alert/);
  assert.doesNotMatch(result.sentEmail.html, /<script>/);
});

test("requires explicit consent and validates the score", async () => {
  assert.equal((await invoke({ payload: { ...basePayload, consentToSubmit: false } })).status, 400);
  assert.equal((await invoke({ payload: { ...basePayload, correct: 5 } })).status, 400);
});

test("rejects cross-origin submissions and missing database storage", async () => {
  assert.equal((await invoke({ origin: "https://attacker.example" })).status, 403);
  const result = await invoke({ db: null });
  assert.equal(result.status, 503);
});

test("keeps the D1 submission when email notification is unavailable", async () => {
  const result = await invoke({ resendStatus: 503 });
  assert.equal(result.status, 200);
  assert.equal(result.body.recorded, true);
  assert.equal(result.body.instructorNotified, false);
  assert.ok(result.db.calls.some(call => call.sql.includes("INSERT INTO student_submissions")));
});

test("Retail page uses the personal-link submission route and loads the bridge", () => {
  const page = readFileSync("lexacademicenglish_multipage/students/retail/index.html", "utf8");
  assert.match(page, /\\/assets\\/student-access\\.js/);
  assert.match(page, /fetch\\(['"]\\/students\\/retail\\/submit['"]/);
  assert.doesNotMatch(page, /retail-student-name|retail-student-email/);
  for (const [, attrs, code] of page.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)) {
    if (code.trim() && !/\\bsrc\\s*=|application\\/json/i.test(attrs)) new vm.Script(code);
  }
});
