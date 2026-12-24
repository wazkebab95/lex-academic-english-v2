import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

globalThis.crypto ||= webcrypto;
const helperSource = readFileSync("functions/_shared/student-access.js", "utf8");
const { issueStudentAccessToken, verifyStudentAccess } = await import(
  "data:text/javascript;base64," + Buffer.from(helperSource).toString("base64")
);
const learner = {
  learner_id: "learner-123",
  email: "student@example.test",
  course_id: "retail-business-english"
};

function db(authorised = true, tokenCourseId = learner.course_id) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const statement = {
        values: [],
        bind(...values) { this.values = values; return this; },
        async run() {
          calls.push({ sql, values: this.values });
          return { success: true };
        },
        async first() {
          calls.push({ sql, values: this.values });
          if (!authorised || !sql.includes("student_access_tokens")) return null;
          const requestedCourseId = this.values[1];
          if (requestedCourseId && requestedCourseId !== tokenCourseId) return null;
          return { ...learner, course_id: tokenCourseId };
        }
      };
      return statement;
    }
  };
}

test("issues a random private link, stores only its hash and scopes it to one course", async () => {
  const store = db();
  const token = await issueStudentAccessToken(store, learner.learner_id, "retail-business-english");
  assert.match(token, /^[a-f0-9]{64}$/);
  const revoke = store.calls.find(x => x.sql.startsWith("UPDATE student_access_tokens SET revoked_at"));
  assert.deepEqual(revoke.values, [learner.learner_id, "retail-business-english"]);
  assert.match(revoke.sql, /course_id=\?/);
  const insert = store.calls.find(x => x.sql.startsWith("INSERT INTO student_access_tokens"));
  assert.ok(insert);
  assert.notEqual(insert.values[0], token);
  assert.equal(insert.values[1], learner.learner_id);
  assert.equal(insert.values[2], "retail-business-english");
});

test("validates the private link against its exact course and active enrolment", async () => {
  const request = new Request("https://lexacademicenglish.co.uk/students/api/progress", {
    headers: { "X-Student-Access-Token": "a".repeat(64) }
  });
  const identity = await verifyStudentAccess(request, { FEX_DB: db() }, { courseId: "retail-business-english" });
  assert.deepEqual(identity, { learnerId: learner.learner_id, email: learner.email });
});

test("rejects a learner link issued for a different course", async () => {
  const request = new Request("https://lexacademicenglish.co.uk/students/api/progress", {
    headers: { "X-Student-Access-Token": "a".repeat(64) }
  });
  await assert.rejects(
    () => verifyStudentAccess(request, { FEX_DB: db() }, { courseId: "ielts-academic" }),
    /invalid or has expired/i
  );
});

test("rejects missing, unknown, expired or revoked learner links", async () => {
  const missing = new Request("https://lexacademicenglish.co.uk/students/api/progress");
  await assert.rejects(() => verifyStudentAccess(missing, { FEX_DB: db() }), /personal learner link/i);
  const unknown = new Request("https://lexacademicenglish.co.uk/students/api/progress", {
    headers: { "X-Student-Access-Token": "b".repeat(64) }
  });
  await assert.rejects(() => verifyStudentAccess(unknown, { FEX_DB: db(false) }), /invalid or has expired/i);
});

test("fails closed without the FEX_DB binding", async () => {
  const request = new Request("https://lexacademicenglish.co.uk/students/api/progress", {
    headers: { "X-Student-Access-Token": "a".repeat(64) }
  });
  await assert.rejects(() => verifyStudentAccess(request, {}), /storage is not configured/i);
});

test("rejects token issuance without a valid course identifier", async () => {
  await assert.rejects(() => issueStudentAccessToken(db(), learner.learner_id), /valid course ID is required/i);
  await assert.rejects(() => issueStudentAccessToken(db(), learner.learner_id, "*"), /valid course ID is required/i);
});

