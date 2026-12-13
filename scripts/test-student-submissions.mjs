import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

globalThis.crypto ||= webcrypto;
const apiSource = readFileSync("functions/students/api/submissions.js", "utf8");
const { onRequestPost } = await import("data:text/javascript;base64," + Buffer.from(apiSource).toString("base64"));
const email = "learner@example.test";
const access = "a".repeat(64);
const words = count => Array.from({ length: count }, (_, i) => "word" + (i + 1)).join(" ");

function writingPayload(overrides = {}) {
  return {
    type: "writing",
    submissionId: "submission-1234",
    studentName: "Learner",
    studentEmail: email,
    taskType: "Task 2",
    promptTitle: "A writing prompt",
    essayText: words(250),
    timeSpent: "12m 4s",
    ...overrides
  };
}

function fakeDb() {
  const submissions = new Map();
  const calls = [];
  const learners = new Map([[email, { learnerId: "learner-1", email }]]);
  const enrolments = new Map();
  const rateLimits = new Map();

  return {
    submissions, calls, learners, enrolments, rateLimits,
    prepare(sql) {
      const statement = {
        values: [],
        bind(...values) { this.values = values; return this; },
        async run() {
          calls.push({ sql, values: this.values });
          const values = this.values;
          if (sql.includes("INSERT INTO submission_rate_limits")) {
            const key = values[0] + "|" + values[1];
            rateLimits.set(key, (rateLimits.get(key) || 0) + 1);
          }
          if (sql.includes("INSERT INTO learners")) {
            if (!learners.has(values[1])) learners.set(values[1], { learnerId: values[0], email: values[1] });
          }
          if (sql.includes("INSERT INTO course_enrolments")) {
            const key = values[0] + "|" + values[1];
            if (!enrolments.has(key)) enrolments.set(key, "active");
          }
          if (sql.includes("INSERT OR IGNORE INTO student_submissions")) {
            const id = values[0], exists = submissions.has(id);
            if (!exists) {
              submissions.set(id, {
                submission_id: id, learner_id: values[1], submission_type: values[3],
                title: values[4], prompt: values[5], response_text: values[6],
                score: values[7], result_label: values[8], word_count: values[9],
                time_spent: values[10], metadata_json: values[11], backup_status: "pending"
              });
            }
            return { meta: { changes: exists ? 0 : 1 } };
          }
          if (sql.includes("UPDATE student_submissions SET backup_status")) {
            const row = submissions.get(values[3]);
            if (row) {
              row.backup_status = values[0];
              row.backup_synced_at = values[1];
              row.backup_error = values[2];
            }
          }
          return { meta: { changes: 1 } };
        },
        async first() {
          calls.push({ sql, values: this.values });
          const values = this.values;
          if (sql.includes("FROM submission_rate_limits")) {
            return { request_count: rateLimits.get(values[0] + "|" + values[1]) || 0 };
          }
          if (sql.includes("FROM student_submissions s JOIN learners")) {
            const row = submissions.get(values[0]);
            if (!row) return null;
            const learner = [...learners.values()].find(item => item.learnerId === row.learner_id);
            return learner ? { learner_id: row.learner_id, submission_type: row.submission_type, email: learner.email } : null;
          }
          if (sql.includes("FROM learners WHERE lower(email)")) return learners.get(values[0]) || null;
          if (sql.includes("FROM course_enrolments")) {
            const status = enrolments.get(values[0] + "|" + values[1]);
            return status ? { status } : null;
          }
          if (sql.includes("FROM student_submissions WHERE submission_id")) return submissions.get(values[0]) || null;
          return null;
        }
      };
      return statement;
    }
  };
}

