import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

globalThis.crypto ||= webcrypto;
const { onRequestGet, onRequestPost, validateChoices } = await import("../functions/students/api/progress.js");
const token = "a".repeat(64);
const email = "learner@example.test";

function fakeDb({ validToken = true } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const statement = { sql, values: [], bind(...values) { this.values = values; return this; },
        async run() { calls.push({ sql, values: this.values }); return { success: true, meta: { changes: 1 } }; },
        async first() {
          calls.push({ sql, values: this.values });
          if (sql.includes("FROM student_access_tokens")) return validToken ? { learner_id: "learner-123", email, course_id: "*" } : null;
          if (sql.includes("SELECT status FROM course_enrolments")) return { status: "active" };
          if (sql.includes("SELECT item_id FROM vocabulary_items")) return { item_id: "sku" };
          return null;
        },
        async all() { calls.push({ sql, values: this.values }); return { results: [] }; }
      };
      return statement;
    }
  };
}
async function invoke({ accessToken = token, method = "GET", payload, db = fakeDb(), origin = "https://lexacademicenglish.co.uk" } = {}) {
  const headers = {};
  if (accessToken) headers["X-Student-Access-Token"] = accessToken;
  if (payload !== undefined) headers["Content-Type"] = "application/json";
  if (origin) headers.Origin = origin;
  const request = new Request("https://lexacademicenglish.co.uk/students/api/progress", {
    method, headers, body: payload === undefined ? undefined : JSON.stringify(payload)
  });
  const response = method === "POST" ? await onRequestPost({ request, env: { FEX_DB: db } }) : await onRequestGet({ request, env: { FEX_DB: db } });
  return { status: response.status, body: await response.json(), db };
}

test("requires a personal learner access token", async () => {
  const result = await invoke({ accessToken: null });
  assert.equal(result.status, 401);
});
test("rejects an unknown learner access token", async () => {
  const result = await invoke({ db: fakeDb({ validToken: false }) });
  assert.equal(result.status, 401);
});
test("fails closed when the learner database binding is missing", async () => {
  const request = new Request("https://lexacademicenglish.co.uk/students/api/progress");
  const response = await onRequestGet({ request, env: {} });
  assert.equal(response.status, 503);
});
test("rejects cross-origin progress writes", async () => {
  const result = await invoke({ method: "POST", payload: { action: "module_progress", moduleId: "vocabulary", choices: [0,1,1,0,0,0] }, origin: "https://attacker.example" });
  assert.equal(result.status, 403);
});
test("rejects vocabulary ratings outside the supported review scale", async () => {
  const result = await invoke({ method: "POST", payload: { action: "vocabulary_review", itemId: "sku", rating: "mastered" } });
  assert.equal(result.status, 400);
});
test("student pages use the personal-link bootstrap and protected progress endpoint", () => {
  const page = readFileSync("lexacademicenglish_multipage/students/progress/index.html", "utf8");
  const path = readFileSync("lexacademicenglish_multipage/students/retail/learning-path/index.html", "utf8");
  const access = readFileSync("lexacademicenglish_multipage/assets/student-access.js", "utf8");
  assert.match(page, /request\("\/students\/api\/progress"/);
  assert.match(page, /student-access\.js/);
  assert.match(access, /X-Student-Access-Token/);
  assert.match(path, /loadPersonalProgress\(\)/);
  assert.match(path, /saveModuleProgress\(module\)/);
});
test("database migrations define learner-scoped progress and password-free access tokens", () => {
  const sql = readFileSync("migrations/0001_fex_learner_progress.sql", "utf8");
  for (const table of ["learners","course_enrolments","module_progress","vocabulary_items","vocabulary_reviews","assessment_attempts","teacher_feedback"]) assert.match(sql, new RegExp("CREATE TABLE IF NOT EXISTS " + table));
  assert.match(sql, /PRIMARY KEY \(learner_id, course_id, module_id\)/);
  const tokens = readFileSync("migrations/0004_student_access_tokens.sql", "utf8");
  assert.match(tokens, /CREATE TABLE IF NOT EXISTS student_access_tokens/);
  assert.match(tokens, /token_hash TEXT PRIMARY KEY/);
  assert.match(tokens, /revoked_at TEXT/);
});
test("student progress page inline JavaScript parses", () => {
  const page = readFileSync("lexacademicenglish_multipage/students/progress/index.html", "utf8");
  const scripts = [...page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1]).filter(code => code.trim());
  assert.ok(scripts.length > 0);
  for (const code of scripts) new vm.Script(code, { filename: "student-progress-inline.js" });
});
test("server calculates module scores from its own answer key", () => {
  assert.deepEqual(validateChoices("vocabulary", [0,1,1,0,0,0]), { status: "completed", correct: 6, total: 6 });
  assert.deepEqual(validateChoices("vocabulary", [0,1,null,null,null,null]), { status: "in_progress", correct: 2, total: 6 });
  assert.throws(() => validateChoices("vocabulary", [0,99,1,0,0,0]), /selected answers are invalid/);
});
test("saves all three Retail case-study responses as a durable D1 submission", async () => {
  const payload = { action: "module_progress", moduleId: "case-study", reviewed: true, submissionId: "retail-case-study-1234",
    caseStudyResponses: { priorities: "Check the purchase order, delivery note and stock count.", supplierMessage: "Please confirm the missing quantity and provide a recovery schedule.", internalUpdate: "We received 420 of 600 units and are checking the impact." } };
  const result = await invoke({ method: "POST", payload });
  assert.equal(result.status, 200);
  const insert = result.db.calls.find(call => call.sql.includes("INSERT INTO student_submissions"));
  assert.ok(insert);
  assert.equal(insert.values[0], "retail-case-study-1234");
  assert.equal(insert.values[3], "Retail case study");
  assert.equal(JSON.parse(insert.values[5]).caseStudy.priorities, payload.caseStudyResponses.priorities);
  assert.ok(result.db.calls.some(call => call.sql.includes("INSERT INTO module_progress")));
});
test("rejects a Retail case study with missing written responses", async () => {
  const result = await invoke({ method: "POST", payload: { action: "module_progress", moduleId: "case-study", reviewed: true, caseStudyResponses: { priorities: "Only one answer." } } });
  assert.equal(result.status, 400);
});
test("teacher data formatter recognises Retail case-study response records", () => {
  const teacher = readFileSync("functions/api/teacher-data.js", "utf8");
  assert.match(teacher, /answers\.caseStudy/);
  assert.match(teacher, /Retail case study — The seasonal stock shortfall/);
});
