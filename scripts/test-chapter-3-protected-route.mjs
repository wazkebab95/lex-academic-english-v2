import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const handler=await readFile(new URL("../functions/students/api/chapter-3-submit.js",import.meta.url),"utf8");
const page=await readFile(new URL("../lexacademicenglish_multipage/students/retail/chapter-3.html",import.meta.url),"utf8");
const access=await readFile(new URL("../functions/_shared/student-access.js",import.meta.url),"utf8");
test("Chapter 3 uses the shared password-free learner-link verifier",()=>{assert.match(handler,/verifyStudentAccess/);assert.match(handler,/X-Student-Access-Token/);assert.doesNotMatch(handler,/Cf-Access-Jwt-Assertion/);assert.match(access,/student_access_tokens/);assert.match(access,/revoked_at/);assert.match(access,/expires_at/);});
test("Chapter 3 checks active Retail enrolment and persists the graded result",()=>{assert.match(handler,/e\.status='active'/);assert.match(handler,/INSERT INTO student_submissions/);});
test("Chapter 3 page loads the access bridge and calls the protected route",()=>{assert.match(page,/student-access\.js/);assert.match(page,/\/students\/api\/chapter-3-submit/);assert.doesNotMatch(page,/fetch\(['"]\/api\/chapter-3-submit/);});
