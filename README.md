# Claim Companion

Prototype for the Paytm Build for India AI Hackathon (Theme 4: Insurance). Team Larping Posers.

**Paid a hospital or pharmacy bill? Claim Companion tells you what your insurance covers, and gets your claim ready.**

> All sample data is fictional: the insurer, policy, hospital, pharmacy and patient are invented. No real patient data is used or stored.

## What works today
1. **Payment trigger** (`trigger.py`): an opted-in healthcare payment (merchant category codes for doctors, hospitals, labs and pharmacies) creates an invitation. Nothing is opened until the user picks the patient.
2. **Policy understanding** (`policy.py`): splits the policy wording into numbered clauses, extracts the limits that matter (sum insured, room-rent cap, pre/post-hospitalisation days, required documents, non-payable items), each tied to its clause. BM25 retrieval answers questions with the source clause.
3. **Document reading** (`documents.py`): digital PDFs via pdfplumber; photos and scans via Tesseract OCR. Classifies each document and extracts patient name, dates, totals and bill line items.
4. **Cross-document checks** (`checks.py`): name consistency, admission/discharge dates across bill and summary, bill arithmetic, room rent vs policy limit with proportionate-deduction estimate, non-payable consumables, post-discharge pharmacy bills inside the covered window, missing prescriptions, required documents, KYC threshold. Every finding has evidence and a clause reference.
5. **Readiness score** (not an approval probability) and a **claim packet PDF** (`packet.py`).
6. **Optional AI explanations** (`explain.py`): with `GROQ_API_KEY` set, an LLM rephrases only the retrieved clauses in English, Hindi or Kannada, citing clause numbers. Without a key it quotes the clause.

Numbers and limits are never decided by the language model; they come from rules over the policy text.

## Run
```bash
pip install -r requirements.txt        # plus Tesseract OCR installed on the system
python scripts/make_sample_data.py     # writes fictional sample documents
python -m pytest -q                    # 8 tests
streamlit run app.py
```

## Demo scenario
- "As first uploaded": discharge date mismatch, no prescription for post-discharge medicines, room rent above the limit, consumables on the bill. Readiness 62/100.
- "After fixing": corrected discharge summary and the prescription added. Readiness 92/100; the pharmacy bill (₹2,140) is flagged as potentially claimable under clause 3.4.

## Not built yet
Real Paytm or insurer integrations, family accounts, voice, and the rejection-letter decoder.

## Optional: AI explanations
Copy `.env.example` to `.env` and add your Groq key (`GROQ_API_KEY=...`). The `.env` file is gitignored; never commit it.

## Demo video
`demo.mp4` (about 75 seconds): payment detection, patient choice, policy facts with clause citations, document reading including OCR on a photo, readiness 62 with two must-fix issues, then 92 after the corrected discharge summary and prescription are added, and the claim packet.