test("rotates learner links independently for each course", async () => {
  const store = db();
  await issueStudentAccessToken(store, learner.learner_id, "retail-business-english");
  await issueStudentAccessToken(store, learner.learner_id, "ielts-academic");
  const rotations = store.calls.filter(x => x.sql.startsWith("UPDATE student_access_tokens SET revoked_at"));
  assert.equal(rotations.length, 2);
  assert.deepEqual(rotations.map(x => x.values), [
    [learner.learner_id, "retail-business-english"],
    [learner.learner_id, "ielts-academic"]
  ]);
});

test("browser stores multiple course links and selects the matching token per API route", async () => {
  const values = new Map();
  const makeWindow = href => {
    let cleaned = "";
    let lastHeaders = null;
    const window = {
      location: { href, origin: "https://lexacademicenglish.co.uk" },
      sessionStorage: {
        setItem: (key, value) => values.set(key, value),
        getItem: key => values.get(key) || null,
        removeItem: key => values.delete(key)
      },
      history: { replaceState: (_a, _b, url) => { cleaned = url; } },
      fetch: async (_input, init) => {
        lastHeaders = init.headers;
        return new Response("ok");
      }
    };
    vm.runInNewContext(readFileSync("lexacademicenglish_multipage/assets/student-access.js", "utf8"), {
      window, document: { title: "Students" }, URL, URLSearchParams, Headers, Request
    });
    return {
      window,
      cleaned: () => cleaned,
      headers: () => new Headers(lastHeaders)
    };
  };

  const retailToken = "c".repeat(64);
  const engineeringToken = "d".repeat(64);
  const retail = makeWindow("https://lexacademicenglish.co.uk/students/#access=" + retailToken + "&course=retail-business-english");
  assert.equal(retail.cleaned(), "/students/");
  await retail.window.fetch("/students/api/progress");
  assert.equal(retail.headers().get("X-Student-Access-Token"), retailToken);

  const engineering = makeWindow("https://lexacademicenglish.co.uk/students/#access=" + engineeringToken + "&course=engineering-english");
  assert.equal(engineering.cleaned(), "/students/");
  await engineering.window.fetch("/students/api/homework", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ department: "Electrical & Electronics Engineering" })
  });
  assert.equal(engineering.headers().get("X-Student-Access-Token"), engineeringToken);

  await engineering.window.fetch("/students/api/progress");
  assert.equal(engineering.headers().get("X-Student-Access-Token"), retailToken);
  assert.equal(engineering.window.FexStudentAccess.hasLink(), true);
  assert.equal(engineering.window.FexStudentAccess.getToken("engineering-english"), engineeringToken);
});

test("removes obsolete wildcard learner links without storing an unscoped token", () => {
  const values = new Map();
  let cleaned = "";
  const window = {
    location: {
      href: "https://lexacademicenglish.co.uk/students/#access=" + "e".repeat(64),
      origin: "https://lexacademicenglish.co.uk"
    },
    sessionStorage: {
      setItem: (key, value) => values.set(key, value),
      getItem: key => values.get(key) || null,
      removeItem: key => values.delete(key)
    },
    history: { replaceState: (_a, _b, url) => { cleaned = url; } },
    fetch: async () => new Response("ok")
  };
  vm.runInNewContext(readFileSync("lexacademicenglish_multipage/assets/student-access.js", "utf8"), {
    window, document: { title: "Students" }, URL, URLSearchParams, Headers, Request
  });
  assert.equal(cleaned, "/students/");
  assert.equal(window.FexStudentAccess.hasLink(), false);
  assert.equal(values.has("fex_student_access_tokens_v1"), false);
});

