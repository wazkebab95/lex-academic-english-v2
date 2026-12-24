const encoder = new TextEncoder();

class AuthError extends Error {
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

function decodeBase64Url(value) {
  const normalised = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalised + "=".repeat((4 - normalised.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function decodeJsonSegment(value) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}

function normaliseTeamOrigin(value) {
  const input = String(value || "").trim();
  if (!input) throw new AuthError(503, "Teacher authentication is not configured.");
  let url;
  try {
    url = new URL(/^https:\/\//i.test(input) ? input : "https://" + input);
  } catch {
    throw new AuthError(503, "Teacher authentication is not configured.");
  }
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new AuthError(503, "Teacher authentication is not configured.");
  }
  return url.origin;
}

export async function verifyTeacherIdentity(request, env) {
  const teamOrigin = normaliseTeamOrigin(env.CF_ACCESS_TEAM_DOMAIN);
  const audience = String(env.TEACHER_ACCESS_AUD || "").trim();
  const allowedEmails = String(env.TEACHER_ALLOWED_EMAILS || "")
    .split(",")
    .map(value => value.trim().toLowerCase())
    .filter(Boolean);

  if (!audience || allowedEmails.length === 0) {
    throw new AuthError(503, "Teacher authentication is not configured.");
  }

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) throw new AuthError(401, "An authorised teacher sign-in is required.");

  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError(401, "The teacher sign-in could not be verified.");

  let header;
  let claims;
  try {
    header = decodeJsonSegment(parts[0]);
    claims = decodeJsonSegment(parts[1]);
  } catch {
    throw new AuthError(401, "The teacher sign-in could not be verified.");
  }

  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    throw new AuthError(401, "The teacher sign-in could not be verified.");
  }

  let jwksResponse;
  try {
    jwksResponse = await fetch(teamOrigin + "/cdn-cgi/access/certs", {
      headers: { Accept: "application/json" }
    });
  } catch {
    throw new AuthError(503, "Teacher sign-in verification is temporarily unavailable.");
  }
  if (!jwksResponse.ok) {
    throw new AuthError(503, "Teacher sign-in verification is temporarily unavailable.");
  }

  let jwks;
  try {
    jwks = await jwksResponse.json();
  } catch {
    throw new AuthError(503, "Teacher sign-in verification is temporarily unavailable.");
  }

  const jwk = Array.isArray(jwks.keys)
    ? jwks.keys.find(key => key.kid === header.kid && key.kty === "RSA")
    : null;
  if (!jwk || (jwk.use && jwk.use !== "sig") || (jwk.alg && jwk.alg !== "RS256")) {
    throw new AuthError(401, "The teacher sign-in could not be verified.");
  }

  let validSignature = false;
  try {
    const publicKey = await globalThis.crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    validSignature = await globalThis.crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" },
      publicKey,
      decodeBase64Url(parts[2]),
      encoder.encode(parts[0] + "." + parts[1])
    );
  } catch {
    throw new AuthError(401, "The teacher sign-in could not be verified.");
  }
  if (!validSignature) throw new AuthError(401, "The teacher sign-in could not be verified.");

  if (!claims || typeof claims !== "object" || Array.isArray(claims)) {
    throw new AuthError(401, "The teacher sign-in could not be verified.");
  }

  const now = Math.floor(Date.now() / 1000);
  const tokenAudiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    claims.iss !== teamOrigin ||
    !tokenAudiences.includes(audience) ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= now ||
    (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 60)) ||
    (claims.iat !== undefined && (!Number.isFinite(claims.iat) || claims.iat > now + 60))
  ) {
    throw new AuthError(401, "The teacher sign-in could not be verified.");
  }

  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (!email || !allowedEmails.includes(email)) {
    throw new AuthError(403, "This account is not authorised to view teacher records.");
  }

  const accessEmail = request.headers.get("Cf-Access-Authenticated-User-Email");
  if (accessEmail && accessEmail.trim().toLowerCase() !== email) {
    throw new AuthError(401, "The teacher sign-in could not be verified.");
  }

  return { email };
}

