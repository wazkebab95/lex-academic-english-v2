import { issueStudentAccessToken } from "../_shared/student-access.js";
import { verifyTeacherIdentity } from "./teacher-data.js";

const COURSES = {
  "retail-business-english": "Retail Business English",
  "ielts-academic": "IELTS Academic",
  "fex-writing": "Academic Writing",
  "engineering-english": "Electrical & Electronics Engineering"
};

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

// A browser visit uses GET. Return an explicit method response so route
// registration can be checked without attempting an enrolment.
export async function onRequestGet() {
  return json(405, {
    ok: false,
    error: "Method not allowed. Submit a POST request to enrol a learner."
  });
}

export async function onRequestPost({ request, env }) {
  try {
    await verifyTeacherIdentity(request, env);

    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") || "")) {
      return json(415, { ok: false, error: "Send the learner email as JSON." });
    }

    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin) {
      return json(403, { ok: false, error: "This request origin is not allowed." });
    }

    if (!env.FEX_DB) {
      return json(503, { ok: false, error: "Learner database storage is not configured." });
    }

    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 2000) {
      return json(413, { ok: false, error: "The request is too large." });
    }

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return json(400, { ok: false, error: "The request is not valid JSON." });
    }

    const email = typeof payload?.email === "string" ? payload.email.trim().toLowerCase() : "";
    const requestedCourseId = payload?.courseId;
    if (requestedCourseId !== undefined &&
        (typeof requestedCourseId !== "string" || !Object.prototype.hasOwnProperty.call(COURSES, requestedCourseId))) {
      return json(400, { ok: false, error: "Select a valid course before enrolling the learner." });
    }
    const courseId = requestedCourseId ?? "retail-business-english";
    const courseName = COURSES[courseId];
    if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json(400, { ok: false, error: "Enter a valid learner email address." });
    }

    // Match email addresses case-insensitively before creating a new learner.
    let learner = await env.FEX_DB.prepare(
      "SELECT learner_id, email FROM learners WHERE lower(email)=? LIMIT 1"
    ).bind(email).first();

    if (!learner) {
      await env.FEX_DB.prepare(
        "INSERT INTO learners (learner_id, email) VALUES (?, ?) ON CONFLICT(email) DO NOTHING"
      ).bind(crypto.randomUUID(), email).run();

      learner = await env.FEX_DB.prepare(
        "SELECT learner_id, email FROM learners WHERE lower(email)=? LIMIT 1"
      ).bind(email).first();
    }

    if (!learner) {
      return json(500, { ok: false, error: "The learner record could not be created." });
    }

    const existingEnrolment = await env.FEX_DB.prepare(
      "SELECT status FROM course_enrolments WHERE learner_id=? AND course_id=?"
    ).bind(learner.learner_id, courseId).first();

    if (existingEnrolment?.status === "active") {
      const accessToken = await issueStudentAccessToken(env.FEX_DB, learner.learner_id);
      return json(200, { ok: true, alreadyEnrolled: true, email: learner.email,
        studentAccessUrl: new URL("/students/", request.url).toString() + "#access=" + accessToken,
        message: learner.email + " is already enrolled in " + courseName + ". A fresh password-free learner link has been issued." });
    }

    if (existingEnrolment) {
      return json(409, {
        ok: false,
        error: learner.email + " already has a " + existingEnrolment.status + " enrolment. Change its status deliberately before re-enrolling."
      });
    }

    await env.FEX_DB.prepare(
      "INSERT INTO course_enrolments (learner_id, course_id, status) VALUES (?, ?, 'active') ON CONFLICT(learner_id, course_id) DO NOTHING"
    ).bind(learner.learner_id, courseId).run();

    const confirmed = await env.FEX_DB.prepare(
      "SELECT status FROM course_enrolments WHERE learner_id=? AND course_id=?"
    ).bind(learner.learner_id, courseId).first();

    if (!confirmed || confirmed.status !== "active") {
      return json(500, { ok: false, error: "The learner record exists, but the course enrolment could not be confirmed." });
    }

    const accessToken = await issueStudentAccessToken(env.FEX_DB, learner.learner_id);
    return json(201, { ok: true, alreadyEnrolled: false, email: learner.email,
      studentAccessUrl: new URL("/students/", request.url).toString() + "#access=" + accessToken,
      message: learner.email + " has been enrolled in " + courseName + " and a password-free learner link has been issued." });
  } catch (error) {
    if (Number.isInteger(error?.status)) {
      return json(error.status, { ok: false, error: error.message });
    }
    return json(500, { ok: false, error: "The learner could not be enrolled. Please try again." });
  }
}
