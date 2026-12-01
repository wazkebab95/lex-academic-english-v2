const COURSE_ID = "retail-business-english";
const encoder = new TextEncoder();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class AuthError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  }});
}
function decodeBase64Url(value) {
  const normalised = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalised + "=".repeat((4 - normalised.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}
function decodeJsonSegment(value) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}
function normaliseTeamOrigin(value) {
  const input = String(value || "").trim();
  if (!input) throw new AuthError(503, "Student sign-in is not configured.");
  let url;
  try { url = new URL(input.includes("://") ? input : "https://" + input); }
  catch { throw new AuthError(503, "Student sign-in is not configured."); }
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username || url.password)
    throw new AuthError(503, "Student sign-in is not configured.");
  return url.origin;
}
async function verifyStudentEmail(request, env) {
  const issuer = normaliseTeamOrigin(env.CF_ACCESS_TEAM_DOMAIN);
  const audience = String(env.RETAIL_ACCESS_AUD || "").trim();
  if (!audience) throw new AuthError(503, "Student sign-in is not configured.");
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) throw new AuthError(401, "Please sign in through student access to submit results.");
  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError(401, "Student sign-in could not be verified.");
  let header, claims;
  try { header = decodeJsonSegment(parts[0]); claims = decodeJsonSegment(parts[1]); }
  catch { throw new AuthError(401, "Student sign-in could not be verified."); }
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid)
    throw new AuthError(401, "Student sign-in could not be verified.");
  let response;
  try { response = await fetch(issuer + "/cdn-cgi/access/certs", { headers: { Accept: "application/json" } }); }
  catch { throw new AuthError(503, "Student sign-in verification is temporarily unavailable."); }
  if (!response.ok) throw new AuthError(503, "Student sign-in verification is temporarily unavailable.");
  let jwks;
  try { jwks = await response.json(); }
  catch { throw new AuthError(503, "Student sign-in verification is temporarily unavailable."); }
  const jwk = Array.isArray(jwks.keys) ? jwks.keys.find(key => key.kid === header.kid && key.kty === "RSA") : null;
  if (!jwk || (jwk.use && jwk.use !== "sig") || (jwk.alg && jwk.alg !== "RS256"))
    throw new AuthError(401, "Student sign-in could not be verified.");
  let valid = false;
  try {
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    valid = await crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, decodeBase64Url(parts[2]), encoder.encode(parts[0] + "." + parts[1]));
  } catch { throw new AuthError(401, "Student sign-in could not be verified."); }
  if (!valid) throw new AuthError(401, "Student sign-in could not be verified.");
  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== issuer || !audiences.includes(audience) || !Number.isFinite(claims.exp) || claims.exp <= now ||
      (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 60)) ||
      (claims.iat !== undefined && (!Number.isFinite(claims.iat) || claims.iat > now + 60)))
    throw new AuthError(401, "Student sign-in could not be verified.");
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email)) throw new AuthError(401, "Student sign-in has no valid learner identity.");
  const accessEmail = request.headers.get("Cf-Access-Authenticated-User-Email");
  if (accessEmail && accessEmail.trim().toLowerCase() !== email)
    throw new AuthError(401, "Student sign-in could not be verified.");
  return email;
}

export async function onRequestPost({ request, env }) {
  try {
    const mediaType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (mediaType !== "application/json")
      return json(415, { ok: false, error: "Submit JSON data." });
    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin)
      return json(403, { ok: false, error: "Request origin not permitted." });
    if (!env.FEX_DB) return json(503, { ok: false, error: "Results storage unavailable." });
    const email = await verifyStudentEmail(request, env);
    const raw = await request.text();
    if (encoder.encode(raw).byteLength > 16000)
      return json(413, { ok: false, error: "Submission is too large." });
    let payload;
    try { payload = JSON.parse(raw); }
    catch { return json(400, { ok: false, error: "Invalid submission." }); }
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || !payload.answers ||
        !Number.isInteger(payload.total) || payload.total < 0 || payload.total > 18 || payload.maximum !== 18)
      return json(400, { ok: false, error: "The result payload is invalid." });
    const learner = await env.FEX_DB.prepare(
      "SELECT l.learner_id,l.email FROM learners l JOIN course_enrolments e ON e.learner_id=l.learner_id WHERE lower(l.email)=? AND e.course_id=? AND e.status='active'"
    ).bind(email, COURSE_ID).first();
    if (!learner) return json(403, { ok: false, error: "This account is not enrolled in the Retail Business English course." });
    const id = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    await env.FEX_DB.prepare(
      "INSERT INTO student_submissions (submission_id,learner_id,course_id,submission_type,title,prompt,response_text,score,result_label,word_count,time_spent,metadata_json,submitted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(
      id, learner.learner_id, COURSE_ID, "assessment",
      "Chapter 3: Fuel Retail & Forecourt Operations",
      "Chapter 3 graded exercises", JSON.stringify(payload.answers, null, 2),
      payload.total, payload.total + "/18", 0, "",
      JSON.stringify({ assessmentId: "retail-chapter-3", maximum: 18, submittedAt: timestamp }), timestamp
    ).run();
    return json(200, { ok: true, submissionId: id, score: payload.total, maximum: 18 });
  } catch (error) {
    if (error instanceof AuthError) return json(error.status, { ok: false, error: error.message });
    return json(500, { ok: false, error: "Results could not be saved. Please try again." });
  }
}
