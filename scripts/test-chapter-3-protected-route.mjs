import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";

globalThis.crypto ||= webcrypto;

const { onRequestPost: submitProtected } = await import("../functions/students/api/chapter-3-submit.js");
const { onRequestPost: submitLegacy } = await import("../functions/api/chapter-3-submit.js");

const TOKEN = "c".repeat(64);
const ORIGIN = "https://lexacademicenglish.co.uk";

function validAnswers() {
  return {
    matching: [
      { id: "m1", selected: "B" }, { id: "m2", selected: "E" },
      { id: "m3", selected: "C" }, { id: "m4", selected: "A" },
      { id: "m5", selected: "F" }, { id: "m6", selected: "D" }
    ],
    gapFill: [
      { id: "g1", selected: "fuel-to-shop conversion" }, { id: "g2", selected: "SOPs" },
      { id: "g3", selected: "seasonal attrition" }, { id: "g4", selected: "basket size" },
      { id: "g5", selected: "wet stock" }, { id: "g6", selected: "HSSE" }
    ],
    upgrades: [
      { id: "u1", selected: "1" }, { id: "u2", selected: "2" }, { id: "u3", selected: "0" }
    ],
    scenarios: [
      { id: "s1", selected: "1" }, { id: "s2", selected: "0" }, { id: "s3", selected: "2" }
    ]
  };
}

function unanswered() {
  return {
    matching: ["m1","m2","m3","m4","m5","m6"].map(id => ({ id, selected: "" })),
    gapFill: ["g1","g2","g3","g4","g5","g6"].map(id => ({ id, selected: "" })),
    upgrades: ["u1","u2","u3"].map(id => ({ id, selected: null })),
    scenarios: ["s1","s2","s3"].map(id => ({ id, selected: null }))
  };
}

function fakeDb({ enrolled = true } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const statement = {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ sql, values: this.values });
          if (sql.includes("FROM student_access_tokens")) {
            return { learner_id: "synthetic-learner", email: "learner@example.test", course_id: "*" };
          }
          if (sql.includes("FROM course_enrolments")) {
            return enrolled ? { learner_id: "synthetic-learner" } : null;
          }
          return null;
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

async function invoke(handler = submitProtected, {
  answers = validAnswers(),
  token = TOKEN,
  db = fakeDb(),
  origin = ORIGIN,
  payloadExtras = {},
  contentType = "application/json"
} = {}) {
  const headers = { "Content-Type": contentType };
  if (token) headers["X-Student-Access-Token"] = token;
  if (origin) headers.Origin = origin;
  const request = new Request(ORIGIN + "/students/api/chapter-3-submit", {
    method: "POST",
    headers,
    body: JSON.stringify({ answers, ...payloadExtras })
  });
  const response = await handler({ request, env: { FEX_DB: db } });
  return { status: response.status, body: await response.json(), db };
}

function insertedSubmission(db) {
  return db.calls.find(call => call.sql.includes("INSERT INTO student_submissions"));
}

test("calculates a perfect Chapter 3 score from the server-owned answer key", async () => {
  const result = await invoke();
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.score, 18);
  assert.equal(result.body.maximum, 18);
  assert.deepEqual(result.body.breakdown, { matching: 6, gapFill: 6, upgrades: 3, scenarios: 3 });
  const saved = insertedSubmission(result.db);
  assert.ok(saved);
  assert.equal(saved.values[1], "synthetic-learner");
  assert.equal(saved.values[7], 18);
  assert.equal(saved.values[8], "18/18");
});

test("ignores forged browser scores, correctness flags, prompts and answer options", async () => {
  const answers = unanswered();
  for (const group of Object.values(answers)) {
    for (const answer of group) {
      answer.correct = answer.selected;
      answer.isCorrect = true;
      answer.prompt = "<script>forged prompt</script>";
      answer.choices = ["forged choice"];
      answer.explanation = "forged explanation";
    }
  }
  const result = await invoke(submitProtected, {
    answers,
    payloadExtras: { total: 18, maximum: 18, score: 18 }
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.score, 0);
  const saved = insertedSubmission(result.db);
  assert.equal(saved.values[7], 0);
  const stored = JSON.parse(saved.values[6]);
  assert.ok(stored.matching.every(answer => answer.isCorrect === false));
  assert.doesNotMatch(saved.values[6], /forged|<script>/);
  assert.equal(stored.matching[0].correct, "B");
  assert.equal(stored.scenarios[0].choices[0], "Offer a 15% night-shift cash bonus to encourage female staff to continue working solo shifts.");
  assert.match(stored.scenarios[0].explanation, /^Correct:/);
  assert.match(stored.upgrades[0].prompt, /^Raw note:/);
});

test("rejects missing, extra or incorrectly ordered question records", async () => {
  const cases = [];
  const missing = validAnswers(); missing.matching.pop(); cases.push(missing);
  const extraGroup = { ...validAnswers(), clientScore: 18 }; cases.push(extraGroup);
  const wrongId = validAnswers(); wrongId.upgrades[0].id = "u3"; cases.push(wrongId);
  const invalidChoice = validAnswers(); invalidChoice.scenarios[0].selected = "99"; cases.push(invalidChoice);
  for (const answers of cases) {
    const result = await invoke(submitProtected, { answers });
    assert.equal(result.status, 400);
    assert.equal(insertedSubmission(result.db), undefined);
  }
});

test("rejects a request without a personal learner token", async () => {
  const result = await invoke(submitProtected, { token: null });
  assert.equal(result.status, 401);
  assert.equal(insertedSubmission(result.db), undefined);
});

test("rejects a learner without active Retail enrolment", async () => {
  const db = fakeDb({ enrolled: false });
  const result = await invoke(submitProtected, { db });
  assert.equal(result.status, 403);
  assert.equal(insertedSubmission(db), undefined);
});

test("rejects cross-origin and non-JSON requests", async () => {
  const crossOrigin = await invoke(submitProtected, { origin: "https://attacker.example" });
  assert.equal(crossOrigin.status, 403);
  const wrongType = await invoke(submitProtected, { contentType: "text/plain" });
  assert.equal(wrongType.status, 415);
});

test("fails closed when D1 is unavailable", async () => {
  const result = await invoke(submitProtected, { db: null });
  assert.equal(result.status, 503);
});

test("legacy endpoint delegates to the same server-scored handler", async () => {
  const result = await invoke(submitLegacy, { answers: unanswered(), payloadExtras: { total: 18 } });
  assert.equal(result.status, 200);
  assert.equal(result.body.score, 0);
  assert.equal(insertedSubmission(result.db).values[7], 0);
});

test("the student page sends selections only and displays the server-verified score", async () => {
  const page = await readFile(new URL("../lexacademicenglish_multipage/students/retail/chapter-3.html", import.meta.url), "utf8");
  const start = page.indexOf("async function submitChapter3Results()");
  const end = page.indexOf("document.getElementById('submitResultsBtn').addEventListener", start);
  assert.ok(start >= 0 && end > start);
  const submit = page.slice(start, end);
  assert.match(submit, /id: item\.id/);
  assert.match(submit, /body: JSON\.stringify\(\{ answers \}\)/);
  assert.match(submit, /data\.score/);
  assert.match(submit, /Server-verified score/);
  assert.doesNotMatch(submit, /isCorrect|correct:|maximum: 18|total,/);
});
