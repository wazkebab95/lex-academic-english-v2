import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

globalThis.crypto ||= webcrypto;
const { onRequestPost } = await import("../functions/students/api/submissions.js");
const email = "learner@example.test";
const token = "c".repeat(64);
const words = count => Array.from({ length: count }, (_, index) => "word" + (index + 1)).join(" ");
function fakeDb() {
  const submissions = new Map(); const calls = [];
  const db = {
    submissions, calls, identity: { learner_id: "learner-1", email },
    prepare(sql) {
      const statement = { values: [], bind(...values) { this.values = values; return this; },
        async run() {
          calls.push({ sql, values: statement.values });
          if (sql.includes("INSERT OR IGNORE INTO student_submissions")) {
            const v = statement.values; const id = v[0]; const exists = submissions.has(id);
            if (!exists) submissions.set(id, { submission_id:id, learner_id:v[1], submission_type:v[3], title:v[4], prompt:v[5], response_text:v[6], score:v[7], result_label:v[8], word_count:v[9], time_spent:v[10], metadata_json:v[11], backup_status:"pending" });
            return { meta: { changes: exists ? 0 : 1 } };
          }
          if (sql.includes("UPDATE student_submissions SET backup_status")) {
            const row = submissions.get(statement.values[3]);
            if (row) { row.backup_status = statement.values[0]; row.backup_synced_at = statement.values[1]; row.backup_error = statement.values[2]; }
          }
          return { meta: { changes: 1 } };
        },
        async first() {
          calls.push({ sql, values: statement.values });
          if (sql.includes("FROM student_access_tokens")) return { learner_id: db.identity.learner_id, email: db.identity.email, course_id: "*" };
          if (sql.includes("FROM student_access_tokens")) {
            if (statement.values[0] === tokenHash(otherAccessToken)) return { learner_id: "learner-2", email: "other@example.test", course_id: "*" };
            if (statement.values[0] === tokenHash(accessToken)) return { learner_id: "learner-1", email, course_id: "*" };
          }
          if (sql.includes("FROM student_submissions WHERE submission_id")) return submissions.get(statement.values[0]) || null;
          return null;
        }
      };
      return statement;
    }
  };
  return db;
}
async function invoke({ access = accessToken, db, payload, settings = {}, origin = "https://lexacademicenglish.co.uk", sheetStatus = 200, sheetCalls = [] } = {}) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url) === "https://script.google.test/exec") { sheetCalls.push(JSON.parse(options.body)); return new Response("OK",{status:sheetStatus}); }
    throw new Error("Unexpected outbound request: " + String(url));
  };
  try {
    const headers = {};
    if (access) headers["X-Student-Access-Token"] = access;
    if (payload !== undefined) headers["Content-Type"]="application/json";
    if (origin) headers.Origin=origin;
    const request = new Request("https://lexacademicenglish.co.uk/students/api/submissions",{method:"POST",headers,body:payload===undefined?undefined:JSON.stringify(payload)});
    const response = await onRequestPost({request,env:{FEX_DB:db,...settings}});
    return {status:response.status,body:await response.json()};
  } finally { globalThis.fetch=originalFetch; }
}
test("requires a personal learner access token", async () => {
  const r = await invoke({ accessToken: null, payload: writingPayload() });
  assert.equal(r.status, 401);
});
test("uses the learner token identity even if a form supplies a different email", async () => {
  const db = fakeDb();
  const r = await invoke({ db, payload:writingPayload({ studentEmail:"other@example.test" }) });
  assert.equal(r.status, 200);
  assert.equal(db.submissions.get("submission-1234").learner_id, "learner-1");
});
test("stores the complete writing response in the learner-scoped D1 record", async () => {
  const db = fakeDb(); const sheetCalls = [];
  const r = await invoke({ db, sheetCalls, settings:{ GOOGLE_SHEET_WEBHOOK_URL:"https://script.google.test/exec" }, payload:writingPayload() });
  assert.equal(r.status, 200); assert.equal(r.body.recorded, true); assert.equal(r.body.submissionId, "submission-1234"); assert.equal(r.body.backupStatus, "synced");
  assert.equal(sheetCalls.length, 1); assert.equal(sheetCalls[0].action, "log_writing"); assert.equal(sheetCalls[0].submissionId, "submission-1234");
  const saved = db.submissions.get("submission-1234");
  assert.ok(saved); assert.equal(saved.submission_type, "writing"); assert.equal(saved.response_text, words(250)); assert.equal(saved.backup_status, "synced");
});
test("submission references are idempotent and cannot be reused by another learner", async () => {
  const db = fakeDb(); const payload = writingPayload();
  assert.equal((await invoke({ db, payload })).status, 200);
  assert.equal((await invoke({ db, payload })).status, 200);
  db.identity = { learner_id:"learner-2", email:"other@example.test" };
  const third = await invoke({ db, accessToken:"d".repeat(64), payload:writingPayload({ studentEmail:"other@example.test" }) });
  assert.equal(third.status, 409);
});
test("requires the D1 binding and refuses cross-origin writes", async () => {
  const noDb = await invoke({ db:null, payload:writingPayload() });
  assert.equal(noDb.status, 503);
  const cross = await invoke({ origin:"https://attacker.example", payload:writingPayload() });
  assert.equal(cross.status, 403);
});
test("migration defines durable submissions and hashed learner access tokens", () => {
  const sql = readFileSync("migrations/0002_fex_student_submissions.sql", "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS student_submissions/);
  assert.match(sql, /response_text TEXT NOT NULL/);
  assert.match(sql, /REFERENCES learners\(learner_id\)/);
  const tokens = readFileSync("migrations/0004_student_access_tokens.sql", "utf8");
  assert.match(tokens, /CREATE TABLE IF NOT EXISTS student_access_tokens/);
  assert.match(tokens, /token_hash TEXT PRIMARY KEY/);
});
test("all student submission pages attach the learner token and use the D1-backed routes", () => {
  const pages = [
    "lexacademicenglish_multipage/students/engineering/index.html",
    "lexacademicenglish_multipage/students/retail/chapter-2/index.html",
    "lexacademicenglish_multipage/students/retail/chapter-3.html",
    "lexacademicenglish_multipage/students/retail/index.html",
    "lexacademicenglish_multipage/students/retail/learning-path/index.html",
    "lexacademicenglish_multipage/students/progress/index.html",
    "lexacademicenglish_multipage/students/writing/index.html",
    "lexacademicenglish_multipage/students/ielts/index.html",
    "lexacademicenglish_multipage/students/ielts/grammar/index.html",
    "lexacademicenglish_multipage/students/ielts/sentences/index.html",
    "lexacademicenglish_multipage/students/ielts/vocabulary/index.html",
    "lexacademicenglish_multipage/students/ielts/writing/index.html",
    "lexacademicenglish_multipage/students/resources/index.html"
  ];
  for (const path of pages) {
    const page = readFileSync(path, "utf8");
    assert.match(page, /student-access\.js/, path + " must load the learner token bootstrap");
    const scripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    for (const match of scripts) {
      if (/\bsrc\s*=|application\/json/i.test(match[1])) continue;
      if (match[2].trim()) new vm.Script(match[2], { filename:path });
    }
  }
  const access = readFileSync("lexacademicenglish_multipage/assets/student-access.js", "utf8");
  assert.match(access, /X-Student-Access-Token/);
  assert.doesNotMatch(readFileSync(pages[0], "utf8"), /script\.google\.com\/macros/);
  assert.doesNotMatch(readFileSync(pages[1], "utf8"), /script\.google\.com\/macros/);
  const read = path => readFileSync(path, "utf8");
  assert.match(read(pages[0]), /\/students\/api\/homework/);
  assert.match(read(pages[1]), /\/students\/api\/homework/);
  assert.match(read(pages[2]), /\/students\/api\/chapter-3-submit/);
  assert.match(read(pages[3]), /\/students\/retail\/submit/);
  assert.match(read(pages[4]), /\/students\/api\/progress/);
  assert.match(read(pages[5]), /\/students\/api\/progress/);
  assert.match(read(pages[6]), /\/students\/api\/submissions/);
  assert.match(read(pages[7]), /\/students\/api\/submissions/);
  for (const path of pages.slice(8, 12)) assert.match(read(path), /LexIelts\.submitAssessment/);
  const homeworkApi = read("functions/students/api/homework.js");
  assert.match(homeworkApi, /verifyStudentAccess/);
  assert.match(homeworkApi, /INSERT INTO student_submissions/);
  const teacherApi = read("functions/api/teacher-enrolment.js");
  assert.match(teacherApi, /issueStudentAccessToken/);
  assert.match(teacherApi, /studentAccessUrl/);
  assert.match(teacherApi, /ielts-academic/);
  assert.match(read("lexacademicenglish_multipage/teacher/index.html"), /studentAccessLink/);
  assert.match(read("lexacademicenglish_multipage/teacher/index.html"), /enrolCourse/);
  assert.doesNotMatch(read("functions/students/api/submissions.js"), /INSERT INTO course_enrolments/);
  assert.doesNotMatch(read("functions/students/api/homework.js"), /INSERT INTO course_enrolments/);
  assert.match(read("functions/students/api/submissions.js"), /verifyStudentAccess\(request, env, \{ courseId \}\)/);
  assert.match(read("functions/students/api/homework.js"), /verifyStudentAccess\(request, env, \{ courseId \}\)/);
  for (const legacy of ["functions/api/submit-ielts.js","functions/api/submit-writing.js","functions/functions/api/submit-homework.js"]) {
    assert.match(read(legacy), /status = 410/);
  }
});
test("keeps the D1 record when the Google Sheets backup is unavailable", async () => {
  const db = fakeDb(); const sheetCalls = [];
  const payload = { type:"ielts", submissionId:"ielts-12345678", studentName:"Learner", studentEmail:email, category:"IELTS diagnostic", prompt:"Question set", essay:"A complete IELTS response." };
  const r = await invoke({ db, sheetCalls, settings:{ GOOGLE_SHEET_WEBHOOK_URL:"https://script.google.test/exec" }, sheetStatus:503, payload });
  assert.equal(r.status, 200); assert.equal(r.body.recorded, true); assert.equal(r.body.backupStatus, "failed");
  assert.equal(sheetCalls[0].submissionId, "ielts-12345678"); assert.match(sheetCalls[0].details, /A complete IELTS response/);
  assert.equal(db.submissions.get("ielts-12345678").response_text, "A complete IELTS response.");
});
test("enforces IELTS Writing Task 1 and Task 2 minimum word counts", async () => {
  for (const [taskType, count, expected] of [["Task 1",149,150],["Task 2",249,250],["task-1",149,150],["task-2",249,250]]) {
    const r = await invoke({ payload:writingPayload({ submissionId:"short-"+taskType.replace(/\W/g,""), taskType, essayText:words(count) }) });
    assert.equal(r.status, 400); assert.match(r.body.error, new RegExp("at least "+expected+" words"));
  }
  for (const [taskType, count] of [["Task 1",150],["TASK_2",250]]) {
    const r = await invoke({ payload:writingPayload({ submissionId:"valid-"+taskType.replace(/\W/g,""), taskType, essayText:words(count) }) });
    assert.equal(r.status, 200); assert.equal(r.body.wordCount, count);
  }
});function fakeDb() {
  const submissions = new Map(); const calls = [];
  const db = {
    submissions, calls, identity: { learner_id: "learner-1", email },
    prepare(sql) {
      const statement = { values: [], bind(...values) { this.values = values; return this; },
        async run() {
          calls.push({ sql, values: statement.values });
          if (sql.includes("INSERT OR IGNORE INTO student_submissions")) {
            const v = statement.values; const id = v[0]; const exists = submissions.has(id);
            if (!exists) submissions.set(id, { submission_id:id, learner_id:v[1], submission_type:v[3], title:v[4], prompt:v[5], response_text:v[6], score:v[7], result_label:v[8], word_count:v[9], time_spent:v[10], metadata_json:v[11], backup_status:"pending" });
            return { meta: { changes: exists ? 0 : 1 } };
          }
          if (sql.includes("UPDATE student_submissions SET backup_status")) {
            const row = submissions.get(statement.values[3]);
            if (row) { row.backup_status = statement.values[0]; row.backup_synced_at = statement.values[1]; row.backup_error = statement.values[2]; }
          }
          return { meta: { changes: 1 } };
        },
        async first() {
          calls.push({ sql, values: statement.values });
          if (sql.includes("FROM student_access_tokens")) return { learner_id: db.identity.learner_id, email: db.identity.email, course_id: "*" };
          if (sql.includes("FROM student_submissions WHERE submission_id")) return submissions.get(statement.values[0]) || null;
          return null;
        }
      };
      return statement;
    }
  };
  return db;
}
async function invoke({ accessToken = token, db = fakeDb(), payload, settings = {}, origin = "https://lexacademicenglish.co.uk", sheetStatus = 200, sheetCalls = [] } = {}) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url) === "https://script.google.test/exec") { sheetCalls.push(JSON.parse(options.body)); return new Response("OK", { status: sheetStatus }); }
    throw new Error("Unexpected outbound request: " + String(url));
  };
  try {
    const headers = {};
    if (accessToken) headers["X-Student-Access-Token"] = accessToken;
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    if (origin) headers.Origin = origin;
    const request = new Request("https://lexacademicenglish.co.uk/students/api/submissions", { method: "POST", headers, body: payload === undefined ? undefined : JSON.stringify(payload) });
    const response = await onRequestPost({ request, env: { FEX_DB: db, ...settings } });
    return { status: response.status, body: await response.json(), db };
  } finally { globalThis.fetch = originalFetch; }
}
const writingPayload = (overrides = {}) => ({ type:"writing", submissionId:"submission-1234", studentName:"Learner", studentEmail:email, taskType:"Task 2", promptTitle:"A writing prompt", essayText:words(250), timeSpent:"12m 4s", ...overrides });

