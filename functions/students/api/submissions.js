const encoder = new TextEncoder();

class SubmissionError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function json(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), { status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  }});
}
function secondsUntilUtcDayReset(now = new Date()) {
  const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((nextMidnight - now.getTime()) / 1000));
}
function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

async function backupToGoogleSheets(env, record) {
  if (!env.GOOGLE_SHEET_WEBHOOK_URL) return { ok: false, error: "Google Sheets backup is not configured." };
  let url;
  try { url = new URL(env.GOOGLE_SHEET_WEBHOOK_URL); }
  catch { return { ok: false, error: "Google Sheets backup URL is invalid." }; }
  const timestamp = new Date().toLocaleString("en-GB", {
    timeZone: "Europe/Istanbul", dateStyle: "medium", timeStyle: "short"
  });
  const payload = record.type === "writing" ? {
    action: "log_writing", submissionId: record.id, studentName: record.name,
    studentEmail: record.email, taskType: record.title, promptTitle: record.prompt,
    wordCount: record.wordCount, timeSpent: record.timeSpent, essayText: record.response
  } : {
    submissionId: record.id, timestamp, studentName: record.name, studentEmail: record.email,
    category: record.title, score: record.score, bandEstimate: record.resultLabel,
    timeTaken: record.timeSpent,
    diagnosticFocus: (record.diagnosticAnswers || []).map(answer => [answer.topic, "Selected: " + (answer.selectedAnswer || "Not answered"), "Correct: " + answer.correctAnswer, answer.isCorrect ? "Correct" : "Incorrect"].join(" · ")).join("\n"),
    details: "Submission reference: " + record.id + "\nPrompt: " + record.prompt +
      "\nDiagnostic answers: " + JSON.stringify(record.diagnosticAnswers || []) +
      "\nStudent response: " + record.response
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url.toString(), {
      method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload)
    });
    if (!response.ok) return { ok: false, error: "Google Sheets returned HTTP " + response.status + "." };
    const text = await response.text();
    if (text) {
      try {
        const result = JSON.parse(text);
        if (result.ok === false || result.success === false || result.error)
          return { ok: false, error: String(result.error || "Google Sheets rejected the backup.").slice(0, 300) };
      } catch { /* Existing Apps Script deployments may return a plain-text success response. */ }
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error && error.name === "AbortError" ? "Google Sheets backup timed out." : "Google Sheets backup could not be reached." };
  } finally { clearTimeout(timeout); }
}

async function notifyInstructor(env, record) {
  if (!env.RESEND_API_KEY || !env.INSTRUCTOR_EMAIL) return false;
  const heading = record.type === "writing" ? "Writing submission" : "IELTS submission";
  const html = `<div style="font-family:Arial,sans-serif;max-width:680px;margin:auto;padding:24px;color:#0F172A">
    <p style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#1E3A8A">Fex Studio · ${heading}</p>
    <h2>${escapeHtml(record.title)}</h2><p><strong>Student:</strong> ${escapeHtml(record.name)} (${escapeHtml(record.email)})</p>
    <p><strong>Reference:</strong> ${escapeHtml(record.id)} · <strong>Words:</strong> ${record.wordCount}</p>
    <p><strong>Prompt:</strong> ${escapeHtml(record.prompt)}</p><hr>
    <div style="white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.7">${escapeHtml(record.response)}</div></div>`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST", signal: controller.signal,
      headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "Fex Studio <noreply@lexacademicenglish.co.uk>",
        to: [String(env.INSTRUCTOR_EMAIL).trim(), record.email], reply_to: String(env.INSTRUCTOR_EMAIL).trim(),
        subject: "[Fex Studio] " + heading + " — " + record.name,
        html })
    });
    return response.ok;
  } catch { return false; }
  finally { clearTimeout(timeout); }
}
const MAX_DAILY_SUBMISSIONS_PER_IP = 100;

async function enforceSubmissionRateLimit(request, db) {
  const ip = String(request.headers.get("CF-Connecting-IP") || "unknown").trim().slice(0, 100) || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(ip + "|" + day)));
  const ipHash = Array.from(digest, value => value.toString(16).padStart(2, "0")).join("");

  await db.prepare("DELETE FROM submission_rate_limits WHERE limit_day < date('now','-7 days')").run();
  await db.prepare(
    "INSERT INTO submission_rate_limits (ip_hash,limit_day,request_count) VALUES (?,?,1) ON CONFLICT(ip_hash,limit_day) DO UPDATE SET request_count=request_count+1"
  ).bind(ipHash, day).run();
  const rate = await db.prepare(
    "SELECT request_count FROM submission_rate_limits WHERE ip_hash=? AND limit_day=?"
  ).bind(ipHash, day).first();

  if (Number(rate?.request_count || 0) > MAX_DAILY_SUBMISSIONS_PER_IP) {
    throw new SubmissionError(429, "Too many submissions have been received from this connection today. Please try again tomorrow.");
  }
}

