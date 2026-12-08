const encoder = new TextEncoder();
const EMAIL_PATTERN = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;

class MunRegistrationError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer"
  }});
}
function clean(value, max) {
  return String(value == null ? "" : value).trim().replace(/\\s+/g, " ").slice(0, max);
}
function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
async function sha256(value) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function notifyInstructor(env, record) {
  if (!env.RESEND_API_KEY || !env.INSTRUCTOR_EMAIL) return { sent: false, reason: "not_configured" };
  const html = `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;padding:24px;color:#182536">
    <p style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#3979A8">Fex Studio · Model United Nations</p>
    <h2>New MUN programme registration</h2>
    <p><strong>Student:</strong> ${escapeHtml(record.name)}</p>
    <p><strong>Email:</strong> ${escapeHtml(record.email)}</p>
    <p><strong>School:</strong> ${escapeHtml(record.school || "Not provided")}</p>
    <p><strong>Year group:</strong> ${escapeHtml(record.yearGroup || "Not provided")}</p>
    <p><strong>Previous MUN experience:</strong> ${escapeHtml(record.experience || "Not provided")}</p>
    <p><strong>Registration reference:</strong> ${escapeHtml(record.id)}</p>
    <hr><p style="font-size:12px;color:#627184">This registration is stored separately from IELTS, Retail and Engineering submissions.</p>
  </div>`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST", signal: controller.signal,
      headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "Fex Studio <noreply@lexacademicenglish.co.uk>",
        to: [String(env.INSTRUCTOR_EMAIL).trim()],
        subject: "[Fex Studio] New MUN registration — " + record.name,
        html
      })
    });
    if (!response.ok) return { sent: false, reason: "provider_error" };
    return { sent: true };
  } catch {
    return { sent: false, reason: "provider_unavailable" };
  } finally {
    clearTimeout(timeout);
  }
}
export async function onRequestPost({ request, env }) {
  try {
    if (!/^application\\/json(?:\\s*;|$)/i.test(request.headers.get("Content-Type") || ""))
      throw new MunRegistrationError(415, "Send the registration as JSON.");
    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin)
      throw new MunRegistrationError(403, "This registration origin is not allowed.");
    if ((request.headers.get("Sec-Fetch-Site") || "").toLowerCase() === "cross-site")
      throw new MunRegistrationError(403, "Cross-site registration requests are not allowed.");
    if (!env.FEX_DB) throw new MunRegistrationError(503, "Registration storage is not configured.");
    const raw = await request.text();
    if (encoder.encode(raw).byteLength > 8000) throw new MunRegistrationError(413, "The registration is too large.");
    let body;
    try { body = JSON.parse(raw); } catch { throw new MunRegistrationError(400, "The registration is not valid JSON."); }
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new MunRegistrationError(400, "The registration details are invalid.");

    // Quiet honeypot: bots receive a neutral success response without creating a record.
    if (clean(body.website, 200)) return json(201, { ok: true, registered: true, notification: "received" });

    const name = clean(body.studentName, 160);
    const email = clean(body.studentEmail, 254).toLowerCase();
    const school = clean(body.schoolName, 160);
    const yearGroup = clean(body.yearGroup, 40);
    const experience = clean(body.experienceLevel, 60);
    if (name.length < 2) throw new MunRegistrationError(400, "Please enter your full name.");
    if (!EMAIL_PATTERN.test(email) || email.length > 254)
      throw new MunRegistrationError(400, "Please enter a valid email address.");
    if (!["", "First conference", "Some experience", "Experienced delegate"].includes(experience))
      throw new MunRegistrationError(400, "Please select a valid experience level.");

    const ip = String(request.headers.get("CF-Connecting-IP") || "unknown").slice(0, 100);
    const day = new Date().toISOString().slice(0, 10);
    const ipHash = await sha256(ip + "|" + day);
    await env.FEX_DB.prepare("DELETE FROM mun_registration_rate_limits WHERE limit_day < date('now','-7 days')").run();
    await env.FEX_DB.prepare(
      "INSERT INTO mun_registration_rate_limits (ip_hash,limit_day,request_count) VALUES (?,?,1) ON CONFLICT(ip_hash,limit_day) DO UPDATE SET request_count=request_count+1"
    ).bind(ipHash, day).run();
    const rate = await env.FEX_DB.prepare(
      "SELECT request_count FROM mun_registration_rate_limits WHERE ip_hash=? AND limit_day=?"
    ).bind(ipHash, day).first();
    if (Number(rate?.request_count || 0) > 5)
      throw new MunRegistrationError(429, "Too many registration attempts. Please try again tomorrow.");

    const existing = await env.FEX_DB.prepare(
      "SELECT registration_id,notification_status FROM mun_registrations WHERE student_email=?"
    ).bind(email).first();
    const registrationId = existing?.registration_id || crypto.randomUUID();
    await env.FEX_DB.prepare(
      "INSERT INTO mun_registrations (registration_id,student_name,student_email,school_name,year_group,experience_level) VALUES (?,?,?,?,?,?) ON CONFLICT(student_email) DO UPDATE SET student_name=excluded.student_name,school_name=excluded.school_name,year_group=excluded.year_group,experience_level=excluded.experience_level,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')"
    ).bind(registrationId, name, email, school, yearGroup, experience).run();

    const saved = await env.FEX_DB.prepare(
      "SELECT registration_id,student_name,student_email,school_name,year_group,experience_level,notification_status FROM mun_registrations WHERE student_email=?"
    ).bind(email).first();
    if (!saved) throw new MunRegistrationError(500, "Your registration could not be saved. Please try again.");

    let notification = saved.notification_status;
    if (notification !== "sent" && env.RESEND_API_KEY && env.INSTRUCTOR_EMAIL) {
      const claim = await env.FEX_DB.prepare(
        "UPDATE mun_registrations SET notification_claimed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE registration_id=? AND notification_status!='sent' AND (notification_claimed_at IS NULL OR notification_claimed_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 minutes'))"
      ).bind(saved.registration_id).run();
      if (Number(claim.meta?.changes || 0) > 0) {
        const result = await notifyInstructor(env, {
          id: saved.registration_id, name: saved.student_name, email: saved.student_email,
          school: saved.school_name, yearGroup: saved.year_group, experience: saved.experience_level
        });
        notification = result.sent ? "sent" : "failed";
        await env.FEX_DB.prepare(
          "UPDATE mun_registrations SET notification_status=?,notification_sent_at=?,notification_claimed_at=NULL WHERE registration_id=?"
        ).bind(notification, result.sent ? new Date().toISOString() : null, saved.registration_id).run();
      } else {
        notification = "pending";
      }
    } else if (notification !== "sent") {
      notification = "not_configured";
    }

    return json(201, {
      ok: true, registered: true, registrationId: saved.registration_id,
      notification, message: "Your MUN registration has been recorded."
    });
  } catch (error) {
    if (Number.isInteger(error?.status)) return json(error.status, { ok: false, error: error.message });
    return json(500, { ok: false, error: "Your registration could not be completed. Please try again." });
  }
}
