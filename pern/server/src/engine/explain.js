/**
 * Plain-language explanations. The model (Groq) only rephrases retrieved clause text, and only when GROQ_API_KEY is
 * set; otherwise the clause itself is quoted. It never decides coverage and is told to answer only from the clauses.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { Redactor } from "./redact.js";

const ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_MODEL = "openai/gpt-oss-120b";
const TIMEOUT_MS = 10_000;     // a live demo cannot wait long for a model
const RETRIES = 1;             // per-minute rate limit: wait as long as the server asks, once,
const MAX_WAIT = 5;            // and only if it asks for 5 seconds or less; a longer wait means the daily limit
const COOLDOWN_MS = 60_000;    // after a real failure, do not try the model again for a minute: the next screen must not wait again
const LANGUAGES = ["English", "Hindi", "Kannada"];

const SYSTEM = "You explain health insurance policy clauses to ordinary people in India. " +
  "Answer ONLY from the clauses provided. Cite clause numbers like [3.4]. " +
  "If the clauses do not answer the question, say so. Never promise a claim will be approved. " +
  "Keep it under 80 words.";

class HTTPError extends Error {
  name = "HTTPError";
  constructor(status) {
    super(`the model service answered HTTP ${status}`);
    this.status = status;
  }
}

export const available = () => Boolean(process.env.GROQ_API_KEY);

/** Seconds to wait, from the retry-after header (5 when it is missing or not a number). */
function retryAfter(response) {
  const header = response.headers.get("retry-after")?.trim();
  return header && !Number.isNaN(Number(header)) ? Math.max(0, Number(header)) + 0.5 : 5;
}

// After a timeout, a network error, or a rate limit / server error that did not clear, the model is skipped for a minute.
let coolUntil = 0;
let clock = () => Date.now();
export const cooldown = { reset: () => { coolUntil = 0; }, useClock: (fn) => { clock = fn; } };

/** Send messages exactly as given: the caller masks them first. Throws on any failure. */
export async function groqChat(messages, maxTokens = 300) {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error("GROQ_API_KEY is not set");
  const request = {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "User-Agent": "claim-companion/1.0",   // Groq's Cloudflare blocks some default user agents (error 1010)
    },
    body: JSON.stringify({ model: process.env.GROQ_MODEL || DEFAULT_MODEL, temperature: 0.1, max_tokens: maxTokens, messages }),
  };
  if (clock() < coolUntil) throw new Error("the model service is paused for a minute after a failure");
  const fail = (error) => { coolUntil = clock() + COOLDOWN_MS; throw error; };
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(ENDPOINT, { ...request, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      fail(error);   // timeout or network
    }
    if (response.ok) { coolUntil = 0; return (await response.json()).choices[0].message.content.trim(); }
    await response.body?.cancel();
    const wait = retryAfter(response);
    if (response.status !== 429 || attempt === RETRIES || wait > MAX_WAIT) {
      const error = new HTTPError(response.status);
      if (response.status === 429 || response.status >= 500) fail(error);
      throw error;   // 401, 403, 404...: a wrong key or model will not fix itself, but it is not an outage
    }
    await sleep(wait * 1000);
  }
}

/**
 * Answer a question from the retrieved clauses (best first). Names, policy numbers and IDs are masked before anything
 * leaves the machine and put back in the answer.
 * @param {{question: string, clauses: import("./policy.js").Clause[], language?: string, names?: string[], useAi?: boolean}} options
 * @returns {Promise<{text: string, used_ai: boolean}>}
 */
export async function answer({ question, clauses, language = "English", names = [], useAi = true }) {
  if (!clauses.length) {
    return { text: "Your policy wording does not seem to cover this. Please check with the insurer.", used_ai: false };
  }
  const quoted = `From clause [${clauses[0].cid}]: ${clauses[0].text}`;
  if (!useAi || !available()) return { text: quoted, used_ai: false };   // AI switched off: nothing is sent

  const context = clauses.map((c) => `[${c.cid}] ${c.text}`).join("\n");
  const redactor = Redactor.fromText(`${context}\n${question}`, names);
  const prompt = `Clauses:\n${context}\n\nQuestion: ${question}\nAnswer in ${LANGUAGES.includes(language) ? language : "English"}.`;
  try {
    const reply = await groqChat([{ role: "system", content: redactor.redact(SYSTEM) }, { role: "user", content: redactor.redact(prompt) }]);
    return { text: redactor.restore(reply), used_ai: true };
  } catch (e) {   // network or key problem: fall back, never crash
    return { text: `(AI explanation unavailable: ${e.name}) ${quoted}`, used_ai: false };
  }
}
