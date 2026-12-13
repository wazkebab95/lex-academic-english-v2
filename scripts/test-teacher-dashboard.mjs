import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const page = await readFile(new URL("../lexacademicenglish_multipage/teacher/index.html", import.meta.url), "utf8");

test("teacher dashboard has learner and submission views", () => {
  assert.ok(page.includes('data-view="learners"'));
  assert.ok(page.includes('data-view="submissions"'));
  assert.ok(page.includes('id="learnerBody"'));
  assert.ok(page.includes('id="submissionBody"'));
});

test("teacher dashboard loads only through the protected teacher API", () => {
  assert.ok(page.includes("fetch('/api/teacher-data'"));
  assert.ok(page.includes("credentials:'same-origin'"));
  assert.ok(page.includes("cache:'no-store'"));
  assert.ok(page.includes('name="robots" content="noindex,nofollow"'));
});

test("untrusted learner content is rendered as text, not HTML", () => {
  assert.ok(page.includes("textContent"));
  assert.doesNotMatch(page, /\.innerHTML\s*=/);
  assert.doesNotMatch(page, /insertAdjacentHTML\s*\(/);
});

test("dashboard distinguishes expired and unauthorised teacher sessions", () => {
  assert.ok(page.includes("response.status===401"));
  assert.ok(page.includes("response.status===403"));
  assert.ok(page.includes("response.redirected"));
});

test("dashboard does not invent course completion or review states", () => {
  assert.doesNotMatch(page, /Needs review|Completed modules|Average progress/);
  assert.match(page, /summary derived from recorded learner activity/i);
});


test("failed refresh preserves the last successful sync state and records", () => {
  assert.ok(page.includes("dataset.lastSynced"));
  assert.ok(page.includes("last successfully loaded records remain visible"));
  assert.ok(page.includes("Refresh failed · showing last successful data"));
});

test("dashboard includes non-writing, non-IELTS D1 submission types", () => {
  assert.ok(page.includes("data.allSubmissions"));
  assert.ok(page.includes("stream:'submission'"));
  assert.ok(page.includes("Student exercise"));
  assert.ok(page.includes("Sheets backup: "));
});

test("teacher enrolment captures a learner name and the selected course", () => {
  assert.ok(page.includes('id="enrolName"'));
  assert.ok(page.includes('id="enrolEmail"'));
  assert.ok(page.includes('id="enrolCourse"'));
  assert.ok(page.includes("JSON.stringify({fullName,email,courseId:el(\"enrolCourse\").value})"));
});

test("teacher directory shows course enrolments and access-link readiness", () => {
  assert.ok(page.includes("has_valid_access_link"));
  assert.ok(page.includes("Course enrolments"));
  assert.ok(page.includes("link ready"));
  assert.ok(page.includes("link needed"));
});
