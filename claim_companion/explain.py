"""Plain-language explanations. Uses an LLM (Groq) only to rephrase retrieved clause
text, and only when GROQ_API_KEY is set; otherwise falls back to quoting the clause.
The LLM never decides coverage and is told to answer only from the given clauses."""
from __future__ import annotations
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

from .redact import Redactor


def _load_env():
    """Read GROQ_API_KEY from a local .env file (gitignored) if present."""
    env = Path(__file__).resolve().parents[1] / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"'))


_load_env()

MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
LANG = {"English": "English", "Hindi": "Hindi", "Kannada": "Kannada"}

SYSTEM = ("You explain health insurance policy clauses to ordinary people in India. "
          "Answer ONLY from the clauses provided. Cite clause numbers like [3.4]. "
          "If the clauses do not answer the question, say so. Never promise a claim will be approved. "
          "Keep it under 80 words.")


def available() -> bool:
    return bool(os.getenv("GROQ_API_KEY"))


RETRIES, MAX_WAIT = 4, 20   # per-minute rate limit: wait as long as the server asks, up to 20 s each time


def _retry_after(e) -> float:
    try:
        return float(e.headers.get("retry-after")) + 0.5
    except (AttributeError, TypeError, ValueError):
        return 5.0


def _chat(messages, max_tokens=300):
    body = {"model": MODEL, "temperature": 0.1, "max_tokens": max_tokens, "messages": messages}
    req = urllib.request.Request("https://api.groq.com/openai/v1/chat/completions",
                                 data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {os.environ['GROQ_API_KEY']}",
                                          "Content-Type": "application/json",
                                          # Groq's Cloudflare blocks the default Python-urllib UA (error 1010)
                                          "User-Agent": "claim-companion/1.0"})
    for attempt in range(RETRIES + 1):
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.load(r)["choices"][0]["message"]["content"].strip()
        except urllib.error.HTTPError as e:
            wait = _retry_after(e)
            if e.code != 429 or attempt == RETRIES or wait > MAX_WAIT:   # a long wait means the daily limit: give up now
                raise
            time.sleep(wait)


def chat_safe(messages, redactor, max_tokens=300) -> str:
    """Like _chat, but personal details are replaced by placeholders on the way out and put
    back in the answer. Use this for anything that carries names, policy numbers or IDs."""
    safe = [{**m, "content": redactor.redact(m["content"])} for m in messages]
    return redactor.restore(_chat(safe, max_tokens))


def extract_fields(text: str, names=()) -> dict:
    """LLM fallback for messy OCR text when the rules find nothing. Returns only
    patient name and dates as strings; every numeric check still runs in Python."""
    if not available():
        return {}
    prompt = ("From this medical document text, return JSON with keys patient_name, date (dd/mm/yyyy), "
              "admission_date, discharge_date. Use null when absent. Do not guess.\n\n" + text[:3000])
    try:
        # The patient name must come back, so only the labelled names are masked and then restored.
        out = chat_safe([{"role": "user", "content": prompt}], Redactor.from_text(text[:3000], names=names), 200)
        out = out[out.find("{"): out.rfind("}") + 1]
        return {k: v for k, v in json.loads(out).items() if v}
    except Exception:
        return {}


def answer(question: str, clauses: list, language: str = "English", names=(), use_ai: bool = True) -> tuple[str, bool]:
    """Return (text, used_llm). Names, policy numbers and IDs are masked before anything leaves the machine."""
    context = "\n".join(f"[{c.cid}] {c.text}" for c in clauses)
    if not clauses:
        return "Your policy wording does not seem to cover this. Please check with the insurer.", False
    if not use_ai or not available():      # AI switched off: nothing is sent
        top = clauses[0]
        return f"From clause [{top.cid}]: {top.text}", False
    messages = [{"role": "system", "content": SYSTEM},
                {"role": "user", "content": f"Clauses:\n{context}\n\nQuestion: {question}\n"
                                            f"Answer in {LANG.get(language, 'English')}."}]
    try:
        return chat_safe(messages, Redactor.from_text(context + "\n" + question, names=names)), True
    except Exception as e:  # network or key problem: fall back, never crash the demo
        top = clauses[0]
        return f"(AI explanation unavailable: {type(e).__name__}) From clause [{top.cid}]: {top.text}", False