async function fetchTeacherSheetData(webhookUrl) {
  const maxAttempts = 3;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(webhookUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal
      });

      if (!response.ok) {
        if (response.status !== 429 && response.status < 500) {
          throw new AuthError(502, "Teacher data is temporarily unavailable.");
        }
        lastError = new Error("Temporary Google Sheets response: " + response.status);
      } else {
        let data;
        try {
          data = await response.json();
        } catch {
          lastError = new Error("Google Sheets returned unreadable data.");
        }
        if (data !== undefined) {
          if (
            !data || typeof data !== "object" || Array.isArray(data) ||
            !Array.isArray(data.ieltsResults) ||
            !Array.isArray(data.writingSubmissions)
          ) {
            lastError = new Error("Google Sheets returned an invalid dashboard payload.");
          } else {
            return data;
          }
        }
      }
    } catch (error) {
      if (error instanceof AuthError) throw error;
      lastError = error;
    } finally {
      clearTimeout(timeout);
    }

    if (attempt < maxAttempts) {
      await new Promise(resolve => setTimeout(resolve, 200 * (2 ** (attempt - 1))));
    }
  }

  throw new AuthError(502, "Teacher data is temporarily unavailable.");
}

function formatAssessmentResponse(prompt, responseText) {
  let answers;
  try { answers = JSON.parse(responseText || ""); } catch { answers = null; }
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
    return "Prompt:\n" + (prompt || "Assessment") + "\n\nStudent response:\n" + (responseText || "No response recorded.");
  }

  if (answers.caseStudy && typeof answers.caseStudy === "object") {
    const caseStudy = answers.caseStudy;
    return "Retail case study — The seasonal stock shortfall\\n\\n" +
      "1. Priorities and immediate actions\\n" + (caseStudy.priorities || "No response recorded.") + "\\n\\n" +
      "2. Supplier message\\n" + (caseStudy.supplierMessage || "No response recorded.") + "\\n\\n" +
      "3. Internal update\\n" + (caseStudy.internalUpdate || "No response recorded.");
  }
  const labels = {
    matching: "Exercise 1 — Terminology matching",
    gapFill: "Exercise 2 — Contextual gap-fill",
    upgrades: "Exercise 3 — Executive statement upgrades",
    scenarios: "Exercise 4 — HSSE decision scenarios"
  };
  const sections = [];
  for (const key of ["matching", "gapFill", "upgrades", "scenarios"]) {
    const items = Array.isArray(answers[key]) ? answers[key] : [];
    if (!items.length) continue;
    const lines = items.map((item, index) => {
      const question = item.term || item.prompt || ("Question " + (index + 1));
      let selected = item.selected;
      let expected = item.correct;
      if (Array.isArray(item.choices)) {
        const selectedIndex = selected === null || selected === undefined || selected === "" ? -1 : Number(selected);
        selected = Number.isInteger(selectedIndex) && selectedIndex >= 0 ? item.choices[selectedIndex] : "Not answered";
        expected = Number.isInteger(Number(expected)) && item.choices[Number(expected)] !== undefined ? item.choices[Number(expected)] : expected;
      }
      return [
        (index + 1) + ". " + question,
        "Student answer: " + (selected === null || selected === undefined || selected === "" ? "Not answered" : selected),
        "Expected answer: " + (expected === null || expected === undefined ? "Not available" : expected),
        "Result: " + (item.isCorrect ? "Correct" : "Incorrect")
      ].concat(item.explanation ? ["Explanation: " + item.explanation] : []).join("\n");
    });
    sections.push(labels[key] + "\n" + lines.join("\n\n"));
  }
  return "Assessment: " + (prompt || "Retail assessment") + "\n\n" +
    (sections.length ? sections.join("\n\n——————————\n\n") : "Recorded response:\n" + responseText);
}

