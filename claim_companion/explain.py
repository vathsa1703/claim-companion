"""Plain-language explanations. Uses an LLM (Groq) only to rephrase retrieved clause
text, and only when GROQ_API_KEY is set; otherwise falls back to quoting the clause.
The LLM never decides coverage and is told to answer only from the given clauses."""
from __future__ import annotations
import json
import os
import urllib.request
from pathlib import Path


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


def _chat(messages, max_tokens=300):
    body = {"model": MODEL, "temperature": 0.1, "max_tokens": max_tokens, "messages": messages}
    req = urllib.request.Request("https://api.groq.com/openai/v1/chat/completions",
                                 data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {os.environ['GROQ_API_KEY']}",
                                          "Content-Type": "application/json",
                                          # Groq's Cloudflare blocks the default Python-urllib UA (error 1010)
                                          "User-Agent": "claim-companion/1.0"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)["choices"][0]["message"]["content"].strip()


def extract_fields(text: str) -> dict:
    """LLM fallback for messy OCR text when the rules find nothing. Returns only
    patient name and dates as strings; every numeric check still runs in Python."""
    if not available():
        return {}
    prompt = ("From this medical document text, return JSON with keys patient_name, date (dd/mm/yyyy), "
              "admission_date, discharge_date. Use null when absent. Do not guess.\n\n" + text[:3000])
    try:
        out = _chat([{"role": "user", "content": prompt}], 200)
        out = out[out.find("{"): out.rfind("}") + 1]
        return {k: v for k, v in json.loads(out).items() if v}
    except Exception:
        return {}


def answer(question: str, clauses: list, language: str = "English") -> tuple[str, bool]:
    """Return (text, used_llm)."""
    context = "\n".join(f"[{c.cid}] {c.text}" for c in clauses)
    if not clauses:
        return "Your policy wording does not seem to cover this. Please check with the insurer.", False
    if not available():
        top = clauses[0]
        return f"From clause [{top.cid}]: {top.text}", False
    messages = [{"role": "system", "content": SYSTEM},
                {"role": "user", "content": f"Clauses:\n{context}\n\nQuestion: {question}\n"
                                            f"Answer in {LANG.get(language, 'English')}."}]
    try:
        return _chat(messages), True
    except Exception as e:  # network or key problem: fall back, never crash the demo
        top = clauses[0]
        return f"(AI explanation unavailable: {type(e).__name__}) From clause [{top.cid}]: {top.text}", False