export async function onRequestPost({ request, env }) {
  try {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") || "")) {
      throw new SubmissionError(415, "Send your submission as JSON.");
    }
    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin) {
      throw new SubmissionError(403, "This request origin is not allowed.");
    }
    if ((request.headers.get("Sec-Fetch-Site") || "").toLowerCase() === "cross-site") {
      throw new SubmissionError(403, "Cross-site submissions are not allowed.");
    }
    if (!env.FEX_DB) {
      throw new SubmissionError(503, "Submission storage is not configured yet. Please contact your tutor.");
    }
    await enforceSubmissionRateLimit(request, env.FEX_DB);

    const raw = await request.text();
    if (encoder.encode(raw).byteLength > 40000) {
      throw new SubmissionError(413, "This submission is too large.");
    }
    let body;
    try { body = JSON.parse(raw); }
    catch { throw new SubmissionError(400, "The submission is not valid JSON."); }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new SubmissionError(400, "The submission payload is invalid.");
    }

    const type = String(body.type || "");
    if (!["writing", "ielts"].includes(type)) {
      throw new SubmissionError(400, "The submission type is not supported.");
    }
    const courseId = type === "writing" ? "fex-writing" : "ielts-academic";

    // Reviewed submissions deliberately use name and email without a personal
    // access token. Email ownership is not verified; private course APIs remain
    // protected by separate course-scoped learner links.
    const name = String(body.studentName || body.name || "").trim();
    const email = String(body.studentEmail || body.email || "").trim().toLowerCase();
    if (!name || name.length > 160) {
      throw new SubmissionError(400, "Please provide your name before submitting.");
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new SubmissionError(400, "Please provide a valid email address for tutor feedback.");
    }

    // Validate every submitted field before creating a learner or changing enrolment.
    const title = String(type === "writing" ? body.taskType || "Writing" : body.category || body.module || "IELTS assessment").trim();
    const prompt = String(body.promptTitle || body.prompt || body.category || title).trim();
    const responseText = String(type === "writing" ? body.essayText || "" : body.essay || body.detailsPlain || body.response || "").trim();
    if (!responseText) throw new SubmissionError(400, "Your written response is empty.");
    if (title.length > 200 || prompt.length > 2000 || responseText.length > 30000) {
      throw new SubmissionError(400, "One or more submission fields exceed the permitted length.");
    }
    const wordCount = responseText.split(/\s+/).filter(Boolean).length;
    if (type === "writing") {
      const taskKey = title.toLowerCase().replace(/[\s_-]+/g, "");
      const minimumWords = taskKey === "task1" ? 150 : taskKey === "task2" ? 250 : 0;
      if (minimumWords && wordCount < minimumWords) {
        throw new SubmissionError(400, "Your " + title + " response must contain at least " + minimumWords + " words. Current count: " + wordCount + ".");
      }
    }
    const submissionId = String(body.submissionId || "").trim() || crypto.randomUUID();
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(submissionId)) {
      throw new SubmissionError(400, "The submission reference is invalid.");
    }
    const score = String(body.score || "").slice(0, 80);
    const resultLabel = String(body.bandEstimate || body.resultLabel || "").slice(0, 120);
    const timeSpent = String(body.timeSpent || body.timeTaken || "Untimed").slice(0, 80);

    const priorSubmission = await env.FEX_DB.prepare(
      "SELECT s.learner_id,s.submission_type,l.email FROM student_submissions s JOIN learners l ON l.learner_id=s.learner_id WHERE s.submission_id=?"
    ).bind(submissionId).first();
    if (priorSubmission && (
      priorSubmission.submission_type !== type ||
      String(priorSubmission.email).trim().toLowerCase() !== email
    )) {
      throw new SubmissionError(409, "This submission reference is already in use.");
    }

    let learner = await env.FEX_DB.prepare(
      "SELECT learner_id AS learnerId,email FROM learners WHERE lower(email)=? LIMIT 1"
    ).bind(email).first();
    if (!learner) {
      await env.FEX_DB.prepare(
        "INSERT INTO learners (learner_id,email) VALUES (?,?) ON CONFLICT(email) DO NOTHING"
      ).bind(crypto.randomUUID(), email).run();
      learner = await env.FEX_DB.prepare(
        "SELECT learner_id AS learnerId,email FROM learners WHERE lower(email)=? LIMIT 1"
      ).bind(email).first();
    }
    if (!learner) {
      throw new SubmissionError(500, "Your learner record could not be created. Please try again.");
    }

    const existingEnrolment = await env.FEX_DB.prepare(
      "SELECT status FROM course_enrolments WHERE learner_id=? AND course_id=?"
    ).bind(learner.learnerId, courseId).first();
    if (existingEnrolment?.status === "paused") {
      throw new SubmissionError(409, "Your enrolment for this course is paused. Please contact your tutor.");
    }
    if (!existingEnrolment) {
      await env.FEX_DB.prepare(
        "INSERT INTO course_enrolments (learner_id,course_id,status) VALUES (?,?,'active') ON CONFLICT(learner_id,course_id) DO NOTHING"
      ).bind(learner.learnerId, courseId).run();
    }
    const confirmedEnrolment = await env.FEX_DB.prepare(
      "SELECT status FROM course_enrolments WHERE learner_id=? AND course_id=?"
    ).bind(learner.learnerId, courseId).first();
    if (!confirmedEnrolment || !["active", "completed"].includes(confirmedEnrolment.status)) {
      throw new SubmissionError(409, "Your enrolment for this course is not available. Please contact your tutor.");
    }

    const identity = learner;
    await env.FEX_DB.prepare("UPDATE learners SET last_seen_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE learner_id=?")
      .bind(identity.learnerId).run();
    const insert = await env.FEX_DB.prepare(
      "INSERT OR IGNORE INTO student_submissions (submission_id,learner_id,course_id,submission_type,title,prompt,response_text,score,result_label,word_count,time_spent,metadata_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(
      submissionId, identity.learnerId, courseId, type, title, prompt, responseText, score, resultLabel, wordCount, timeSpent,
      JSON.stringify({
        targetBand: body.targetBand || null,
        category: body.category || null,
        submittedName: name,
        identityVerified: false,
        diagnosticAnswers: Array.isArray(body.diagnosticAnswers) ? body.diagnosticAnswers.slice(0, 30) : []
      })
    ).run();

    const stored = await env.FEX_DB.prepare(
      "SELECT learner_id,submission_type,backup_status,title,prompt,response_text,score,result_label,word_count,time_spent,metadata_json FROM student_submissions WHERE submission_id=?"
    ).bind(submissionId).first();
    if (!stored || stored.learner_id !== identity.learnerId || stored.submission_type !== type) {
      throw new SubmissionError(409, "This submission reference is already in use.");
    }

    let storedMetadata = {};
    try { storedMetadata = JSON.parse(stored.metadata_json || "{}"); }
    catch { storedMetadata = {}; }
    // D1 is authoritative: retries/replayed requests back up the original saved
    // payload, never replacement content supplied with a reused submission ID.
    const record = {
      id: submissionId, type, name: String(storedMetadata.submittedName || name),
      email: identity.email, title: stored.title, prompt: stored.prompt,
      response: stored.response_text, wordCount: Number(stored.word_count || 0),
      score: stored.score || "", resultLabel: stored.result_label || "",
      timeSpent: stored.time_spent || "Untimed",
      diagnosticAnswers: Array.isArray(storedMetadata.diagnosticAnswers) ? storedMetadata.diagnosticAnswers : []
    };
    const notified = insert.meta && Number(insert.meta.changes) > 0 ? await notifyInstructor(env, record) : null;
    let backupStatus = stored.backup_status || "pending";
    if (backupStatus !== "synced") {
      const backup = await backupToGoogleSheets(env, record);
      backupStatus = backup.ok ? "synced" : "failed";
      await env.FEX_DB.prepare(
        "UPDATE student_submissions SET backup_status=?,backup_synced_at=?,backup_error=? WHERE submission_id=? AND learner_id=?"
      ).bind(backupStatus, backup.ok ? new Date().toISOString() : null, backup.ok ? null : backup.error, submissionId, identity.learnerId).run();
    }
    return json(200, { ok: true, submissionId, wordCount, recorded: true, instructorNotified: notified, backupStatus });
  } catch (error) {
    if (Number.isInteger(error?.status)) {
      const headers = error.status === 429 ? { "Retry-After": String(secondsUntilUtcDayReset()) } : {};
      return json(error.status, { ok: false, error: error.message }, headers);
    }
    return json(500, { ok: false, error: "Your submission could not be recorded. Please try again." });
  }
}
