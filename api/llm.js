// ════════════════════════════════════════════════════════════════════════════
// XSMC AI Evaluator — multi-provider LLM proxy (Vercel serverless function)
//
// POST /api/llm
//   { provider, apiKey, model, baseUrl, maxTokens, prompt, imageBase64, imageType }
//   → { text }  or  { error }
// GET /api/llm
//   → { ok:true, envProviders:[...] }   providers with a server-side env key set
//
// Any ONE key works. Client key wins; otherwise the provider's env var is used:
//   ANTHROPIC_API_KEY · OPENAI_API_KEY · GEMINI_API_KEY · MIMO_API_KEY ·
//   OPENROUTER_API_KEY · CUSTOM_API_KEY
// ════════════════════════════════════════════════════════════════════════════

const DEFAULTS = {
  anthropic:  { model: "claude-sonnet-4-6" },
  openai:     { base: "https://api.openai.com/v1",     model: "gpt-4o" },
  gemini:     { model: "gemini-3.6-flash" },
  mimo:       { base: "https://api.xiaomimimo.com/v1", model: "mimo-v2.5-pro" },
  openrouter: { base: "https://openrouter.ai/api/v1",  model: "anthropic/claude-sonnet-4.5" },
  custom:     { base: "", model: "" },
};

const ENV_KEYS = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  mimo: "MIMO_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  custom: "CUSTOM_API_KEY",
};

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();

  if (req.method === "GET") {
    const envProviders = Object.keys(ENV_KEYS).filter(p => !!process.env[ENV_KEYS[p]]);
    return res.status(200).json({ ok: true, envProviders });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const b = req.body || {};
  const provider = DEFAULTS[b.provider] ? b.provider : "anthropic";
  const key = (b.apiKey || "").trim() || process.env[ENV_KEYS[provider]] || "";
  if (!key) return res.status(400).json({ error: "No API key — paste one in the app, or set " + ENV_KEYS[provider] + " in Vercel env vars." });

  const model = (b.model || "").trim() || DEFAULTS[provider].model;
  const maxTokens = Math.min(Number(b.maxTokens) || 2000, 8000);
  const prompt = String(b.prompt || "");
  if (!prompt) return res.status(400).json({ error: "Empty prompt" });
  const img = b.imageBase64 ? { data: String(b.imageBase64), mime: String(b.imageType || "image/png") } : null;

  try {
    let text = "";
    if (provider === "anthropic") {
      text = await callAnthropic(key, model, maxTokens, prompt, img);
    } else if (provider === "gemini") {
      text = await callGemini(key, model, maxTokens, prompt, img);
    } else {
      const base = (String(b.baseUrl || "").trim() || DEFAULTS[provider].base).replace(/\/+$/, "");
      if (!base) return res.status(400).json({ error: "Custom provider needs an OpenAI-compatible base URL (ending in /v1)." });
      if (!model) return res.status(400).json({ error: "Custom provider needs a model id." });
      text = await callOpenAICompat(base, key, model, maxTokens, prompt, img, provider);
    }
    if (!text || !text.trim()) return res.status(502).json({ error: "Provider returned an empty response — retry, or switch to a vision-capable model." });
    return res.status(200).json({ text });
  } catch (e) {
    return res.status(502).json({ error: String((e && e.message) || e).slice(0, 400) });
  }
};

async function callAnthropic(key, model, maxTokens, prompt, img) {
  const content = img
    ? [{ type: "image", source: { type: "base64", media_type: img.mime, data: img.data } }, { type: "text", text: prompt }]
    : prompt;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model, max_tokens: maxTokens, messages: [{ role: "user", content }] }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error("Anthropic: " + (d.error && d.error.message ? d.error.message : "HTTP " + r.status));
  return (d.content || []).filter(x => x.type === "text").map(x => x.text).join("");
}