test("requires a personal learner access token", async () => {
  const r = await invoke({ accessToken: null, payload: writingPayload() });
  assert.equal(r.status, 401);
});
test("uses the learner token identity even if a form supplies a different email", async () => {
  const db = fakeDb();
  const r = await invoke({ db, payload:writingPayload({ studentEmail:"other@example.test" }) });
  assert.equal(r.status, 200);
  assert.equal(db.submissions.get("submission-1234").learner_id, "learner-1");
});
test("stores the complete writing response in the learner-scoped D1 record", async () => {
  const db = fakeDb(); const sheetCalls = [];
  const r = await invoke({ db, sheetCalls, settings:{ GOOGLE_SHEET_WEBHOOK_URL:"https://script.google.test/exec" }, payload:writingPayload() });
  assert.equal(r.status, 200); assert.equal(r.body.recorded, true); assert.equal(r.body.submissionId, "submission-1234"); assert.equal(r.body.backupStatus, "synced");
  assert.equal(sheetCalls.length, 1); assert.equal(sheetCalls[0].action, "log_writing"); assert.equal(sheetCalls[0].submissionId, "submission-1234");
  const saved = db.submissions.get("submission-1234");
  assert.ok(saved); assert.equal(saved.submission_type, "writing"); assert.equal(saved.response_text, words(250)); assert.equal(saved.backup_status, "synced");
});
test("submission references are idempotent and cannot be reused by another learner", async () => {
  const db = fakeDb(); const payload = writingPayload();
  assert.equal((await invoke({ db, payload })).status, 200);
  assert.equal((await invoke({ db, payload })).status, 200);
  db.identity = { learner_id:"learner-2", email:"other@example.test" };
  const third = await invoke({ db, accessToken:"d".repeat(64), payload:writingPayload({ studentEmail:"other@example.test" }) });
  assert.equal(third.status, 409);
});
test("requires the D1 binding and refuses cross-origin writes", async () => {
  const noDb = await invoke({ db:null, payload:writingPayload() });
  assert.equal(noDb.status, 503);
  const cross = await invoke({ origin:"https://attacker.example", payload:writingPayload() });
  assert.equal(cross.status, 403);
});
test("migration defines durable submissions and hashed learner access tokens", () => {
  const sql = readFileSync("migrations/0002_fex_student_submissions.sql", "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS student_submissions/);
  assert.match(sql, /response_text TEXT NOT NULL/);
  assert.match(sql, /REFERENCES learners\(learner_id\)/);
  const tokens = readFileSync("migrations/0004_student_access_tokens.sql", "utf8");
  assert.match(tokens, /CREATE TABLE IF NOT EXISTS student_access_tokens/);
  assert.match(tokens, /token_hash TEXT PRIMARY KEY/);
});
test("all student submission pages attach the learner token and use the D1-backed routes", () => {
  const pages = [
    "lexacademicenglish_multipage/students/engineering/index.html",
    "lexacademicenglish_multipage/students/retail/chapter-2/index.html",
    "lexacademicenglish_multipage/students/retail/chapter-3.html",
    "lexacademicenglish_multipage/students/retail/index.html",
    "lexacademicenglish_multipage/students/retail/learning-path/index.html",
    "lexacademicenglish_multipage/students/progress/index.html",
    "lexacademicenglish_multipage/students/writing/index.html",
    "lexacademicenglish_multipage/students/ielts/index.html",
    "lexacademicenglish_multipage/students/ielts/grammar/index.html",
    "lexacademicenglish_multipage/students/ielts/sentences/index.html",
    "lexacademicenglish_multipage/students/ielts/vocabulary/index.html",
    "lexacademicenglish_multipage/students/ielts/writing/index.html",
    "lexacademicenglish_multipage/students/resources/index.html"
  ];
  for (const path of pages) {
    const page = readFileSync(path, "utf8");
    assert.match(page, /student-access\.js/, path + " must load the learner token bootstrap");
    const scripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    for (const match of scripts) {
      if (/\bsrc\s*=|application\/json/i.test(match[1])) continue;
      if (match[2].trim()) new vm.Script(match[2], { filename:path });
    }
  }
  const access = readFileSync("lexacademicenglish_multipage/assets/student-access.js", "utf8");
  assert.match(access, /X-Student-Access-Token/);
  assert.doesNotMatch(readFileSync(pages[0], "utf8"), /script\.google\.com\/macros/);
  assert.doesNotMatch(readFileSync(pages[1], "utf8"), /script\.google\.com\/macros/);
  const read = path => readFileSync(path, "utf8");
  assert.match(read(pages[0]), /\/students\/api\/homework/);
  assert.match(read(pages[1]), /\/students\/api\/homework/);
  assert.match(read(pages[2]), /\/students\/api\/chapter-3-submit/);
  assert.match(read(pages[3]), /\/students\/retail\/submit/);
  assert.match(read(pages[4]), /\/students\/api\/progress/);
  assert.match(read(pages[5]), /\/students\/api\/progress/);
  assert.match(read(pages[6]), /\/students\/api\/submissions/);
  assert.match(read(pages[7]), /\/students\/api\/submissions/);
  for (const path of pages.slice(8, 12)) assert.match(read(path), /LexIelts\.submitAssessment/);
  const homeworkApi = read("functions/students/api/homework.js");
  assert.match(homeworkApi, /verifyStudentAccess/);
  assert.match(homeworkApi, /INSERT INTO student_submissions/);
  const teacherApi = read("functions/api/teacher-enrolment.js");
  assert.match(teacherApi, /issueStudentAccessToken/);
  assert.match(teacherApi, /studentAccessUrl/);
  assert.match(teacherApi, /ielts-academic/);
  assert.match(read("lexacademicenglish_multipage/teacher/index.html"), /studentAccessLink/);
  assert.match(read("lexacademicenglish_multipage/teacher/index.html"), /enrolCourse/);
  assert.doesNotMatch(read("functions/students/api/submissions.js"), /INSERT INTO course_enrolments/);
  assert.doesNotMatch(read("functions/students/api/homework.js"), /INSERT INTO course_enrolments/);
  assert.match(read("functions/students/api/submissions.js"), /verifyStudentAccess\(request, env, \{ courseId \}\)/);
  assert.match(read("functions/students/api/homework.js"), /verifyStudentAccess\(request, env, \{ courseId \}\)/);
  for (const legacy of ["functions/api/submit-ielts.js","functions/api/submit-writing.js","functions/functions/api/submit-homework.js"]) {
    assert.match(read(legacy), /status = 410/);
  }
});
test("keeps the D1 record when the Google Sheets backup is unavailable", async () => {
  const db = fakeDb(); const sheetCalls = [];
  const payload = { type:"ielts", submissionId:"ielts-12345678", studentName:"Learner", studentEmail:email, category:"IELTS diagnostic", prompt:"Question set", essay:"A complete IELTS response." };
  const r = await invoke({ db, sheetCalls, settings:{ GOOGLE_SHEET_WEBHOOK_URL:"https://script.google.test/exec" }, sheetStatus:503, payload });
  assert.equal(r.status, 200); assert.equal(r.body.recorded, true); assert.equal(r.body.backupStatus, "failed");
  assert.equal(sheetCalls[0].submissionId, "ielts-12345678"); assert.match(sheetCalls[0].details, /A complete IELTS response/);
  assert.equal(db.submissions.get("ielts-12345678").response_text, "A complete IELTS response.");
});
test("enforces IELTS Writing Task 1 and Task 2 minimum word counts", async () => {
  for (const [taskType, count, expected] of [["Task 1",149,150],["Task 2",249,250],["task-1",149,150],["task-2",249,250]]) {
    const r = await invoke({ payload:writingPayload({ submissionId:"short-"+taskType.replace(/\W/g,""), taskType, essayText:words(count) }) });
    assert.equal(r.status, 400); assert.match(r.body.error, new RegExp("at least "+expected+" words"));
  }
  for (const [taskType, count] of [["Task 1",150],["TASK_2",250]]) {
    const r = await invoke({ payload:writingPayload({ submissionId:"valid-"+taskType.replace(/\W/g,""), taskType, essayText:words(count) }) });
    assert.equal(r.status, 200); assert.equal(r.body.wordCount, count);
  }
});
