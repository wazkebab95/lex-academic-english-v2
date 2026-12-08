import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
globalThis.crypto ||= webcrypto;
const helperSource=readFileSync("functions/_shared/student-access.js","utf8");
const {issueStudentAccessToken,verifyStudentAccess}=await import("data:text/javascript;base64,"+Buffer.from(helperSource).toString("base64"));
const learner={learner_id:"learner-123",email:"student@example.test",course_id:"retail-business-english"};
function db(authorised=true){
 const calls=[];
 return {calls,prepare(sql){const s={values:[],bind(...values){this.values=values;return this;},async run(){calls.push({sql,values:this.values});return {success:true};},async first(){calls.push({sql,values:this.values});return authorised&&sql.includes("student_access_tokens")?learner:null;}};return s;}};
}
test("issues a random private link, stores only its hash and revokes prior links",async()=>{
 const store=db();const token=await issueStudentAccessToken(store,learner.learner_id,"retail-business-english");
 assert.match(token,/^[a-f0-9]{64}$/);
 assert.ok(store.calls.some(x=>x.sql.startsWith("UPDATE student_access_tokens SET revoked_at")));
 const insert=store.calls.find(x=>x.sql.startsWith("INSERT INTO student_access_tokens"));
 assert.ok(insert);assert.notEqual(insert.values[0],token);assert.equal(insert.values[1],learner.learner_id);assert.equal(insert.values[2],"retail-business-english");
});
test("validates the private link and active course enrolment against D1",async()=>{
 const request=new Request("https://lexacademicenglish.co.uk/students/api/progress",{headers:{"X-Student-Access-Token":"a".repeat(64)}});
 const identity=await verifyStudentAccess(request,{FEX_DB:db()},{courseId:"retail-business-english"});
 assert.deepEqual(identity,{learnerId:learner.learner_id,email:learner.email});
});
test("rejects a link issued for a different course",async()=>{
 const request=new Request("https://lexacademicenglish.co.uk/students/api/progress",{headers:{"X-Student-Access-Token":"a".repeat(64)}});
 await assert.rejects(()=>verifyStudentAccess(request,{FEX_DB:db()},{courseId:"ielts-academic"}),/not authorised for this course/i);
});
test("rejects missing, unknown, expired or revoked learner links",async()=>{
 const missing=new Request("https://lexacademicenglish.co.uk/students/api/progress");
 await assert.rejects(()=>verifyStudentAccess(missing,{FEX_DB:db()}),/personal learner link/i);
 const unknown=new Request("https://lexacademicenglish.co.uk/students/api/progress",{headers:{"X-Student-Access-Token":"b".repeat(64)}});
 await assert.rejects(()=>verifyStudentAccess(unknown,{FEX_DB:db(false)}),/invalid or has expired/i);
});
test("fails closed without the FEX_DB binding",async()=>{
 const request=new Request("https://lexacademicenglish.co.uk/students/api/progress",{headers:{"X-Student-Access-Token":"a".repeat(64)}});
 await assert.rejects(()=>verifyStudentAccess(request,{}),/storage is not configured/i);
});
test("browser captures a fragment link, removes it from the address bar and attaches the token to API requests",async()=>{
 const token="c".repeat(64),values=new Map();let cleaned="";let sentHeaders;
 const window={location:{href:"https://lexacademicenglish.co.uk/students/#access="+token,origin:"https://lexacademicenglish.co.uk"},
  sessionStorage:{setItem:(k,v)=>values.set(k,v),getItem:k=>values.get(k)||null,removeItem:k=>values.delete(k)},
  history:{replaceState:(_a,_b,url)=>{cleaned=url;}},
  fetch:async(_input,init)=>{sentHeaders=init.headers;return new Response("ok");}};
 vm.runInNewContext(readFileSync("lexacademicenglish_multipage/assets/student-access.js","utf8"),{window,document:{title:"Students"},URL,URLSearchParams,Headers,Request});
 assert.equal(values.get("fex_student_access_token_v1"),token);assert.equal(cleaned,"/students/");
 await window.fetch("/students/api/progress");
 assert.equal(new Headers(sentHeaders).get("X-Student-Access-Token"),token);
});
test("every student page loads the password-free access bridge",()=>{
 const pages=[
 "lexacademicenglish_multipage/students/index.html","lexacademicenglish_multipage/students/resources/index.html",
 "lexacademicenglish_multipage/students/engineering/index.html","lexacademicenglish_multipage/students/retail/index.html",
 "lexacademicenglish_multipage/students/retail/chapter-2/index.html","lexacademicenglish_multipage/students/retail/chapter-3.html",
 "lexacademicenglish_multipage/students/retail/learning-path/index.html","lexacademicenglish_multipage/students/ielts/index.html",
 "lexacademicenglish_multipage/students/ielts/grammar/index.html","lexacademicenglish_multipage/students/ielts/sentences/index.html",
 "lexacademicenglish_multipage/students/ielts/vocabulary/index.html","lexacademicenglish_multipage/students/ielts/writing/index.html",
 "lexacademicenglish_multipage/students/writing/index.html","lexacademicenglish_multipage/students/progress/index.html"];
 for(const path of pages)assert.match(readFileSync(path,"utf8"),/\/assets\/student-access\.js/,path);
});
test("private learning and specialist assessment routes remain access-protected while reviewed IELTS writing uses name and email",()=>{
 for(const path of ["functions/students/api/progress.js","functions/students/api/homework.js","functions/students/retail/submit.js","functions/students/api/chapter-3-submit.js"]){
  const source=readFileSync(path,"utf8");assert.match(source,/verifyStudentAccess/,path);assert.doesNotMatch(source,/Cf-Access-Jwt-Assertion/,path);
 }
 const reviewed=readFileSync("functions/students/api/submissions.js","utf8");
 assert.doesNotMatch(reviewed,/verifyStudentAccess/);
 assert.match(reviewed,/body\.studentEmail/);
 assert.match(reviewed,/INSERT INTO course_enrolments/);assert.match(reviewed,/DO UPDATE SET status='active'/);
 assert.match(readFileSync("functions/api/chapter-3-submit.js","utf8"),/students\/api\/chapter-3-submit/);
});
test("legacy unprotected homework route is retired",()=>{
 assert.match(readFileSync("functions/functions/api/submit-homework.js","utf8"),/410/);
});

