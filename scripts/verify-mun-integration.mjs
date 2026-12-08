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
check("question bank has ten questions and three fully explained answers per question", () => {
  const script = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .find(([, attrs]) => !/\bsrc\s*=/.test(attrs))?.[2];
  assert.ok(script, "inline application script exists");
  const start = script.indexOf("const MUN_MODULES =");
  const end = script.indexOf("\n};", start);
  assert.ok(start >= 0 && end > start, "MUN question bank found");
  const literal = script.slice(start + "const MUN_MODULES =".length, end + 2);
  const sandbox = {};
  vm.runInNewContext("globalThis.bank = " + literal, sandbox);
  const modules = Object.values(sandbox.bank);
  assert.equal(modules.length, 5);
  const questions = modules.flatMap(module => module.questions);
  assert.equal(questions.length, 10);
  for (const question of questions) {
    assert.ok(Number.isInteger(question.a) && question.a >= 0 && question.a < question.options.length);
    assert.equal(question.options.length, 3);
    for (const option of question.options) {
      for (const key of ["t","g","e","x","m"])
        assert.ok(typeof option[key] === "string" && option[key].trim(), "missing answer explanation field " + key);
    }
  }
});
check("all inline JavaScript parses without executing", () => {
  for (const [, attrs, code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/.test(attrs)) continue;
    new vm.Script(code, {filename:pagePath});
  }
  new vm.Script(endpoint.replace("export async function onRequestPost", "async function onRequestPost"), {filename:endpointPath});
});
check("registration form calls the matching Pages Function route", () => {
  assert.match(html, /fetch\(["']\/students\/api\/mun-registration["']/);
  assert.match(endpoint, /export async function onRequestPost/);
  assert.match(endpoint, /studentName/);
  assert.match(endpoint, /studentEmail/);
  assert.match(endpoint, /body\.consent !== true/);
  assert.match(html, /registration-consent/);
  assert.match(html, /consent:document\\.getElementById\\("registration-consent"\\)\\.checked/);
});
check("migration and endpoint agree on separate registration and rate-limit tables", () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS mun_registrations/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS mun_registration_rate_limits/);
  assert.match(endpoint, /INSERT INTO mun_registrations/);
  assert.match(endpoint, /FROM mun_registrations/);
  assert.match(endpoint, /mun_registration_rate_limits/);
});
check("notification uses existing Resend and instructor bindings", () => {
  assert.match(endpoint, /env\.RESEND_API_KEY/);
  assert.match(endpoint, /env\.INSTRUCTOR_EMAIL/);
  assert.match(endpoint, /api\.resend\.com\/emails/);
});
check("quiz answers are not submitted to learner assessment endpoints", () => {
  assert.doesNotMatch(endpoint, /student_submissions|assessment_attempts|module_progress/);
  assert.doesNotMatch(html, /fetch\(["']\/students\/api\/(?:progress|submissions)/);
  assert.match(html, /Quiz responses remain in your current browser session and are not submitted/);
});
check("request validation, same-origin controls, honeypot and rate limit are present", () => {
  assert.match(endpoint, /Origin/);
  assert.match(endpoint, /Sec-Fetch-Site/);
  assert.match(endpoint, /CF-Connecting-IP/);
  assert.match(endpoint, /request_count/);
  assert.match(endpoint, /body\.website/);
  assert.match(endpoint, /EMAIL_PATTERN/);
});
check("page has no third-party script dependencies or official UN branding", () => {
  assert.match(html, /Not affiliated with the United Nations/);
  assert.doesNotMatch(html, /<script[^>]+src=["']https?:/i);
  assert.doesNotMatch(html, /united nations emblem|UN emblem|official UN logo/i);
});
check("HTML IDs are unique and controls have accessibility hooks", () => {
  const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]);
  assert.equal(ids.length, new Set(ids).size, "duplicate HTML IDs");
  assert.match(html, /aria-label="Student navigation"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /:focus-visible/);
});
console.log("MUN integration QA passed (" + checks.length + "/" + checks.length + " checks):");
for (const name of checks) console.log(" - " + name);
