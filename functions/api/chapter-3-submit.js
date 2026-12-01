import { verifyStudentAccess } from "../_shared/student-access.js";
const COURSE_ID="retail-business-english";
const encoder=new TextEncoder();

function json(status,payload){
  return new Response(JSON.stringify(payload),{
    status,
    headers:{
      "Content-Type":"application/json; charset=utf-8",
      "Cache-Control":"no-store",
      "X-Content-Type-Options":"nosniff"
    }
  });
}

export async function onRequestPost({request,env}){
  try{
    if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type")||"")){
      return json(415,{ok:false,error:"Submit JSON data."});
    }

    const origin=request.headers.get("Origin");
    if(origin&&origin!==new URL(request.url).origin){
      return json(403,{ok:false,error:"Request origin not permitted."});
    }

    if(!env.FEX_DB){
      return json(503,{ok:false,error:"Results storage unavailable."});
    }

    const identity=await verifyStudentAccess(request,env,{courseId:COURSE_ID});

    const raw=await request.text();
    if(encoder.encode(raw).byteLength>16000){
      return json(413,{ok:false,error:"Submission is too large."});
    }

    let payload;
    try{payload=JSON.parse(raw);}
    catch{return json(400,{ok:false,error:"Invalid submission."});}

    if(!payload||!payload.answers||!Number.isInteger(payload.total)||payload.total<0||payload.total>18||payload.maximum!==18){
      return json(400,{ok:false,error:"The result payload is invalid."});
    }

    const learner=await env.FEX_DB.prepare(
      "SELECT l.learner_id,l.email FROM learners l JOIN course_enrolments e ON e.learner_id=l.learner_id WHERE lower(l.email)=? AND e.course_id=? AND e.status='active'"
    ).bind(identity.email,COURSE_ID).first();

    if(!learner){
      return json(403,{ok:false,error:"This account is not enrolled in the Retail Business English course."});
    }

    const id=crypto.randomUUID();
    const timestamp=new Date().toISOString();

    await env.FEX_DB.prepare(
      "INSERT INTO student_submissions (submission_id,learner_id,course_id,submission_type,title,prompt,response_text,score,result_label,word_count,time_spent,metadata_json,submitted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(
      id,learner.learner_id,COURSE_ID,"assessment",
      "Chapter 3: Fuel Retail & Forecourt Operations",
      "Chapter 3 graded exercises",
      JSON.stringify(payload.answers,null,2),
      payload.total,payload.total+"/18",0,"",
      JSON.stringify({assessmentId:"retail-chapter-3",maximum:18,submittedAt:timestamp}),
      timestamp
    ).run();

    return json(200,{ok:true,submissionId:id,score:payload.total,maximum:18});
  }catch(error){
    if(Number.isInteger(error?.status))return json(error.status,{ok:false,error:error.message});
    return json(500,{ok:false,error:"Results could not be saved. Please try again."});
  }
}
