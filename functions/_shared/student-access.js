export class StudentAccessError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const accessEncoder = new TextEncoder();
const hex = bytes => Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
async function hashToken(token) { return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", accessEncoder.encode(token)))); }

export async function verifyStudentAccess(request, env, options = {}) {
  if (!env.FEX_DB) throw new StudentAccessError(503, "Student submission storage is not configured.");
  const token = String(request.headers.get("X-Student-Access-Token") || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(token)) {
    throw new StudentAccessError(401, "Open your personal learner link before submitting. If you no longer have it, ask your tutor for a new one.");
  }
  const courseId = options.courseId || null;
  const row = await env.FEX_DB.prepare(
    "SELECT sat.learner_id,l.email,sat.course_id FROM student_access_tokens sat JOIN learners l ON l.learner_id=sat.learner_id WHERE sat.token_hash=? AND sat.revoked_at IS NULL AND sat.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND (? IS NULL OR sat.course_id=?) AND EXISTS (SELECT 1 FROM course_enrolments e WHERE e.learner_id=sat.learner_id AND e.status='active' AND (? IS NULL OR e.course_id=?))"
  ).bind(await hashToken(token), courseId, courseId, courseId, courseId).first();
  if (!row) throw new StudentAccessError(401, "This learner link is invalid or has expired. Please ask your tutor for a new link.");
  if (options.courseId && row.course_id !== options.courseId) {
    throw new StudentAccessError(403, "This learner link is not authorised for this course.");
  }
  return { learnerId: row.learner_id, email: String(row.email).toLowerCase() };
}

export async function issueStudentAccessToken(db, learnerId, courseId) {
  if (typeof courseId !== "string" || !/^[a-z0-9-]{2,80}$/.test(courseId)) {
    throw new TypeError("A valid course ID is required to issue a learner link.");
  }
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await db.prepare(
    "UPDATE student_access_tokens SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE learner_id=? AND course_id=? AND revoked_at IS NULL"
  ).bind(learnerId, courseId).run();
  await db.prepare(
    "INSERT INTO student_access_tokens (token_hash,learner_id,course_id,expires_at) VALUES (?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','+180 days'))"
  ).bind(await hashToken(token), learnerId, courseId).run();
  return token;
}
