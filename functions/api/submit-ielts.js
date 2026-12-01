function json(body, status = 410) {
  return new Response(JSON.stringify(body), { status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  }});
}
export async function onRequestPost() {
  return json({ ok: false, success: false, error: "This legacy submission route has been retired. Please use the password-free personal learner link and the student submission form." });
}
