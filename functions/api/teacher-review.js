import { verifyTeacherIdentity } from "./teacher-data.js";

const COURSE_ID = "retail-business-english";
const CASE_STUDY_TITLE = "Retail case study";
const encoder = new TextEncoder();

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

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

function requireDatabase(env) {
  if (!env.FEX_DB) throw new HttpError(503, "Teacher review storage is not configured.");
  return env.FEX_DB;
}

async function readReviewQueue(db) {
  const result = await db.prepare(
    "SELECT submission_id,learner_id,title,prompt,response_text,word_count,submitted_at,review_status " +
    "FROM student_submissions " +
    "WHERE course_id=? AND submission_type='assessment' AND title=? " +
    "AND review_status IN ('pending_review','revision_requested') " +
    "ORDER BY submitted_at ASC LIMIT 100"
  ).bind(COURSE_ID, CASE_STUDY_TITLE).all();
  return result.results || [];
}

export async function onRequestGet({ request, env }) {
  try {
    const teacher = await verifyTeacherIdentity(request, env);
    const db = requireDatabase(env);
    const submissions = await readReviewQueue(db);
    return json(200, {
      ok: true,
      courseId: COURSE_ID,
      reviewer: teacher.email,
      submissions
    });
  } catch (error) {
    if (Number.isInteger(error?.status)) return json(error.status, { ok: false, error: error.message });
    return json(500, { ok: false, error: "The review queue could not be loaded." });
  }
}

export async function onRequestPost({ request, env }) {
  try {
    if (!/^application\\/json(?:\\s*;|$)/i.test(request.headers.get("Content-Type") || "")) {
      throw new HttpError(415, "Send the review decision as JSON.");
    }
    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin) {
      throw new HttpError(403, "This request origin is not allowed.");
    }
    const raw = await request.text();
    if (encoder.encode(raw).byteLength > 6000) throw new HttpError(413, "The review request is too large.");
    let payload;
    try { payload = JSON.parse(raw); } catch { throw new HttpError(400, "The review request is invalid."); }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new HttpError(400, "The review request is invalid.");
    }

    const teacher = await verifyTeacherIdentity(request, env);
    const db = requireDatabase(env);
    const submissionId = typeof payload.submissionId === "string" ? payload.submissionId.trim() : "";
    const decision = payload.decision;
    const feedback = typeof payload.feedback === "string" ? payload.feedback.trim() : "";

    if (!/^[A-Za-z0-9_-]{8,100}$/.test(submissionId)) throw new HttpError(400, "The submission reference is invalid.");
    if (!["reviewed", "revision_requested"].includes(decision)) throw new HttpError(400, "Choose a valid teacher-review decision.");
    if (feedback.length > 4000 || (decision === "revision_requested" && !feedback)) {
      throw new HttpError(400, "Revision requests require feedback of up to 4,000 characters.");
    }

    const submission = await db.prepare(
      "SELECT submission_id FROM student_submissions " +
      "WHERE submission_id=? AND course_id=? AND submission_type='assessment' AND title=?"
    ).bind(submissionId, COURSE_ID, CASE_STUDY_TITLE).first();
    if (!submission) throw new HttpError(404, "The Retail Case Study submission was not found.");

    const reviewId = crypto.randomUUID();
    const nextStatus = decision;
    const timestamp = new Date().toISOString();
    await db.batch([
      db.prepare(
        "INSERT INTO teacher_submission_reviews (review_id,submission_id,reviewer_identity,decision,feedback,created_at) " +
        "VALUES (?,?,?,?,?,?)"
      ).bind(reviewId, submissionId, teacher.email, decision, feedback, timestamp),
      db.prepare(
        "UPDATE student_submissions SET review_status=?,last_reviewed_by=?,last_reviewed_at=? " +
        "WHERE submission_id=? AND course_id=? AND submission_type='assessment' AND title=?"
      ).bind(nextStatus, teacher.email, timestamp, submissionId, COURSE_ID, CASE_STUDY_TITLE)
    ]);

    return json(200, {
      ok: true,
      submissionId,
      reviewId,
      reviewStatus: nextStatus,
      reviewedAt: timestamp
    });
  } catch (error) {
    if (Number.isInteger(error?.status)) return json(error.status, { ok: false, error: error.message });
    return json(500, { ok: false, error: "The review decision could not be saved." });
  }
}