test("every student page loads the password-free access bridge", () => {
  const pages = [
    "lexacademicenglish_multipage/students/index.html",
    "lexacademicenglish_multipage/students/resources/index.html",
    "lexacademicenglish_multipage/students/engineering/index.html",
    "lexacademicenglish_multipage/students/retail/index.html",
    "lexacademicenglish_multipage/students/retail/chapter-2/index.html",
    "lexacademicenglish_multipage/students/retail/chapter-3.html",
    "lexacademicenglish_multipage/students/retail/learning-path/index.html",
    "lexacademicenglish_multipage/students/ielts/index.html",
    "lexacademicenglish_multipage/students/ielts/grammar/index.html",
    "lexacademicenglish_multipage/students/ielts/sentences/index.html",
    "lexacademicenglish_multipage/students/ielts/vocabulary/index.html",
    "lexacademicenglish_multipage/students/ielts/writing/index.html",
    "lexacademicenglish_multipage/students/writing/index.html",
    "lexacademicenglish_multipage/students/progress/index.html"
  ];
  for (const path of pages) assert.match(readFileSync(path, "utf8"), /\/assets\/student-access\.js/, path);
});

test("private learning and specialist assessment routes remain protected while reviewed submissions use name and email", () => {
  for (const path of [
    "functions/students/api/progress.js",
    "functions/students/api/homework.js",
    "functions/students/retail/submit.js",
    "functions/students/api/chapter-3-submit.js"
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /verifyStudentAccess/, path);
    assert.doesNotMatch(source, /Cf-Access-Jwt-Assertion/, path);
  }
  const reviewed = readFileSync("functions/students/api/submissions.js", "utf8");
  assert.doesNotMatch(reviewed, /verifyStudentAccess/);
  assert.match(reviewed, /body\.studentEmail/);
  assert.match(reviewed, /INSERT INTO course_enrolments/);
  assert.doesNotMatch(reviewed,/DO UPDATE SET status='active'/);
  assert.match(readFileSync("functions/api/chapter-3-submit.js", "utf8"), /students\/api\/chapter-3-submit/);
});

test("legacy unprotected homework route is retired", () => {
  assert.match(readFileSync("functions/functions/api/submit-homework.js", "utf8"), /410/);
});

test("migration stores token hashes, expiry and revocation state", () => {
  const sql = readFileSync("migrations/0004_student_access_tokens.sql", "utf8");
  assert.match(sql, /token_hash TEXT PRIMARY KEY/);
  assert.match(sql, /expires_at TEXT NOT NULL/);
  assert.match(sql, /revoked_at TEXT/);
  assert.match(sql, /REFERENCES learners/);
});

test("teacher enrolment validates the selected course and issues course-scoped links", () => {
  const api = readFileSync("functions/api/teacher-enrolment.js", "utf8");
  const page = readFileSync("lexacademicenglish_multipage/teacher/index.html", "utf8");
  assert.match(api, /resolveCourseId, COURSE_CATALOG/);
  assert.ok(api.includes("resolveCourseId(payload?.courseId)"));
  assert.match(api, /issueStudentAccessToken\(env\.FEX_DB, learner\.learner_id, courseId\)/);
  assert.match(api, /studentAccessUrl/);
  assert.match(api, /&course=/);
  assert.match(page, /id="enrolCourse"/);
  assert.match(page, /id="studentAccessLink"/);
  assert.match(page, /copyStudentAccessLink/);
});


test("browser captures query-string learner links, stores them by course and removes credentials from the address bar", () => {
  const token = "f".repeat(64);
  const values = new Map();
  let cleaned = "";
  const window = {
    location: {
      href: "https://lexacademicenglish.co.uk/students/?access=" + token + "&course=retail-business-english",
      origin: "https://lexacademicenglish.co.uk"
    },
    sessionStorage: {
      setItem: (key, value) => values.set(key, value),
      getItem: key => values.get(key) || null,
      removeItem: key => values.delete(key)
    },
    history: { replaceState: (_a, _b, url) => { cleaned = url; } },
    fetch: async () => new Response("ok")
  };

  vm.runInNewContext(readFileSync("lexacademicenglish_multipage/assets/student-access.js", "utf8"), {
    window, document: { title: "Students" }, URL, URLSearchParams, Headers, Request
  });

  assert.equal(cleaned, "/students/");
  assert.deepEqual(JSON.parse(values.get("fex_student_access_tokens_v1")), {
    "retail-business-english": token
  });
  assert.equal(window.FexStudentAccess.getToken("retail-business-english"), token);
  assert.equal(window.FexStudentAccess.hasLink(), true);
});
