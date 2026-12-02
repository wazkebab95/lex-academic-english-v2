import { verifyStudentAccess } from "../../_shared/student-access.js";
import { gradeRetailChapter3Answers } from "../../_shared/retail-chapter-3-scoring.js";

const COURSE_ID = "retail-business-english";
const encoder = new TextEncoder();

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

export async function onRequestPost({ request, env }) {
  try {
    const mediaType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (mediaType !== "application/json") {
      return json(415, { ok: false, error: "Submit JSON data." });
    }

    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin) {
      return json(403, { ok: false, error: "Request origin not permitted." });
    }

    if (!env.FEX_DB) {
      return json(503, { ok: false, error: "Results storage unavailable." });
    }

    const identity = await verifyStudentAccess(request, env, { courseId: COURSE_ID });
    const raw = await request.text();
    if (encoder.encode(raw).byteLength > 16000) {
      return json(413, { ok: false, error: "Submission is too large." });
    }

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return json(400, { ok: false, error: "Invalid submission." });
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return json(400, { ok: false, error: "The result payload is invalid." });
    }

    let graded;
    try {
      graded = gradeRetailChapter3Answers(payload.answers);
    } catch {
      return json(400, { ok: false, error: "The Chapter 3 answers are incomplete or invalid." });
    }

    const enrolment = await env.FEX_DB.prepare(
      "SELECT learner_id FROM course_enrolments WHERE learner_id=? AND course_id=? AND status='active'"
    ).bind(identity.learnerId, COURSE_ID).first();

    if (!enrolment) {
      return json(403, { ok: false, error: "This learner is not actively enrolled in Retail Business English." });
    }

    const submissionId = crypto.randomUUID();
    const submittedAt = new Date().toISOString();

    await env.FEX_DB.prepare(
      "INSERT INTO student_submissions (submission_id,learner_id,course_id,submission_type,title,prompt,response_text,score,result_label,word_count,time_spent,metadata_json,submitted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(
      submissionId,
      identity.learnerId,
      COURSE_ID,
      "assessment",
      "Chapter 3: Fuel Retail & Forecourt Operations",
      "Chapter 3 graded exercises",
      JSON.stringify(graded.answers),
      graded.score,
      graded.score + "/" + graded.maximum,
      0,
      "",
      JSON.stringify({
        assessmentId: "retail-chapter-3",
        maximum: graded.maximum,
        breakdown: graded.breakdown,
        submittedAt
      }),
      submittedAt
    ).run();

    return json(200, {
      ok: true,
      submissionId,
      score: graded.score,
      maximum: graded.maximum,
      breakdown: graded.breakdown
    });
  } catch (error) {
    if (Number.isInteger(error?.status)) {
      return json(error.status, { ok: false, error: error.message });
    }
    return json(500, { ok: false, error: "Results could not be saved. Please try again." });
  }
}