export async function onRequestGet({ request, env }) {
  try {
    const identity = await verifyTeacherIdentity(request, env);
    let ieltsResults = [];
    let writingSubmissions = [];
    let generatedAt = new Date().toISOString();

    if (env.FEX_DB) {
      const [submissionRows, progressRows, reviewRows, attemptRows, feedbackRows, learnerRows] = await Promise.all([
        env.FEX_DB.prepare("SELECT s.submission_id,s.learner_id,l.email,s.course_id,s.submission_type,s.title,s.prompt,s.response_text,s.score,s.result_label,s.word_count,s.time_spent,s.metadata_json,s.backup_status,s.backup_synced_at,s.backup_error,s.submitted_at FROM student_submissions s JOIN learners l ON l.learner_id=s.learner_id ORDER BY s.submitted_at DESC LIMIT 1000").all(),
        env.FEX_DB.prepare("SELECT l.learner_id,l.email,mp.module_id,mp.status,mp.correct_answers,mp.total_questions,mp.attempts,mp.completed_at,mp.updated_at FROM learners l JOIN course_enrolments e ON e.learner_id=l.learner_id AND e.course_id=? AND e.status='active' LEFT JOIN module_progress mp ON mp.learner_id=l.learner_id AND mp.course_id=e.course_id ORDER BY l.email,mp.module_id").bind("retail-business-english").all(),
        env.FEX_DB.prepare("SELECT learner_id,item_id,repetitions,interval_days,due_at,last_reviewed_at,last_rating FROM vocabulary_reviews WHERE course_id=?").bind("retail-business-english").all(),
        env.FEX_DB.prepare("SELECT attempt_id,learner_id,assessment_id,score,total,submitted_at FROM assessment_attempts WHERE course_id=? ORDER BY submitted_at DESC LIMIT 500").bind("retail-business-english").all(),
        env.FEX_DB.prepare("SELECT feedback_id,learner_id,module_id,teacher_email,feedback,created_at FROM teacher_feedback WHERE course_id=? ORDER BY created_at DESC LIMIT 500").bind("retail-business-english").all(),
        env.FEX_DB.prepare("SELECT l.learner_id,l.email,l.full_name,l.created_at,e.course_id,e.status,e.assigned_at,CASE WHEN e.status='active' AND EXISTS (SELECT 1 FROM student_access_tokens t WHERE t.learner_id=l.learner_id AND t.course_id=e.course_id AND t.revoked_at IS NULL AND t.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) THEN 1 ELSE 0 END AS has_valid_access_link FROM learners l JOIN course_enrolments e ON e.learner_id=l.learner_id ORDER BY lower(COALESCE(l.full_name,l.email)),lower(l.email),e.course_id").all()
      ]);
      const submissions = submissionRows.results || [];
      writingSubmissions = submissions.filter(item => item.submission_type === "writing").map(item => ({
        "Timestamp": item.submitted_at, "Submission ID": item.submission_id,
        "Student Name": item.metadata_json ? (() => { try { return JSON.parse(item.metadata_json).submittedName || item.email; } catch { return item.email; } })() : item.email,
        "Student Email": item.email, "Task Type": item.title, "Prompt Title": item.prompt,
        "Word Count": item.word_count, "Time Spent": item.time_spent, "Essay Text": item.response_text, "Backup Status": item.backup_status, "Backup Synced At": item.backup_synced_at, "Backup Error": item.backup_error
      }));
      ieltsResults = submissions.filter(item => item.submission_type === "ielts" || item.submission_type === "assessment").map(item => ({
        "Timestamp": item.submitted_at, "Submission ID": item.submission_id,
        "Student Name": item.metadata_json ? (() => { try { return JSON.parse(item.metadata_json).submittedName || item.email; } catch { return item.email; } })() : item.email,
        "Student Email": item.email, "Category": item.title, "Raw Score": item.score,
        "Band Estimate": item.result_label, "Time Taken": item.time_spent, "Backup Status": item.backup_status, "Backup Synced At": item.backup_synced_at, "Backup Error": item.backup_error,
        "Diagnostic Focus": (() => { try { const answers = JSON.parse(item.metadata_json || "{}").diagnosticAnswers || []; return answers.map(answer => [answer.topic, "Selected: " + (answer.selectedAnswer || "Not answered"), "Correct: " + answer.correctAnswer, answer.isCorrect ? "Correct" : "Incorrect"].join(" · ")).join("\n"); } catch { return ""; } })(),
        "Detailed Responses": formatAssessmentResponse(item.prompt, item.response_text)
      }));
      // Best-effort legacy archive read keeps historic records visible during migration.
      // Reuse the resilient Sheets reader, but never let an archive outage block D1.
      let legacyData = null;
      if (env.GOOGLE_SHEET_WEBHOOK_URL) {
        try {
          const legacyUrl = new URL(env.GOOGLE_SHEET_WEBHOOK_URL);
          legacyUrl.searchParams.set("action", "teacher_dashboard");
          legacyData = await fetchTeacherSheetData(legacyUrl.toString());
        } catch {
          // D1 remains authoritative if the legacy archive is unavailable.
        }
      }
      if (legacyData) {
        const writingIds = new Set(writingSubmissions.map(item => item["Submission ID"]).filter(Boolean));
        const ieltsIds = new Set(ieltsResults.map(item => item["Submission ID"]).filter(Boolean));
        writingSubmissions.push(...legacyData.writingSubmissions.filter(item => !item["Submission ID"] || !writingIds.has(item["Submission ID"])));
        ieltsResults.push(...legacyData.ieltsResults.filter(item => !item["Submission ID"] || !ieltsIds.has(item["Submission ID"])));
      }
      return json(200, {
        ok: true, instructor: identity.email, generatedAt, dataSource: "fex_d1",
        ieltsResults, writingSubmissions,
        allSubmissions: submissions.map(item => ({
          submissionId: item.submission_id,
          learnerId: item.learner_id,
          email: item.email,
          courseId: item.course_id,
          submissionType: item.submission_type,
          title: item.title,
          prompt: item.prompt,
          responseText: item.response_text,
          score: item.score,
          resultLabel: item.result_label,
          wordCount: item.word_count,
          timeSpent: item.time_spent,
          metadata: item.metadata_json,
          backupStatus: item.backup_status,
          backupSyncedAt: item.backup_synced_at,
          backupError: item.backup_error,
          submittedAt: item.submitted_at
        })),
        enrolledLearners: learnerRows.results || [],
        learnerProgress: progressRows.results || [],
        vocabularyReviews: reviewRows.results || [],
        assessmentAttempts: attemptRows.results || [],
        teacherFeedback: feedbackRows.results || []
      });
    }

    // Temporary legacy read path: retained only until the D1 binding and migration are enabled.
    if (!env.GOOGLE_SHEET_WEBHOOK_URL) throw new AuthError(503, "Fex database storage is not configured yet.");
    let webhookUrl;
    try { webhookUrl = new URL(env.GOOGLE_SHEET_WEBHOOK_URL); }
    catch { throw new AuthError(503, "Legacy learner records are not configured."); }
    webhookUrl.searchParams.set("action", "teacher_dashboard");
    const data = await fetchTeacherSheetData(webhookUrl.toString());
    return json(200, {
      ok: true, instructor: identity.email, generatedAt: data.generatedAt || generatedAt, dataSource: "legacy_sheets",
      ieltsResults: data.ieltsResults, writingSubmissions: data.writingSubmissions,
      learnerProgress: [], vocabularyReviews: [], assessmentAttempts: [], teacherFeedback: []
    });
  } catch (error) {
    if (error instanceof AuthError) return json(error.status, { ok: false, error: error.message });
    return json(500, { ok: false, error: "Teacher data could not be loaded." });
  }
}

