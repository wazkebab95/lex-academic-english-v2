import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.__verifyStudentAccess = async (request, env, options) => {
  if (request.headers.get("x-test-learner") !== "authorised") {
    const error = new Error("An active learner sign-in is required.");
    error.status = 401;
    throw error;
  }
  assert.equal(options.courseId, "retail-business-english");
  return { learnerId: "synthetic-learner" };
};

const source = readFileSync("functions/students/api/review-status.js", "utf8")
  .replace('import { verifyStudentAccess } from "../../_shared/student-access.js";',
    "const verifyStudentAccess = globalThis.__verifyStudentAccess;");
const { onRequestGet, onRequestPost } = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

function makeDb({ submission = null, history = [] } = {}) {
  const calls = [];
  const db = {
    prepare(sql) {
      const call = { sql, values: [] };
      calls.push(call);
      const statement = {
        bind(...values) { call.values = values; return statement; },
        async first() { return submission; },
        async all() { return { results: history }; }
      };
      return statement;
    },
    calls
  };
  return db;
}

function request({ authorised = true, method = "GET" } = {}) {
  return new Request("https://example.test/students/api/review-status", {
    method,
    headers: authorised ? { "x-test-learner": "authorised" } : {}
  });
}

test("review status rejects unauthorised learners before reading D1", async () => {
  const db = makeDb();
  const response = await onRequestGet({ request: request({ authorised: false }), env: { FEX_DB: db } });
  assert.equal(response.status, 401);
  assert.equal(db.calls.length, 0);
});

test("learner with no Case Study submission receives a neutral status", async () => {
  const db = makeDb();
  const response = await onRequestGet({ request: request(), env: { FEX_DB: db } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.caseStudyReview.status, "not_submitted");
  assert.deepEqual(body.caseStudyReview.history, []);
  assert.match(db.calls[0].sql, /learner_id=\?/);
  assert.match(db.calls[0].sql, /course_id=\?/);
});

test("learner receives only their own review status and feedback history", async () => {
  const db = makeDb({
    submission: { submission_id: "case-study-0001", review_status: "revision_requested", last_reviewed_at: "2026-12-29T10:00:00.000Z" },
    history: [{ decision: "revision_requested", feedback: "Please clarify the supplier plan.", created_at: "2026-12-29T10:00:00.000Z" }]
  });
  const response = await onRequestGet({ request: request(), env: { FEX_DB: db } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.caseStudyReview.status, "revision_requested");
  assert.equal(body.caseStudyReview.history.length, 1);
  assert.equal(body.caseStudyReview.history[0].feedback, "Please clarify the supplier plan.");
  assert.doesNotMatch(JSON.stringify(body), /reviewer_identity|learner_id|submission_id/);
  assert.match(db.calls[1].sql, /s\.learner_id=\?/);
  assert.match(db.calls[1].sql, /s\.course_id=\?/);
  assert.deepEqual(db.calls[1].values, ["case-study-0001", "synthetic-learner", "retail-business-english", "Retail case study"]);
});

test("student endpoint cannot write teacher-review decisions", async () => {
  const db = makeDb();
  const response = await onRequestPost({ request: request({ method: "POST" }), env: { FEX_DB: db } });
  assert.equal(response.status, 405);
  assert.equal(db.calls.length, 0);
});

test("review status responses are not cacheable", async () => {
  const db = makeDb();
  const response = await onRequestGet({ request: request(), env: { FEX_DB: db } });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
});
