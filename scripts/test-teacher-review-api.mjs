import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";

globalThis.crypto ||= webcrypto;
globalThis.__verifyTeacherIdentity = async request => {
  if (request.headers.get("x-test-teacher") !== "authorised") {
    const error = new Error("An authorised teacher sign-in is required.");
    error.status = 401;
    throw error;
  }
  return { email: "teacher@example.test" };
};

const source = readFileSync("functions/api/teacher-review.js", "utf8")
  .replace('import { verifyTeacherIdentity } from "./teacher-data.js";',
    "const verifyTeacherIdentity = globalThis.__verifyTeacherIdentity;");
const { onRequestGet, onRequestPost } = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

function makeDb() {
  const calls = [];
  const rows = [{
    submission_id: "retail-case-0001",
    learner_id: "synthetic-learner",
    title: "Retail case study",
    prompt: "The seasonal stock shortfall",
    response_text: "{\"caseStudy\":{}}",
    word_count: 42,
    submitted_at: "2026-12-28T00:00:00.000Z",
    review_status: "pending_review"
  }];
  const db = {
    prepare(sql) {
      const call = { sql, values: [] };
      calls.push(call);
      const statement = {
        bind(...values) { call.values = values; return statement; },
        async all() { return { results: rows.filter(row => row.review_status !== "reviewed") }; },
        async first() { return sql.includes("SELECT submission_id") && call.values[0] === rows[0].submission_id ? { submission_id: rows[0].submission_id } : null; }
      };
      return statement;
    },
    async batch(statements) {
      calls.push({ batch: statements.map(statement => calls.find(call => call.sql && call.values === statement.values)?.sql || "prepared statement") });
      return [];
    },
    calls
  };
  return db;
}

function request(path, { method = "GET", authorised = true, body, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (authorised) requestHeaders["x-test-teacher"] = "authorised";
  if (body !== undefined) requestHeaders["Content-Type"] = "application/json";
  return new Request("https://example.test/api/teacher-review", {
    method, headers: requestHeaders, body: body === undefined ? undefined : JSON.stringify(body)
  });
}

test("review queue rejects unauthorised requests before reading D1", async () => {
  const db = makeDb();
  const response = await onRequestGet({ request: request("/", { authorised: false }), env: { FEX_DB: db } });
  assert.equal(response.status, 401);
  assert.equal(db.calls.length, 0);
});

test("review queue returns only the Retail Case Study queue", async () => {
  const db = makeDb();
  const response = await onRequestGet({ request: request("/"), env: { FEX_DB: db } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.courseId, "retail-business-english");
  assert.equal(body.submissions.length, 1);
  assert.match(db.calls[0].sql, /course_id=\?/);
  assert.match(db.calls[0].sql, /review_status IN/);
});

test("revision requests require non-empty feedback", async () => {
  const db = makeDb();
  const response = await onRequestPost({
    request: request("/", { method: "POST", body: { submissionId: "retail-case-0001", decision: "revision_requested", feedback: "  " } }),
    env: { FEX_DB: db }
  });
  assert.equal(response.status, 400);
  assert.equal(db.calls.length, 0);
});

test("review decisions reject forged reviewer identity fields and use authenticated identity", async () => {
  const db = makeDb();
  const response = await onRequestPost({
    request: request("/", { method: "POST", body: {
      submissionId: "retail-case-0001", decision: "reviewed", feedback: "Good work.",
      reviewerIdentity: "forged-student", reviewedBy: "forged-student"
    } }),
    env: { FEX_DB: db }
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.reviewStatus, "reviewed");
  assert.ok(db.calls.some(call => call.sql?.includes("INSERT INTO teacher_submission_reviews") && call.values[2] === "teacher@example.test"));
  assert.ok(db.calls.some(call => call.sql?.includes("UPDATE student_submissions") && call.values[1] === "teacher@example.test"));
});

test("unknown submissions cannot be reviewed", async () => {
  const db = makeDb();
  const response = await onRequestPost({
    request: request("/", { method: "POST", body: { submissionId: "unknown-case-0001", decision: "reviewed" } }),
    env: { FEX_DB: db }
  });
  assert.equal(response.status, 404);
  assert.equal(db.calls.some(call => call.sql?.includes("INSERT INTO teacher_submission_reviews")), false);
});

test("cross-origin review writes are rejected", async () => {
  const db = makeDb();
  const response = await onRequestPost({
    request: request("/", { method: "POST", body: { submissionId: "retail-case-0001", decision: "reviewed" }, headers: { Origin: "https://attacker.example" } }),
    env: { FEX_DB: db }
  });
  assert.equal(response.status, 403);
  assert.equal(db.calls.length, 0);
});

test("review responses are not cacheable", async () => {
  const db = makeDb();
  const response = await onRequestGet({ request: request("/"), env: { FEX_DB: db } });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
});


test("review lifecycle migration leaves unrelated submissions outside the review queue", () => {
  const migration = readFileSync("migrations/0009_retail_teacher_review_lifecycle.sql", "utf8");
  assert.match(migration, /DEFAULT 'not_required'/);
  assert.ok(migration.includes("WHERE course_id='retail-business-english'") && migration.includes("AND submission_type='assessment'") && migration.includes("AND title='Retail case study';"));
});

test("new Retail Case Study submissions explicitly enter pending teacher review", () => {
  const progress = readFileSync("functions/students/api/progress.js", "utf8");
  assert.ok(progress.includes("metadata_json,review_status) VALUES (?,?,?,'assessment',?,?,?,?,?,?,'pending_review')"));
});
