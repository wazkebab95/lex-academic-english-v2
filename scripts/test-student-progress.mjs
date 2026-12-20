import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
globalThis.crypto ||= webcrypto;
const helper=readFileSync("functions/_shared/student-access.js","utf8");
const source=readFileSync("functions/students/api/progress.js","utf8").replace('import { verifyStudentAccess } from "../../_shared/student-access.js";',helper);
const {onRequestGet,onRequestPost,validateChoices}=await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
const accessToken="a".repeat(64), learner={learner_id:"learner-1",email:"learner@example.test",course_id:"retail-business-english"};
function fakeDb(){
 const calls=[];
 return {calls,prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},async run(){calls.push({sql,values:this.values});return {success:true};},async first(){calls.push({sql,values:this.values});if(sql.includes("student_access_tokens")){const requestedCourseId=this.values[1];return !requestedCourseId||requestedCourseId===learner.course_id?learner:null;}if(sql.includes("FROM vocabulary_items"))return {item_id:"sku"};return null;},async all(){calls.push({sql,values:this.values});return {results:[]};}};}};
}
async function invoke({token=accessToken,method="GET",payload,db=fakeDb(),origin="https://lexacademicenglish.co.uk"}={}){
 const headers={};if(token)headers["X-Student-Access-Token"]=token;if(payload!==undefined)headers["Content-Type"]="application/json";if(origin)headers.Origin=origin;
 const request=new Request("https://lexacademicenglish.co.uk/students/api/progress",{method,headers,body:payload===undefined?undefined:JSON.stringify(payload)});
 const response=method==="POST"?await onRequestPost({request,env:{FEX_DB:db}}):await onRequestGet({request,env:{FEX_DB:db}});
 return {status:response.status,body:await response.json(),headers:response.headers,db};
}
test("requires a personal learner link",async()=>{assert.equal((await invoke({token:null})).status,401);});
test("loads progress for an active learner",async()=>{const r=await invoke();assert.equal(r.status,200);assert.equal(r.body.ok,true);});
test("fails closed when D1 is unavailable",async()=>{const request=new Request("https://lexacademicenglish.co.uk/students/api/progress");const response=await onRequestGet({request,env:{}});assert.equal(response.status,503);});
test("rejects cross-origin progress writes",async()=>{const r=await invoke({method:"POST",payload:{action:"module_progress",moduleId:"vocabulary",choices:[0,1,1,0,0,0]},origin:"https://attacker.example"});assert.equal(r.status,403);});
test("rejects unsupported vocabulary ratings",async()=>{const r=await invoke({method:"POST",payload:{action:"vocabulary_review",itemId:"sku",rating:"mastered"}});assert.equal(r.status,400);});
test("saves all three Retail case-study responses as a D1 submission",async()=>{
 const payload={action:"module_progress",moduleId:"case-study",reviewed:true,submissionId:"retail-case-study-1234",caseStudyResponses:{priorities:"Check the purchase order, delivery note and stock count.",supplierMessage:"Please confirm the missing quantity and provide a recovery schedule.",internalUpdate:"We received 420 of 600 units and are checking the impact."}};
 const r=await invoke({method:"POST",payload});assert.equal(r.status,200);
 const insert=r.db.calls.find(x=>x.sql.includes("INSERT INTO student_submissions"));assert.ok(insert);assert.equal(insert.values[0],"retail-case-study-1234");assert.equal(insert.values[3],"Retail case study");
 const saved=JSON.parse(insert.values[5]);assert.equal(saved.caseStudy.priorities,payload.caseStudyResponses.priorities);
 assert.ok(r.db.calls.some(x=>x.sql.includes("INSERT INTO module_progress")));
});
test("rejects a case study with incomplete responses",async()=>{
 const r=await invoke({method:"POST",payload:{action:"module_progress",moduleId:"case-study",reviewed:true,caseStudyResponses:{priorities:"Only one answer."}}});assert.equal(r.status,400);
});
test("server scores module choices from its own answer key",()=>{
 assert.deepEqual(validateChoices("vocabulary",[0,1,1,0,0,0]),{status:"completed",correct:6,total:6});
 assert.deepEqual(validateChoices("vocabulary",[0,1,null,null,null,null]),{status:"in_progress",correct:2,total:6});
 assert.throws(()=>validateChoices("vocabulary",[0,99,1,0,0,0]),/selected answers are invalid/);
});
test("ignores browser-supplied learner IDs when saving progress",async()=>{
 const r=await invoke({method:"POST",payload:{action:"module_progress",moduleId:"vocabulary",choices:[0,1,1,0,0,0],learnerId:"learner-victim"}});
 assert.equal(r.status,200);
 const write=r.db.calls.find(call=>call.sql.includes("INSERT INTO module_progress"));
 assert.ok(write,"module progress write should occur");
 assert.equal(write.values[0],learner.learner_id,"the verified token identity must select the learner record");
 assert.ok(!r.db.calls.some(call=>call.values.includes("learner-victim")),"browser-supplied learner IDs must never reach database queries");
});
test("student progress and learning-path pages use the shared access bridge",()=>{
 const page=readFileSync("lexacademicenglish_multipage/students/progress/index.html","utf8"),path=readFileSync("lexacademicenglish_multipage/students/retail/learning-path/index.html","utf8");
 assert.match(page,/student-access\.js/);assert.match(page,/request\(["']\/students\/api\/progress/);
 assert.match(path,/student-access\.js/);assert.match(path,/saveModuleProgress\(module\)/);assert.match(path,/\/students\/api\/progress/);
});

test("progress API responses are not cacheable and prevent MIME sniffing",async()=>{\n const read=await invoke();\n assert.equal(read.status,200);\n assert.equal(read.headers.get("cache-control"),"no-store");\n assert.equal(read.headers.get("x-content-type-options"),"nosniff");\n const write=await invoke({method:"POST",payload:{action:"module_progress",moduleId:"vocabulary",choices:[0,1,1,0,0,0]}});\n assert.equal(write.status,200);\n assert.equal(write.headers.get("cache-control"),"no-store");\n assert.equal(write.headers.get("x-content-type-options"),"nosniff");\n});\n