test("rotates learner links independently for each course",async()=>{
 const store=db();
 await issueStudentAccessToken(store,learner.learner_id,"retail-business-english");
 await issueStudentAccessToken(store,learner.learner_id,"ielts-academic");
 const rotations=store.calls.filter(x=>x.sql.startsWith("UPDATE student_access_tokens SET revoked_at"));
 assert.equal(rotations.length,2);
 assert.deepEqual(rotations.map(x=>x.values),[
  [learner.learner_id,"retail-business-english"],
  [learner.learner_id,"ielts-academic"]
 ]);
});
test("migration stores token hashes, expiry and revocation state",()=>{
 const sql=readFileSync("migrations/0004_student_access_tokens.sql","utf8");
 assert.match(sql,/token_hash TEXT PRIMARY KEY/);assert.match(sql,/expires_at TEXT NOT NULL/);assert.match(sql,/revoked_at TEXT/);assert.match(sql,/REFERENCES learners/);
});
test("teacher enrolment issues links for the selected course and dashboard displays them",()=>{
 const api=readFileSync("functions/api/teacher-enrolment.js","utf8"),page=readFileSync("lexacademicenglish_multipage/teacher/index.html","utf8");
 assert.match(api,/issueStudentAccessToken\\(env\\.FEX_DB, learner\\.learner_id, courseId\\)/);assert.match(api,/studentAccessUrl/);
 assert.match(page,/id="enrolCourse"/);assert.match(page,/id="studentAccessLink"/);assert.match(page,/copyStudentAccessLink/);
});
