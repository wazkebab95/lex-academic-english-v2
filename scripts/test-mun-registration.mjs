import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { webcrypto } from "node:crypto";

const source = fs.readFileSync("functions/students/api/mun-registration.js", "utf8")
  .replace("export async function onRequestPost", "async function onRequestPost") +
  "\nglobalThis.__handler = onRequestPost;";
let providerStatuses = [200];
const sentEmails = [];
const sandbox = {
  TextEncoder, crypto: webcrypto, URL, Request, Response, AbortController,
  setTimeout, clearTimeout,
  fetch: async (url, options) => {
    sentEmails.push({url, options});
    const status = providerStatuses.length ? providerStatuses.shift() : 200;
    return new Response("", {status});
  }
};
vm.runInNewContext(source, sandbox, {filename:"mun-registration.js"});
const handler = sandbox.__handler;

class FakeD1 {
  constructor() { this.registrations = new Map(); this.rates = new Map(); }
  prepare(sql) {
    const db = this;
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async run() {
        if (sql.startsWith("DELETE FROM mun_registration_rate_limits")) return {meta:{changes:0}};
        if (sql.startsWith("INSERT INTO mun_registration_rate_limits")) {
          const key = args[0] + "|" + args[1];
          db.rates.set(key, (db.rates.get(key) || 0) + 1);
          return {meta:{changes:1}};
        }
        if (sql.startsWith("INSERT INTO mun_registrations")) {
          const [id,name,email,school,year,experience] = args;
          const key = String(email).toLowerCase();
          const previous = db.registrations.get(key);
          db.registrations.set(key, {
            registration_id: previous?.registration_id || id,
            student_name: name, student_email: key, school_name: school,
            year_group: year, experience_level: experience,
            notification_status: previous?.notification_status || "pending",
            notification_claimed_at: previous?.notification_claimed_at || null,
            notification_sent_at: previous?.notification_sent_at || null
          });
          return {meta:{changes:1}};
        }
        if (sql.startsWith("UPDATE mun_registrations SET notification_claimed_at")) {
          const row = [...db.registrations.values()].find(item => item.registration_id === args[0]);
          if (row && row.notification_status !== "sent" && !row.notification_claimed_at) {
            row.notification_claimed_at = "claimed";
            return {meta:{changes:1}};
          }
          return {meta:{changes:0}};
        }
        if (sql.startsWith("UPDATE mun_registrations SET notification_status")) {
          const [status,sentAt,id] = args;
          const row = [...db.registrations.values()].find(item => item.registration_id === id);
          if (row) { row.notification_status = status; row.notification_sent_at = sentAt; row.notification_claimed_at = null; }
          return {meta:{changes:row ? 1 : 0}};
        }
        throw new Error("Unexpected D1 run SQL: " + sql);
      },
      async first() {
        if (sql.startsWith("SELECT request_count")) return {request_count:db.rates.get(args[0] + "|" + args[1]) || 0};
        if (sql.startsWith("SELECT registration_id,notification_status")) return db.registrations.get(String(args[0]).toLowerCase()) || null;
        if (sql.startsWith("SELECT registration_id,student_name")) return db.registrations.get(String(args[0]).toLowerCase()) || null;
        throw new Error("Unexpected D1 first SQL: " + sql);
      }
    };
  }
}
function makeRequest(payload, overrides={}) {
  return new Request("https://fex.test/students/api/mun-registration", {
    method:"POST",
    headers:{"Content-Type":"application/json","Origin":"https://fex.test","CF-Connecting-IP":"192.0.2.10",...overrides},
    body:JSON.stringify(payload)
  });
}
const valid = {
  studentName:"Amina Delegate", studentEmail:"Amina@example.com",
  schoolName:"Example School", yearGroup:"Year 10",
  experienceLevel:"First conference", consent:true
};
async function call(payload, env, overrides={}) {
  const response = await handler({request:makeRequest(payload,overrides),env});
  return {response,body:await response.json()};
}
const db = new FakeD1();
const env = {FEX_DB:db,RESEND_API_KEY:"test-key",INSTRUCTOR_EMAIL:"teacher@example.com"};

{
  const {response,body} = await call({...valid,studentEmail:"not-an-email"},env);
  assert.equal(response.status,400); assert.equal(body.ok,false);
}
{
  const {response,body} = await call({...valid,consent:false},env);
  assert.equal(response.status,400); assert.match(body.error,/confirm/i);
}
{
  const {response} = await call(valid,env,{"Origin":"https://attacker.test"});
  assert.equal(response.status,403);
}
{
  const {response,body} = await call(valid,env);
  assert.equal(response.status,201); assert.equal(body.ok,true);
  assert.equal(body.registered,true); assert.equal(body.notification,"sent");
  assert.equal(db.registrations.size,1); assert.equal(sentEmails.length,1);
  const mail = JSON.parse(sentEmails[0].options.body);
  assert.equal(mail.to[0],"teacher@example.com"); assert.match(mail.html,/Amina Delegate/);
}
{
  const {response,body} = await call({...valid,studentName:"Amina Updated",studentEmail:"AMINA@example.com"},env);
  assert.equal(response.status,201); assert.equal(body.notification,"sent");
  assert.equal(body.registrationId,[...db.registrations.values()][0].registration_id);
  assert.equal(sentEmails.length,1,"successful duplicate registration must not send a duplicate email");
  assert.equal(db.registrations.size,1);
}
{
  providerStatuses = [503,200];
  const second = {...valid,studentName:"Omar Student",studentEmail:"omar@example.com"};
  const firstAttempt = await call(second,env);
  assert.equal(firstAttempt.body.notification,"failed");
  const retry = await call(second,env);
  assert.equal(retry.body.notification,"sent");
  assert.equal(db.registrations.size,2);
}
{
  const honeypotDb = new FakeD1();
  const {response,body} = await call({...valid,website:"bot-filled"}, {FEX_DB:honeypotDb});
  assert.equal(response.status,201); assert.equal(body.ok,true);
  assert.equal(honeypotDb.registrations.size,0);
}
{
  const rateDb = new FakeD1();
  const rateEnv = {FEX_DB:rateDb};
  for (let i=0;i<50;i++) {
    const result = await call({...valid,studentEmail:"rate"+i+"@example.com"},rateEnv,{"CF-Connecting-IP":"198.51.100.44"});
    assert.equal(result.response.status,201);
  }
  const blocked = await call({...valid,studentEmail:"rate51@example.com"},rateEnv,{"CF-Connecting-IP":"198.51.100.44"});
  assert.equal(blocked.response.status,429);
}
{
  const request = new Request("https://fex.test/students/api/mun-registration",{method:"POST",headers:{"Content-Type":"text/plain"},body:"x"});
  const response = await handler({request,env});
  const body = await response.json();
  assert.equal(response.status,415); assert.equal(body.ok,false);
}
console.log("MUN registration API tests passed: validation, consent, origin protection, persistence, idempotency, notification retry, honeypot and rate limiting.");