async function invoke({
  token = access,
  db = fakeDb(),
  payload = writingPayload(),
  origin = "https://lexacademicenglish.co.uk",
  fetchSite = "same-origin",
  ip = "203.0.113.42",
  settings = {},
  sheetStatus = 200,
  sheetCalls = []
} = {}) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url) === "https://script.google.test/exec") {
      sheetCalls.push(JSON.parse(options.body));
      return new Response("OK", { status: sheetStatus });
    }
    if (String(url) === "https://api.resend.com/emails") {
      return new Response(JSON.stringify({ id: "test" }), { status: 200 });
    }
    throw new Error("Unexpected fetch " + url);
  };
  try {
    const headers = {
      "Content-Type": "application/json",
      "CF-Connecting-IP": ip,
      "Sec-Fetch-Site": fetchSite
    };
    if (token) headers["X-Student-Access-Token"] = token;
    if (origin) headers.Origin = origin;
    const request = new Request("https://lexacademicenglish.co.uk/students/api/submissions", {
      method: "POST", headers, body: JSON.stringify(payload)
    });
    const response = await onRequestPost({ request, env: { FEX_DB: db, ...settings } });
    return { status: response.status, body: await response.json(), responseHeaders: response.headers, db };
  } finally {
    globalThis.fetch = original;
  }
}

test("accepts reviewed submissions using name and email without a personal access link", async () => {
  const result = await invoke({ token: null });
  assert.equal(result.status, 200);
  assert.equal(result.body.recorded, true);
  assert.equal(result.responseHeaders.get("Retry-After"), null);
});

test("creates a learner and active course enrolment for a new name-and-email submission", async () => {
  const db = fakeDb();
  const payload = writingPayload({ studentEmail: "new@example.test", studentName: "New Learner" });
  const result = await invoke({ token: null, db, payload });
  assert.equal(result.status, 200);
  assert.equal(result.body.recorded, true);
  const learner = db.learners.get("new@example.test");
  assert.ok(learner);
  assert.equal(db.enrolments.get(learner.learnerId + "|fex-writing"), "active");
});

test("validates the response before creating a learner or course enrolment", async () => {
  const db = fakeDb();
  const result = await invoke({
    token: null, db,
    payload: writingPayload({ studentEmail: "new@example.test", essayText: "" })
  });
  assert.equal(result.status, 400);
  assert.equal(result.responseHeaders.get("Retry-After"), null);
  assert.equal(db.learners.has("new@example.test"), false);
  assert.equal(db.enrolments.size, 0);
  assert.equal(db.submissions.size, 0);
});

test("does not reactivate paused enrolments and preserves completed enrolments", async () => {
  const pausedDb = fakeDb();
  pausedDb.enrolments.set("learner-1|fex-writing", "paused");
  const paused = await invoke({ db: pausedDb });
  assert.equal(paused.status, 409);
  assert.equal(pausedDb.enrolments.get("learner-1|fex-writing"), "paused");
  assert.equal(pausedDb.submissions.size, 0);

  const completedDb = fakeDb();
  completedDb.enrolments.set("learner-1|fex-writing", "completed");
  const completed = await invoke({ db: completedDb });
  assert.equal(completed.status, 200);
  assert.equal(completedDb.enrolments.get("learner-1|fex-writing"), "completed");
  assert.equal(completedDb.submissions.size, 1);
});

