const LEVELS = new Set(["A1", "A2", "B1", "B2", "C1"]);
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function cleanText(value, max = 1200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function parseModelJson(value) {
  if (value && typeof value === "object") return value;
  const text = String(value || "").trim().replace(/^\u0060\u0060\u0060(?:json)?\s*/i, "").replace(/\s*\u0060\u0060\u0060$/, "");
  try { return JSON.parse(text); } catch (_) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error("The evaluation model did not return valid JSON.");
  }
}

function normaliseEvaluation(raw, transcript) {
  const score = Number(raw.score);
  const corrections = Array.isArray(raw.corrections) ? raw.corrections.slice(0, 5).map(item => ({
    original: cleanText(item && item.original, 240),
    improved: cleanText(item && item.improved, 280),
    reason: cleanText(item && item.reason, 320)
  })).filter(item => item.original && item.improved) : [];
  const strengths = Array.isArray(raw.strengths) ? raw.strengths.slice(0, 4).map(item => cleanText(item, 180)).filter(Boolean) : [];
  const level = LEVELS.has(raw.estimatedLevel) ? raw.estimatedLevel : "B1";
  return {
    transcript,
    estimatedLevel: level,
    score: Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 0,
    targetHit: raw.targetHit === true,
    strengths,
    corrections,
    nextStep: cleanText(raw.nextStep, 360) || "Repeat the improved response, keeping the same meaning and a clear structure."
  };
}

export async function onRequestPost({ request, env }) {
  if (!env || !env.AI || typeof env.AI.run !== "function") {
    return json({ error: "Workers AI is not available. The AI binding must be added to this Pages project." }, 503);
  }

  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > MAX_AUDIO_BYTES + 1024 * 1024) return json({ error: "The recording exceeds the upload limit. Keep it under 60 seconds and 12 MB." }, 413);

  let form;
  try {
    const contentType = request.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      return json({ error: "Send the recording as multipart/form-data." }, 415);
    }
    form = await request.formData();
  } catch (_) {
    return json({ error: "The submitted recording could not be read." }, 400);
  }

  const audio = form.get("audio");
  const level = cleanText(form.get("level"), 8).toUpperCase();
  const prompt = cleanText(form.get("prompt"), 900);
  const targetTag = cleanText(form.get("targetTag"), 160);

  if (!(audio instanceof File)) return json({ error: "An audio recording is required." }, 400);
  if (!LEVELS.has(level)) return json({ error: "Choose a target level from A1 to C1." }, 400);
  if (!prompt) return json({ error: "A speaking prompt is required." }, 400);
  if (!audio.size || audio.size > MAX_AUDIO_BYTES) {
    return json({ error: "The audio file is empty or exceeds the 12 MB recording limit. Keep recordings to 60 seconds or less." }, 413);
  }
  const mime = (audio.type || "").toLowerCase();
  if (!mime.includes("webm") && !mime.includes("mp4")) {
    return json({ error: "Use a WebM or MP4 audio recording." }, 415);
  }

  try {
    const bytes = new Uint8Array(await audio.arrayBuffer());
    const whisper = await env.AI.run("@cf/openai/whisper", {
      audio: Array.from(bytes),
      language: "en"
    });
    const transcript = cleanText(whisper && (whisper.text || whisper.transcription), 6000);
    if (!transcript) return json({ error: "Speech could not be transcribed clearly. Try again or use the self-audit." }, 422);

    const system = [
      "You are a fair CEFR speaking assessor and British English language coach.",
      "Assess the transcript for communicative success, task response, grammatical control, vocabulary and coherence appropriate to the learner's target CEFR level.",
      "Accept every intelligible English accent fairly. Never deduct marks, lower the estimated level, or describe pronunciation negatively because of accent, nationality, first language, or minor speech-recognition quirks. Do not infer accent from text.",
      "The transcript may contain speech-recognition errors. Do not treat a likely minor transcription artefact as a learner error unless the intended wording is clear from context.",
      "All improved examples, corrections, collocations and advice must use natural British English spelling and phrasing in a neutral Received Pronunciation (RP) register. Do not rewrite the learner's whole voice or penalise a different valid English variety.",
      "Score task achievement, intelligibility of the message as represented in the transcript, grammar, vocabulary and coherence. Do not score accent, voice quality or regional pronunciation.",
      "Return only a valid JSON object with exactly these keys: transcript, estimatedLevel, score, targetHit, strengths, corrections, nextStep.",
      "estimatedLevel must be one of A1, A2, B1, B2, C1. score must be an integer from 0 to 100. targetHit must be a boolean. strengths must be an array of concise strings. corrections must be an array of objects with original, improved and reason strings. nextStep must be one concise actionable sentence.",
      "Keep feedback supportive, specific and proportionate to the target level. Include no accent rating."
    ].join(" ");
    const user = [
      "Target CEFR level: " + level,
      "Practice activity / target focus: " + (targetTag || "General spoken English"),
      "Speaking prompt: " + prompt,
      "Transcribed learner response: " + transcript,
      "Evaluate the response against the prompt and target level. Preserve the learner's intended meaning."
    ].join("\n\n");
    const evaluated = await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fp8-fast", {
      messages: [
        { role: "system", content: system },
        { role: "user", content: user }
      ],
      max_tokens: 900,
      temperature: 0.2
    });
    const raw = parseModelJson(evaluated && (evaluated.response || evaluated.output_text || evaluated));
    return json(normaliseEvaluation(raw, transcript));
  } catch (error) {
    const message = String(error && error.message || error || "Workers AI request failed.");
    if (/rate.?limit|too many requests|quota|neurons|429/i.test(message)) {
      return json({ error: "The speaking evaluator is temporarily rate-limited. Please try later or continue with the self-audit." }, 429);
    }
    return json({ error: "Speaking evaluation is temporarily unavailable. Please use the self-audit and try again later." }, 502);
  }
}

export async function onRequest({ request, env }) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" } });
  if (request.method !== "POST") return json({ error: "Method not allowed. Use POST." }, 405);
  return onRequestPost({ request, env });
}