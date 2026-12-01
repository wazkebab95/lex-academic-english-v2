import test from "node:test";import assert from "node:assert/strict";import {readFile} from "node:fs/promises";
const handler=await readFile(new URL("../functions/students/api/chapter-3-submit.js",import.meta.url),"utf8");
const page=await readFile(new URL("../lexacademicenglish_multipage/students/retail/chapter-3.html",import.meta.url),"utf8");
test("protected handler verifies Access JWT cryptographically",()=>{assert.match(handler,/Cf-Access-Jwt-Assertion/);assert.match(handler,/crypto\.subtle\.verify/);assert.match(handler,/claims\.iss!==issuer/);assert.match(handler,/audiences\.includes\(audience\)/);assert.match(handler,/claims\.exp/);});
test("protected handler checks course enrolment before saving",()=>{assert.match(handler,/e\.status='active'/);assert.match(handler,/INSERT INTO student_submissions/);});
test("Chapter 3 page calls protected route",()=>{assert.match(page,/\/students\/api\/chapter-3-submit/);assert.doesNotMatch(page,/fetch\('\/api\/chapter-3-submit'/);});