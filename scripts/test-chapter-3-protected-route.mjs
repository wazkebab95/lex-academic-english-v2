import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const handler = await readFile(new URL("../functions/students/api/chapter-3-submit.js", import.meta.url), "utf8");
const page = await readFile(new URL("../lexacademicenglish_multipage/students/retail/chapter-3.html", import.meta.url), "utf8");
const access = await readFile(new URL("../functions/_shared/student-access.js", import.meta.url), "utf8");
test("Chapter 3 handler verifies the password-free learner token through D1", () => {
  assert.match(handler, /verifyStudentAccess/);
  assert.match(handler, /X-Student-Access-Token/, "shared token verifier must read the learner token header");
  assert.match(access, /student_access_tokens/);
  assert.doesNotMatch(handler, /Cf-Access-Jwt-Assertion/);
});
test("Chapter 3 handler checks Retail enrolment and persists the complete answers", () => {
  assert.match(handler, /e\.status='active'/);
  assert.match(handler, /INSERT INTO student_submissions/);
  assert.match(handler, /retail-business-english/);
});
test("Chapter 3 page loads the token bootstrap and calls the protected route", () => {
  assert.match(page, /student-access\.js/);
  assert.match(page, /\/students\/api\/chapter-3-submit/);
  assert.doesNotMatch(page, /fetch\('\/api\/chapter-3-submit'/);
});
