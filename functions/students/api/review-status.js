import { verifyStudentAccess } from "../../_shared/student-access.js";

const COURSE_ID = "retail-business-english";
const CASE_STUDY_TITLE = "Retail case study";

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

export async function onRequestGet({ request, env }) {
  try {
    const learner = await verifyStudentAccess(request, env, { courseId: COURSE_ID });
    if (!env.FEX_DB) throw new HttpError(503, "Your learning record is not configured.");

    const submission = await env.FEX_DB.prepare(
      "SELECT submission_id,review_status,last_reviewed_at " +
      "FROM student_submissions " +
      "WHERE learner_id=? AND course_id=? AND submission_type='assessment' AND title=? " +
      "ORDER BY submitted_at DESC LIMIT 1"
    ).bind(learner.learnerId, COURSE_ID, CASE_STUDY_TITLE).first();

    if (!submission) {
      return json(200, {
        ok: true,
        courseId: COURSE_ID,
        caseStudyReview: { status: "not_submitted", lastReviewedAt: null, history: [] }
      });
    }

    const history = await env.FEX_DB.prepare(
      "SELECT r.decision,r.feedback,r.created_at " +
      "FROM teacher_submission_reviews r " +
      "JOIN student_submissions s ON s.submission_id=r.submission_id " +
      "WHERE s.submission_id=? AND s.learner_id=? AND s.course_id=? " +
      "AND s.submission_type='assessment' AND s.title=? " +
      "ORDER BY r.created_at DESC LIMIT 20"
    ).bind(submission.submission_id, learner.learnerId, COURSE_ID, CASE_STUDY_TITLE).all();

    return json(200, {
      ok: true,
      courseId: COURSE_ID,
      caseStudyReview: {
        status: submission.review_status || "pending_review",
        lastReviewedAt: submission.last_reviewed_at || null,
        history: (history.results || []).map(item => ({
          decision: item.decision,
          feedback: item.feedback,
          createdAt: item.created_at
        }))
      }
    });
  } catch (error) {
    if (Number.isInteger(error?.status)) return json(error.status, { ok: false, error: error.message });
    return json(500, { ok: false, error: "Your Case Study review status could not be loaded." });
  }
}

export async function onRequestPost() {
  return json(405, { ok: false, error: "Teacher review decisions can only be submitted by an authorised teacher." });
}
