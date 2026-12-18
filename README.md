# Claim Companion

Prototype for the Paytm Build for India AI Hackathon (Theme 4: Insurance). Team Larping Posers.

**Paid a hospital or pharmacy bill? Claim Companion tells you what your insurance covers, and gets your claim ready.**

> All sample data is fictional: the insurer, policy, hospital, pharmacy and patient are invented. No real patient data is used or stored.

## What works today
1. **Payment trigger** (`trigger.py`): an opted-in healthcare payment (merchant category codes for doctors, hospitals, labs and pharmacies) creates an invitation. Nothing is opened until the user picks the patient.
2. **AI policy reading, checked by code** (`ai_policy.py`): the language model reads *any* policy wording and proposes each term the checks need (sum insured, room-rent cap, pre/post-hospitalisation days, claim deadline, KYC limit, required documents, non-payable items), each with an exact quote. Code then gives every term one of four states:
   - **Verified**: the quote is word for word in the policy, the value is in the quote, the clause is about this term, the value is plausible, and no other clause disagrees.
   - **Needs review**: the quote is real but the topic, an unusual value or a conflicting clause makes it doubtful. Shown to the user, not used.
   - **Rejected**: invented clause or misread number. Never used.
   - **Not found**: no clause for this term.
   Only verified terms reach the claim checks. The app shows each term's clause, PDF page and quote so anyone can check it. `policy.py` still splits clauses, runs BM25 retrieval for questions, and keeps a rule-based reader that understands only the first sample's wording; this reader is used when the AI switch is off.
3. **Document reading** (`documents.py`): digital PDFs via pdfplumber; photos and scans via Tesseract OCR. Classifies each document and extracts patient name, dates, totals and bill line items.
4. **Cross-document checks** (`checks.py`): name consistency, admission/discharge dates across bill and summary, bill arithmetic, room rent vs policy limit with proportionate-deduction estimate, non-payable consumables, post-discharge pharmacy bills inside the covered window, missing prescriptions, required documents, KYC threshold. Every finding has evidence and a clause reference.
5. **Claim readiness checklist: N of M checks passed**, with a secondary score out of 100 (not a prediction of approval), and a **claim packet PDF** (`packet.py`).
6. **Optional AI explanations** (`explain.py`): with `GROQ_API_KEY` set, an LLM rephrases only the retrieved clauses in English, Hindi or Kannada, citing clause numbers. Without a key it quotes the clause.

**The AI proposes, the rules verify.** The model reads the policy; every number it reports must be found, word for word, in the policy before it is used. All arithmetic (room-rent caps, deductions, dates) runs in Python.

### Why the AI is essential
`sample_data/policy/secure_care_plus_policy.pdf` says the same things as the first sample in different words ("1.5% of the Basic Cover for every day of stay", "lodged within 45 days"). With the **AI reads the policy** switch off, the rule-based reader finds no room-rent cap, deadline or pre/post days, so the app misses the room-rent overrun and the missing prescription and reports **82/100**. With the AI on it reads every term, finds both problems and reports **62/100**.

### Accuracy test
`python scripts/eval_ai_policy.py` is a stress test of the verifier on both sample policies. It feeds invented clauses, misread numbers, quotes from the wrong term and self-contradicting policies: **0 of 44 wrong values reach the checks, 12 of 12 correct values are accepted**. `python scripts/eval_ai_policy.py --live` runs the real model on both policies and scores each term against the answer key.

### Recorded runs (offline demo)
Each successful live reading is saved to `ai_cache/` (keyed by the policy text). Without a network or key, the app reuses the saved run and labels it "Recorded AI run". Only fictional sample policies are read, so the cache holds no personal data.

## Run
```bash
pip install -r requirements.txt        # plus Tesseract OCR installed on the system
python scripts/make_sample_data.py     # writes fictional sample documents
python -m pytest -q                    # 22 tests (no network needed)
streamlit run app.py
```

## Demo scenario
- "As first uploaded": discharge date mismatch, no prescription for post-discharge medicines, room rent above the limit, consumables on the bill. Claim readiness checklist: 8 of 12 checks passed (score 62/100).
- "After fixing": corrected discharge summary and the prescription added. Claim readiness checklist: 10 of 12 checks passed (score 92/100); the pharmacy bill (₹2,140) is flagged as potentially claimable under clause 3.4.

## Not built yet
Real Paytm or insurer integrations, family accounts, voice, and the rejection-letter decoder.

## AI setup
Copy `.env.example` to `.env` and add your Groq key (`GROQ_API_KEY=...`). The `.env` file is gitignored; never commit it. With a key, the AI reads policies live and rephrases answers in English, Hindi or Kannada.

## Demo video
`demo.mp4` (about 75 seconds): payment detection, patient choice, policy facts with clause citations, document reading including OCR on a photo, readiness 62 with two must-fix issues, then 92 after the corrected discharge summary and prescription are added, and the claim packet.