export async function onRequestPost({ request, env }) {
  try {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") || "")) {
      throw new AuthError(415, "Send teacher feedback as JSON.");
    }
    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin) throw new AuthError(403, "This request origin is not allowed.");
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 6000) throw new AuthError(413, "The feedback is too long.");
    let payload;
    try { payload = JSON.parse(raw); } catch { throw new AuthError(400, "The feedback request is invalid."); }
    const identity = await verifyTeacherIdentity(request, env);
    if (!env.FEX_DB) throw new AuthError(503, "Learner progress storage is not configured.");
    if (!payload || payload.action !== "teacher_feedback") throw new AuthError(400, "The requested teacher action is not supported.");
    const learnerEmail = typeof payload.learnerEmail === "string" ? payload.learnerEmail.trim().toLowerCase() : "";
    const moduleId = typeof payload.moduleId === "string" ? payload.moduleId : "";
    const feedback = typeof payload.feedback === "string" ? payload.feedback.trim() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(learnerEmail) || !["vocabulary","grammar","communication","case-study","assessment"].includes(moduleId) || !feedback || feedback.length > 2000) {
      throw new AuthError(400, "Check the learner, module and feedback fields.");
    }
    const learner = await env.FEX_DB.prepare("SELECT l.learner_id FROM learners l JOIN course_enrolments e ON e.learner_id=l.learner_id WHERE lower(l.email)=? AND e.course_id=? AND e.status='active'").bind(learnerEmail,"retail-business-english").first();
    if (!learner) throw new AuthError(404, "The active learner record was not found.");
    await env.FEX_DB.prepare("INSERT INTO teacher_feedback (feedback_id,learner_id,course_id,module_id,teacher_email,feedback) VALUES (?,?,?,?,?,?)").bind(crypto.randomUUID(),learner.learner_id,"retail-business-english",moduleId,identity.email,feedback).run();
    return json(200,{ok:true,message:"Feedback saved to the learner's private progress record."});
  } catch (error) {
    if (error instanceof AuthError) return json(error.status,{ok:false,error:error.message});
    return json(500,{ok:false,error:"Teacher feedback could not be saved."});
  }
}
