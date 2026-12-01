import { verifyStudentAccess } from "../../_shared/student-access.js";
const encoder = new TextEncoder();
const MAX_BODY_BYTES = 16 * 1024;
const MAX_RESPONSE_CHARS = 10000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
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

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function onRequestPost({ request, env }) {
  try {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") || "")) {
      throw new HttpError(415, "Send the assessment as JSON.");
    }

    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin) {
      throw new HttpError(403, "This submission origin is not allowed.");
    }

    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (contentLength > MAX_BODY_BYTES) throw new HttpError(413, "The submission is too large.");

    const rawBody = await request.text();
    if (encoder.encode(rawBody).byteLength > MAX_BODY_BYTES) {
      throw new HttpError(413, "The submission is too large.");
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      throw new HttpError(400, "The submission is not valid JSON.");
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new HttpError(400, "The submission format is invalid.");
    }

    const identity = await verifyStudentAccess(request, env, { courseId: "retail-business-english" });

    if (payload.consentToSubmit !== true) {
      throw new HttpError(400, "Confirm that you agree to send the assessment score to your tutor.");
    }

    const correct = payload.correct;
    const total = payload.total;
    if (!Number.isInteger(correct) || !Number.isInteger(total) || total !== 4 || correct < 0 || correct > total) {
      throw new HttpError(400, "The assessment score is invalid.");
    }

    const role = typeof payload.role === "string" ? payload.role.trim() : "";
    const missedTopics = typeof payload.missedTopics === "string" ? payload.missedTopics.trim() : "";
    if (role.length > 120 || missedTopics.length > 500) {
      throw new HttpError(400, "One or more assessment fields are too long.");
    }

    const includeWrittenResponse = payload.includeWrittenResponse === true;
    const writtenResponse = includeWrittenResponse && typeof payload.writtenResponse === "string"
      ? payload.writtenResponse.trim()
      : "";
    if (includeWrittenResponse && (!writtenResponse || writtenResponse.length > MAX_RESPONSE_CHARS)) {
      throw new HttpError(400, "The written response is empty or too long.");
    }

    if (!env.FEX_DB) throw new HttpError(503, "Submission storage is not configured.");
    const submissionId = crypto.randomUUID();
    const responseText = includeWrittenResponse ? writtenResponse : JSON.stringify({ role, missedTopics, score: scoreLabel });
    const wordCount = responseText.split(/\s+/).filter(Boolean).length;
    await env.FEX_DB.prepare("INSERT INTO student_submissions (submission_id,learner_id,course_id,submission_type,title,prompt,response_text,score,result_label,word_count,time_spent,metadata_json) VALUES (?,?,?,'assessment',?,?,?,?,?,?,?,?)")
      .bind(submissionId, identity.learnerId, "retail-business-english", "Retail foundation assessment", "Retail diagnostic assessment", responseText, scoreLabel, percentage + "%", wordCount, "Untimed", JSON.stringify({ role, missedTopics, writtenResponseIncluded: includeWrittenResponse })).run();

    const instructorEmail = String(env.INSTRUCTOR_EMAIL || "").trim();
    const resendKey = String(env.RESEND_API_KEY || "").trim();
    if (!EMAIL_PATTERN.test(instructorEmail) || !resendKey) {
      throw new HttpError(503, "The assessment delivery service is not configured.");
    }

    const timestamp = new Date().toLocaleString("en-GB", {
      timeZone: "Europe/Istanbul",
      dateStyle: "medium",
      timeStyle: "short"
    });
    const percentage = Math.round((correct / total) * 100);
    const scoreLabel = correct + " / " + total + " (" + percentage + "%)";
    const safeWrittenResponse = includeWrittenResponse
      ? '<h2>Written response (student opted in)</h2><pre style="white-space:pre-wrap;font:14px/1.6 sans-serif;background:#f6f8fa;padding:16px;border:1px solid #dce3e9;">' + escapeHtml(writtenResponse) + "</pre>"
      : "<p>The student did not opt in to sharing the written response.</p>";

    const html = [
      '<div style="font-family:Arial,sans-serif;max-width:680px;margin:0 auto;color:#182536;line-height:1.6">',
      "<h1>Retail Business English assessment</h1>",
      "<p><strong>Verified Access identity:</strong> " + escapeHtml(identity.email) + "</p>",
      "<p><strong>Score:</strong> " + escapeHtml(scoreLabel) + "</p>",
      "<p><strong>Retail focus / role:</strong> " + escapeHtml(role || "Not supplied") + "</p>",
      "<p><strong>Topics to review:</strong> " + escapeHtml(missedTopics || "None reported") + "</p>",
      "<p><strong>Received:</strong> " + escapeHtml(timestamp) + "</p>",
      safeWrittenResponse,
      "</div>"
    ].join("");

    let delivery;
    try {
      delivery = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + resendKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: "Lex Academic English <assessments@lexacademicenglish.co.uk>",
          to: [instructorEmail],
          subject: "Retail Business English assessment submission",
          html
        })
      });
    } catch {
      throw new HttpError(502, "The assessment could not be delivered. Please try again later.");
    }
    if (!delivery.ok) {
      throw new HttpError(502, "The assessment could not be delivered. Please try again later.");
    }

    return json(200, {
      success: true,
      submissionId,
      recorded: true,
      message: "Your assessment has been saved and sent to your tutor.",
      writtenResponseIncluded: includeWrittenResponse
    });
  } catch (error) {
    if (Number.isInteger(error?.status)) return json(error.status, { success: false, error: error.message });
    return json(500, { success: false, error: "The assessment could not be processed." });
  }
}
