import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
globalThis.crypto ||= webcrypto;
const helper=readFileSync("functions/_shared/student-access.js","utf8");
const api=readFileSync("functions/students/api/submissions.js","utf8").replace('import { verifyStudentAccess } from "../../_shared/student-access.js";',helper);
const {onRequestPost}=await import("data:text/javascript;base64,"+Buffer.from(api).toString("base64"));
const email="learner@example.test",access="a".repeat(64),otherAccess="b".repeat(64);
const hash=value=>createHash("sha256").update(value).digest("hex");
const words=count=>Array.from({length:count},(_,i)=>"word"+(i+1)).join(" ");
function writingPayload(overrides={}){return {type:"writing",submissionId:"submission-1234",studentName:"Learner",studentEmail:email,taskType:"Task 2",promptTitle:"A writing prompt",essayText:words(250),timeSpent:"12m 4s",...overrides};}
function fakeDb(){
 const submissions=new Map(),calls=[],learners=new Map([[email,{learnerId:"learner-1",email}]]),enrolments=new Map();
 const db={submissions,calls,learners,enrolments,prepare(sql){const s={values:[],bind(...values){this.values=values;return this;},
 async run(){calls.push({sql,values:this.values});const v=this.values;
 if(sql.includes("INSERT INTO learners")){if(!learners.has(v[1]))learners.set(v[1],{learnerId:v[0],email:v[1]});}
 if(sql.includes("INSERT INTO course_enrolments"))enrolments.set(v[0]+"|"+v[1],"active");
 if(sql.includes("INSERT OR IGNORE INTO student_submissions")){const id=v[0],exists=submissions.has(id);if(!exists)submissions.set(id,{submission_id:id,learner_id:v[1],submission_type:v[3],title:v[4],prompt:v[5],response_text:v[6],score:v[7],result_label:v[8],word_count:v[9],time_spent:v[10],metadata_json:v[11],backup_status:"pending"});return {meta:{changes:exists?0:1}};}
 if(sql.includes("UPDATE student_submissions SET backup_status")){const row=submissions.get(v[3]);if(row){row.backup_status=v[0];row.backup_synced_at=v[1];row.backup_error=v[2];}}return {meta:{changes:1}};},
 async first(){calls.push({sql,values:this.values});if(sql.includes("FROM learners WHERE lower(email)"))return learners.get(this.values[0])||null;
 if(sql.includes("FROM student_submissions WHERE submission_id"))return submissions.get(this.values[0])||null;return null;}};return s;}};
 return db;
}
async function invoke({token=access,db=fakeDb(),payload=writingPayload(),origin="https://lexacademicenglish.co.uk",settings={},sheetStatus=200,sheetCalls=[]}={}){
 const original=globalThis.fetch;
 globalThis.fetch=async(url,options={})=>{if(String(url)==="https://script.google.test/exec"){sheetCalls.push(JSON.parse(options.body));return new Response("OK",{status:sheetStatus});}if(String(url)==="https://api.resend.com/emails")return new Response(JSON.stringify({id:"test"}),{status:200});throw new Error("Unexpected fetch "+url);};
 try{const headers={"Content-Type":"application/json"};if(token)headers["X-Student-Access-Token"]=token;if(origin)headers.Origin=origin;const request=new Request("https://lexacademicenglish.co.uk/students/api/submissions",{method:"POST",headers,body:JSON.stringify(payload)});const response=await onRequestPost({request,env:{FEX_DB:db,...settings}});return {status:response.status,body:await response.json(),db};}finally{globalThis.fetch=original;}
}
test("accepts an enrolled learner using name and email without a personal access link",async()=>{const r=await invoke({token:null});assert.equal(r.status,200);assert.equal(r.body.recorded,true);});
test("automatically creates a learner and active course enrolment from name and email",async()=>{
 const db=fakeDb(),payload=writingPayload({studentEmail:"new@example.test",studentName:"New Learner"});
 const r=await invoke({token:null,db,payload});assert.equal(r.status,200);assert.equal(r.body.recorded,true);
 const learner=db.learners.get("new@example.test");assert.ok(learner);assert.equal(db.enrolments.get(learner.learnerId+"|fex-writing"),"active");
});
test("stores writing under the active enrolment matched by email",async()=>{
 const db=fakeDb(),sheetCalls=[];const r=await invoke({db,sheetCalls,settings:{GOOGLE_SHEET_WEBHOOK_URL:"https://script.google.test/exec",RESEND_API_KEY:"test",INSTRUCTOR_EMAIL:"tutor@example.test"}});
 assert.equal(r.status,200);assert.equal(r.body.recorded,true);assert.equal(r.body.backupStatus,"synced");
 const saved=db.submissions.get("submission-1234");assert.ok(saved);assert.equal(saved.learner_id,"learner-1");assert.equal(saved.response_text,words(250));assert.equal(sheetCalls[0].submissionId,"submission-1234");
});
test("uses a D1 submission reference idempotently and rejects cross-learner reuse",async()=>{
 const db=fakeDb(),payload=writingPayload();
 assert.equal((await invoke({db,payload})).status,200);assert.equal((await invoke({db,payload})).status,200);
 const r=await invoke({db,token:null,payload:writingPayload({studentEmail:"other@example.test"})});assert.equal(r.status,409);
});
test("requires D1 and rejects cross-origin submissions",async()=>{
 const missing=await invoke({db:null});assert.equal(missing.status,503);
 const cross=await invoke({origin:"https://attacker.example"});assert.equal(cross.status,403);
});
test("keeps the D1 record if the Google Sheets backup fails",async()=>{
 const db=fakeDb(),sheetCalls=[];const r=await invoke({db,sheetCalls,settings:{GOOGLE_SHEET_WEBHOOK_URL:"https://script.google.test/exec"},sheetStatus:503,payload:{type:"ielts",submissionId:"ielts-12345678",studentName:"Learner",studentEmail:email,category:"IELTS diagnostic",prompt:"Question set",essay:"A complete IELTS response."}});
 assert.equal(r.status,200);assert.equal(r.body.recorded,true);assert.equal(r.body.backupStatus,"failed");assert.equal(db.submissions.get("ielts-12345678").response_text,"A complete IELTS response.");
});
test("enforces Task 1 and Task 2 minimum word counts on the server",async()=>{
 for(const [taskType,count,min] of [["Task 1",149,150],["Task 2",249,250],["task-1",149,150],["task-2",249,250]]){const r=await invoke({payload:writingPayload({submissionId:"short-"+taskType.replace(/\W/g,""),taskType,essayText:words(count)})});assert.equal(r.status,400);assert.match(r.body.error,new RegExp("at least "+min+" words"));}
 for(const [taskType,count] of [["Task 1",150],["TASK_2",250]]){const r=await invoke({payload:writingPayload({submissionId:"valid-"+taskType.replace(/\W/g,""),taskType,essayText:words(count)})});assert.equal(r.status,200);assert.equal(r.body.wordCount,count);}
});
test("Writing and IELTS forms load the access bridge and use the protected D1 route",()=>{
 const pages=["lexacademicenglish_multipage/students/writing/index.html","lexacademicenglish_multipage/students/ielts/index.html","lexacademicenglish_multipage/students/ielts/grammar/index.html","lexacademicenglish_multipage/students/ielts/sentences/index.html","lexacademicenglish_multipage/students/ielts/vocabulary/index.html","lexacademicenglish_multipage/students/ielts/writing/index.html"];
 for(const path of pages){const page=readFileSync(path,"utf8");assert.match(page,/student-access\.js/);}
 const engine=readFileSync("lexacademicenglish_multipage/students/ielts/assets/ielts-engine.js","utf8");assert.match(engine,/\/students\/api\/submissions/);new vm.Script(engine);
});
