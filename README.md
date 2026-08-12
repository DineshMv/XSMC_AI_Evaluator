# XSMC AI Evaluator · V9.2 — Vercel App

A multi-timeframe, multi-screenshot trade evaluator for the **XSMC V9.2** TradingView indicator. Paste one or more chart screenshots (same ticker, different timeframes), the app reads each dashboard automatically, combines them top-down, and returns a plain-English trade decision. Every decision auto-saves to a Ledger (persisted in your browser, CSV export).

**Bring your own AI key — any ONE of these works:**

| Provider | Default model | Key looks like | Env var (optional server-side key) |
|---|---|---|---|
| Anthropic (Claude) | `claude-sonnet-4-6` | `sk-ant-…` | `ANTHROPIC_API_KEY` |
| OpenAI (GPT) | `gpt-4o` | `sk-…` | `OPENAI_API_KEY` |
| Google (Gemini) | `gemini-3.6-flash` | `AIza…` | `GEMINI_API_KEY` |
| Xiaomi MiMo | `mimo-v2.5-pro` | key from mimo.mi.com | `MIMO_API_KEY` |
| OpenRouter | `anthropic/claude-sonnet-4.5` | `sk-or-…` | `OPENROUTER_API_KEY` |
| Custom (OpenAI-compatible) | you choose | any | `CUSTOM_API_KEY` |

Notes: pick a **vision-capable** model (the app reads screenshots). Xiaomi MiMo uses its OpenAI-compatible endpoint `https://api.xiaomimimo.com/v1`. "Custom" accepts any OpenAI-compatible base URL (Groq, Together, DeepSeek, local LM Studio behind a tunnel, etc.).

## Deploy (2 minutes)

**Option A — Vercel dashboard:** push this folder to a GitHub repo → vercel.com → *Add New → Project* → import the repo → Deploy. No build settings needed (static + one serverless function).

**Option B — CLI:**
```bash
npm i -g vercel
cd xsmc-evaluator-vercel
vercel        # follow prompts; then `vercel --prod`
```

**Local dev:** `vercel dev` (the `/api/llm` proxy needs the Vercel runtime; plain file-open won't work).

## How keys are handled

- Paste your key in the app's **🔑 AI Provider** section. It is stored in *your browser's* localStorage and sent only to *your own* `/api/llm` function, which forwards the request to the provider. It is never logged or stored server-side.
- Alternatively set a provider env var in Vercel (table above) — then nobody needs to paste a key; the app detects this and marks the key field optional.
- The key field auto-detects the provider from the key prefix (`sk-ant-` → Anthropic, `AIza` → Gemini, `sk-or-` → OpenRouter, `sk-` → OpenAI).
- **TEST KEY** sends a tiny "reply OK" request so you can verify the key/model before pasting screenshots.

## Architecture

```
index.html      single-file React app (CDN React + Babel standalone, no build step)
api/llm.js      serverless proxy: routes one request shape to Anthropic /
                Gemini / any OpenAI-compatible API (OpenAI, MiMo, OpenRouter, custom)
vercel.json     60s function timeout (vision calls can be slow)
```

Robustness built in: 3 retries with backoff on 429/5xx, `max_tokens` → `max_completion_tokens` auto-fallback for newer OpenAI models, oversized screenshots auto-downscaled client-side to fit the 4.5 MB request limit, per-screen error isolation with re-read buttons.

Gemini self-healing: Google retires model IDs for new users over time (e.g. `gemini-2.5-flash`, Aug 2026). If your requested Gemini model is rejected, the proxy automatically walks a fallback chain (`gemini-3.6-flash` → `gemini-3.5-flash-lite` → `gemini-2.5-flash`) and tries both the classic `generateContent` endpoint and the new Interactions API before giving up. Saved settings with a retired `gemini-2.x` model are auto-migrated on load.

## Disclaimer

Decision support only — not financial advice. Verify levels on your own chart before trading.
