import { verifyStudentAccess } from "../../_shared/student-access.js";
const encoder = new TextEncoder();
function json(status, body) { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } }); }
export async function onRequestPost({ request, env }) {
  try {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") || "")) return json(415, { ok: false, error: "Send the homework as JSON." });
    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin) return json(403, { ok: false, error: "This submission origin is not allowed." });
    const raw = await request.text();
    if (encoder.encode(raw).byteLength > 20000) return json(413, { ok: false, error: "The homework submission is too large." });
    let payload; try { payload = JSON.parse(raw); } catch { return json(400, { ok: false, error: "The homework submission is invalid." }); }
    const identity = await verifyStudentAccess(request, env);
    const department = String(payload.department || "").trim();
    const chapter = String(payload.chapter || "").trim();
    const answers = Array.isArray(payload.answers) ? payload.answers.slice(0, 20).map(x => String(x || "").trim()) : [];
    if (!["Retail Business English", "Electrical & Electronics Engineering"].includes(department) || !chapter || chapter.length > 120 || !answers.length || answers.some(x => x.length > 6000)) return json(400, { ok: false, error: "Check the homework details and written answers." });
    const courseId = department === "Retail Business English" ? "retail-business-english" : "engineering-english";
    const responseText = answers.map((answer, i) => "Answer " + (i + 1) + ":\n" + answer).join("\n\n");
    const score = String(payload.score || "").slice(0, 80);
    const submissionId = crypto.randomUUID();
    await env.FEX_DB.prepare("INSERT INTO course_enrolments (learner_id,course_id,status) VALUES (?,?,'active') ON CONFLICT(learner_id,course_id) DO NOTHING").bind(identity.learnerId, courseId).run();
    await env.FEX_DB.prepare("INSERT INTO student_submissions (submission_id,learner_id,course_id,submission_type,title,prompt,response_text,score,result_label,word_count,time_spent,metadata_json) VALUES (?,?,?,'assessment',?,?,?,?,?,?,?,?)")
      .bind(submissionId, identity.learnerId, courseId, department + " homework · " + chapter, "Tutor-reviewed homework", responseText, score, "", responseText.split(/\s+/).filter(Boolean).length, "Untimed", JSON.stringify({ department, chapter })).run();
    return json(200, { ok: true, recorded: true, submissionId, message: "Your homework has been saved for tutor review." });
  } catch (error) {
    if (Number.isInteger(error?.status)) return json(error.status, { ok: false, error: error.message });
    return json(500, { ok: false, error: "Your homework could not be saved. Please try again." });
  }
}