test("stores writing under the active enrolment matched by email and marks identity as unverified", async () => {
  const db = fakeDb(), sheetCalls = [];
  const result = await invoke({
    db, sheetCalls,
    settings: {
      GOOGLE_SHEET_WEBHOOK_URL: "https://script.google.test/exec",
      RESEND_API_KEY: "test",
      INSTRUCTOR_EMAIL: "tutor@example.test"
    }
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.recorded, true);
  assert.equal(result.body.backupStatus, "synced");
  const saved = db.submissions.get("submission-1234");
  assert.ok(saved);
  assert.equal(saved.learner_id, "learner-1");
  assert.equal(saved.response_text, words(250));
  assert.equal(sheetCalls[0].submissionId, "submission-1234");
  assert.equal(JSON.parse(saved.metadata_json).identityVerified, false);
});

test("uses a D1 submission reference idempotently and rejects cross-learner reuse without creating a second learner", async () => {
  const db = fakeDb(), payload = writingPayload();
  assert.equal((await invoke({ db, payload })).status, 200);
  assert.equal((await invoke({ db, payload })).status, 200);
  const result = await invoke({
    db, token: null,
    payload: writingPayload({ studentEmail: "other@example.test" })
  });
  assert.equal(result.status, 409);
  assert.equal(db.learners.has("other@example.test"), false);
});

test("requires D1 and rejects cross-origin or cross-site submissions", async () => {
  const missing = await invoke({ db: null });
  assert.equal(missing.status, 503);
  const crossOrigin = await invoke({ origin: "https://attacker.example" });
  assert.equal(crossOrigin.status, 403);
  const crossSite = await invoke({ fetchSite: "cross-site" });
  assert.equal(crossSite.status, 403);
});

test("limits a single IP address to 100 submission attempts per UTC day", async () => {
  const db = fakeDb();
  for (let index = 0; index < 100; index += 1) {
    const result = await invoke({
      db,
      payload: writingPayload({ submissionId: "rate-limit-" + String(index).padStart(4, "0") })
    });
    assert.equal(result.status, 200, "request " + (index + 1));
  }
  const blocked = await invoke({
    db,
    payload: writingPayload({ submissionId: "rate-limit-blocked" })
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.ok, false);
  const retryAfter = Number(blocked.responseHeaders.get("Retry-After"));
  assert.ok(Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 86400);
});

test("keeps the D1 record if the Google Sheets backup fails", async () => {
  const db = fakeDb(), sheetCalls = [];
  const result = await invoke({
    db, sheetCalls,
    settings: { GOOGLE_SHEET_WEBHOOK_URL: "https://script.google.test/exec" },
    sheetStatus: 503,
    payload: {
      type: "ielts", submissionId: "ielts-12345678", studentName: "Learner",
      studentEmail: email, category: "IELTS diagnostic", prompt: "Question set",
      essay: "A complete IELTS response."
    }
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.recorded, true);
  assert.equal(result.body.backupStatus, "failed");
  assert.equal(db.submissions.get("ielts-12345678").response_text, "A complete IELTS response.");
});

test("enforces Task 1 and Task 2 minimum word counts on the server", async () => {
  for (const [taskType, count, min] of [
    ["Task 1", 149, 150], ["Task 2", 249, 250], ["task-1", 149, 150], ["task-2", 249, 250]
  ]) {
    const result = await invoke({
      payload: writingPayload({ submissionId: "short-" + taskType.replace(/\W/g, ""), taskType, essayText: words(count) })
    });
    assert.equal(result.status, 400);
    assert.match(result.body.error, new RegExp("at least " + min + " words"));
  }
  for (const [taskType, count] of [["Task 1", 150], ["TASK_2", 250]]) {
    const result = await invoke({
      payload: writingPayload({ submissionId: "valid-" + taskType.replace(/\W/g, ""), taskType, essayText: words(count) })
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.wordCount, count);
  }
});

test("migration creates a per-IP daily rate-limit table with a non-negative counter", () => {
  const sql = readFileSync("migrations/0007_submission_rate_limits.sql", "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS submission_rate_limits/);
  assert.match(sql, /ip_hash TEXT NOT NULL/);
  assert.match(sql, /limit_day TEXT NOT NULL/);
  assert.match(sql, /request_count INTEGER NOT NULL DEFAULT 0 CHECK \(request_count >= 0\)/);
  assert.match(sql, /PRIMARY KEY \(ip_hash, limit_day\)/);
});

test("Writing and IELTS forms load the access bridge and use the reviewed D1 route", () => {
  const pages = [
    "lexacademicenglish_multipage/students/writing/index.html",
    "lexacademicenglish_multipage/students/ielts/index.html",
    "lexacademicenglish_multipage/students/ielts/grammar/index.html",
    "lexacademicenglish_multipage/students/ielts/sentences/index.html",
    "lexacademicenglish_multipage/students/ielts/vocabulary/index.html",
    "lexacademicenglish_multipage/students/ielts/writing/index.html"
  ];
  for (const path of pages) assert.match(readFileSync(path, "utf8"), /student-access\.js/);
  const engine = readFileSync("lexacademicenglish_multipage/students/ielts/assets/ielts-engine.js", "utf8");
  assert.match(engine, /\/students\/api\/submissions/);
  new vm.Script(engine);
});
