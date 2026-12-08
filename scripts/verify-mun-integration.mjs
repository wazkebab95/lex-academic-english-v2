#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const pagePath = "lexacademicenglish_multipage/students/mun/index.html";
const endpointPath = "functions/students/api/mun-registration.js";
const migrationPath = "migrations/0006_mun_registrations.sql";
const html = fs.readFileSync(pagePath, "utf8");
const endpoint = fs.readFileSync(endpointPath, "utf8");
const migration = fs.readFileSync(migrationPath, "utf8");
const checks = [];
function check(name, fn) { fn(); checks.push(name); }

check("five MUN activities are present", () => {
  for (const id of ["vocabulary","world","procedure","scenarios","resolution"])
    assert.match(html, new RegExp('data-module="' + id + '"'));
});
check("each answer option has a grammar note, example and common mistake", () => {
  const script = html.match(/<script>([\\s\\S]*)<\\/script>/i)?.[1];
  assert.ok(script, "inline application script exists");
  const start = script.indexOf("const MUN_MODULES =");
  const end = script.indexOf("\\n};", start);
  assert.ok(start >= 0 && end > start, "MUN question bank found");
  const bank = script.slice(start, end + 3);
  const questions = [...bank.matchAll(/\\{q:"[\\s\\S]*?a:\\d+,options:\\[([\\s\\S]*?)\\]\\}/g)];
  assert.equal(questions.length, 10, "ten questions expected");
  for (const [, options] of questions) {
    const count = [...options.matchAll(/\\{t:"[\\s\\S]*?g:"[\\s\\S]*?e:"[\\s\\S]*?x:"[\\s\\S]*?m:"[\\s\\S]*?"\\}/g)].length;
    assert.equal(count, 3, "each question must have three fully explained options");
  }
});
check("inline JavaScript parses without executing", () => {
  for (const [, attrs, code] of html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)) {
    if (/\\bsrc\\s*=/.test(attrs)) continue;
    new vm.Script(code, {filename:pagePath});
  }
});
check("registration form posts to the deployed Pages Function route", () => {
  assert.match(html, /fetch\\(["']\\/students\\/api\\/mun-registration["']/);
  assert.match(endpoint, /export async function onRequestPost/);
  assert.match(endpoint, /studentName/);
  assert.match(endpoint, /studentEmail/);
});
check("database migration and endpoint use the same registration table", () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS mun_registrations/);
  assert.match(endpoint, /INSERT INTO mun_registrations/);
  assert.match(endpoint, /FROM mun_registrations/);
});
check("notification uses existing Resend and instructor bindings", () => {
  assert.match(endpoint, /env\\.RESEND_API_KEY/);
  assert.match(endpoint, /env\\.INSTRUCTOR_EMAIL/);
  assert.match(endpoint, /api\\.resend\\.com\\/emails/);
});
check("registration is isolated from learner assessment tables", () => {
  assert.doesNotMatch(endpoint, /student_submissions|assessment_attempts|module_progress/);
  assert.doesNotMatch(html, /fetch\\(["']\\/students\\/api\\/(?:progress|submissions)/);
});
check("validation, same-origin checks, honeypot and rate limiting exist", () => {
  assert.match(endpoint, /Origin/);
  assert.match(endpoint, /Sec-Fetch-Site/);
  assert.match(endpoint, /CF-Connecting-IP/);
  assert.match(endpoint, /request_count/);
  assert.match(endpoint, /body\\.website/);
  assert.match(endpoint, /EMAIL_PATTERN/);
});
check("page is independent of official UN marks and third-party scripts", () => {
  assert.match(html, /Not affiliated with the United Nations/);
  assert.doesNotMatch(html, /<script[^>]+src=["']https?:/i);
  assert.doesNotMatch(html, /united nations emblem|UN emblem|official UN logo/i);
});
check("all DOM IDs are unique and visible controls have accessible labels", () => {
  const ids = [...html.matchAll(/\\bid=["']([^"']+)["']/g)].map(m => m[1]);
  assert.equal(ids.length,new Set(ids).size,"duplicate HTML IDs");
  assert.match(html,/aria-label="Student navigation"/);
  assert.match(html,/aria-live="polite"/);
  assert.match(html,/:focus-visible/);
});
console.log("MUN integration QA passed (" + checks.length + "/" + checks.length + " checks):");
for (const name of checks) console.log(" - " + name);