// Google retires model IDs for new users over time (gemini-2.5-flash → "no
// longer available to new users", Aug 2026). Self-healing strategy: walk a
// model fallback chain, and for each model try the classic generateContent
// endpoint first, then the new Interactions API. Hard-stop only on key/
// permission errors so a bad key doesn't spray six requests.
const GEMINI_FALLBACKS = ["gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-2.5-flash"];

async function callGemini(key, model, maxTokens, prompt, img) {
  const chain = [model].concat(GEMINI_FALLBACKS.filter(m => m !== model));
  let lastErr = null;
  for (const m of chain) {
    for (const fn of [geminiGenerate, geminiInteract]) {
      try {
        const t = await fn(key, m, maxTokens, prompt, img);
        if (t && t.trim()) return t;
        lastErr = new Error("Gemini: empty response from " + m);
      } catch (e) {
        lastErr = e;
        const msg = String((e && e.message) || "");
        if (/api key|permission|unauthorized|forbidden/i.test(msg)) throw e;
      }
    }
  }
  throw lastErr || new Error("Gemini: all models failed");
}

async function geminiGenerate(key, model, maxTokens, prompt, img) {
  const parts = [];
  if (img) parts.push({ inline_data: { mime_type: img.mime, data: img.data } });
  parts.push({ text: prompt });
  const url = "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(key);
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { maxOutputTokens: maxTokens } }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error("Gemini: " + (d.error && d.error.message ? d.error.message : "HTTP " + r.status));
  const cand = d.candidates && d.candidates[0];
  return cand && cand.content && cand.content.parts ? cand.content.parts.map(p => p.text || "").join("") : "";
}

async function geminiInteract(key, model, maxTokens, prompt, img) {
  const input = [];
  if (img) input.push({ type: "image", mime_type: img.mime, data: img.data });
  input.push({ type: "text", text: prompt });
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta2/interactions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ model, input }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error("Gemini (interactions): " + (d.error && d.error.message ? d.error.message : "HTTP " + r.status));
  let out = "";
  for (const s of d.steps || []) {
    if (s.type === "model_output" && Array.isArray(s.content)) {
      out += s.content.map(c => c.text || "").join("");
    }
  }
  return out || String(d.output_text || "");
}

async function callOpenAICompat(base, key, model, maxTokens, prompt, img, provider) {
  const content = img
    ? [{ type: "image_url", image_url: { url: "data:" + img.mime + ";base64," + img.data } }, { type: "text", text: prompt }]
    : prompt;
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + key };
  if (provider === "openrouter") {
    headers["HTTP-Referer"] = "https://xsmc-evaluator.vercel.app";
    headers["X-Title"] = "XSMC AI Evaluator";
  }
  const body = { model, messages: [{ role: "user", content }], max_tokens: maxTokens };
  let r = await fetch(base + "/chat/completions", { method: "POST", headers, body: JSON.stringify(body) });
  let d = await r.json().catch(() => ({}));
  const em = d.error && (d.error.message || d.error);
  if (!r.ok && em && /max_tokens/.test(String(em)) && /max_completion_tokens/.test(String(em))) {
    // Newer OpenAI models want max_completion_tokens instead of max_tokens.
    delete body.max_tokens;
    body.max_completion_tokens = maxTokens;
    r = await fetch(base + "/chat/completions", { method: "POST", headers, body: JSON.stringify(body) });
    d = await r.json().catch(() => ({}));
  }
  if (!r.ok || d.error) {
    const label = provider === "openai" ? "OpenAI" : provider === "mimo" ? "Xiaomi MiMo" : provider === "openrouter" ? "OpenRouter" : "Provider";
    throw new Error(label + ": " + (d.error && d.error.message ? d.error.message : "HTTP " + r.status));
  }
  const msg = d.choices && d.choices[0] && d.choices[0].message;
  const c = msg && msg.content;
  if (Array.isArray(c)) return c.map(p => (typeof p === "string" ? p : p.text || "")).join("");
  return c || "";
}
