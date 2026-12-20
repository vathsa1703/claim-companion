# Claim Companion

Prototype for the Paytm Build for India AI Hackathon (Theme 4: Insurance). Team Larping Posers.

**Paid a hospital or pharmacy bill? Claim Companion tells you what your insurance covers, and gets your claim ready.**

> All sample data is fictional: the insurers, policies, hospitals, pharmacies and patients are invented. No real patient data is used.

## Start here
The app that is demoed is the **PERN app in [`pern/`](pern/)**: PostgreSQL, Express, React and Node.

- **Live demo:** https://claim-companion.onrender.com (free hosting: the first load can take about a minute)
- **Run it locally:** `cd pern && npm run setup && npm start`, then open http://127.0.0.1:4000. Details in [pern/README.md](pern/README.md).
- **How it is built:** [pern/ARCHITECTURE.md](pern/ARCHITECTURE.md)
- **Measured accuracy:** [pern/EVAL.md](pern/EVAL.md)

### What the app does
1. **Starts at the payment.** A hospital or pharmacy payment invites the user to check their cover. Payments are simulated.
2. **AI reads the policy and the bills**, in any wording or layout, including photographed bills. Code checks every value against the original text before it is used.
3. **Claim checklist.** Shows which checks pass, what the insurer may query, and the money that could be deducted, with the policy clause for each.
4. **Send your claim.** A filing checklist, an AI-drafted request letter built from verified facts, and one claim-ready PDF with every document attached.
5. **Insurer's letter, decoded.** Reads a settlement letter, matches each deduction to a policy clause, explains it in English, Hindi or Kannada, and drafts a reply.

### Rules alone are not enough
On 60 generated test policies with different wording and layouts (8 terms each):

| Reader | Policies | Terms read correctly | Wrong values used |
|---|---|---|---|
| Rules only | 60 | 27.9% | 5 |
| AI alone, unchecked | 30 | 99.6% | 1 |
| AI + code verifier (the product) | 30 | 98.3% | 0 |

The verifier was also given 966 planted wrong answers and let none through. These are fictional, template-written policies, not real insurer documents; the AI ran on 30 of the 60 because of the free model plan's daily limit. Rebuild the report with `npm run eval` in `pern/server`.

### Stack
React 19 and Vite, Node and Express 5, PostgreSQL, the Groq API (`openai/gpt-oss-120b`), pdf.js and Tesseract OCR for reading, PDFKit and pdf-lib for the claim PDF, Docker on Render. 532 server tests and 36 client tests, none of which call the model.

---

# The Python reference engine
The rest of this page describes the first version, a Python and Streamlit app in this folder. The PERN app was ported from it and tested against its answers. The letter decoder, the claim-ready PDF and the money-at-risk features exist only in the PERN app.

## What works today
1. **Payment trigger** (`trigger.py`): an opted-in healthcare payment (merchant category codes for doctors, hospitals, labs and pharmacies) creates an invitation. The payments are simulated. Nothing is opened until the user picks the patient.
2. **AI policy reading, checked by code** (`ai_policy.py`): the model reads policies in different wordings and proposes each term the checks need: sum insured, room-rent cap, pre/post-hospitalisation days, claim deadline, KYC limit, required documents, non-payable items.
3. **Long policies**: for a policy over about 14,000 characters, the app sends the schedule header and the clauses most relevant to each term, and warns if a relevant clause did not fit. Quotes are always checked against the full policy.
4. **AI document reading, checked by code** (`ai_document.py`): reads bills, summaries, receipts and prescriptions in different layouts, from digital PDFs or photos (Tesseract OCR). A pattern reader (`documents.py`) fills fields the AI has no verified value for.
5. **Cross-document checks** (`checks.py`): patient name (initials and small spelling differences are a warning, a different name is a blocker), admission/discharge dates, bill arithmetic, room rent against the policy limit, non-payable items, post-discharge pharmacy bills, missing prescriptions and documents, KYC. Findings show their evidence and, where one applies, the policy clause.
6. **Claim readiness checklist: N of M checks passed**, with a secondary score out of 100, and a **claim packet PDF** (`packet.py`). It is not a prediction of approval. The score's weights are our own judgement and are not fitted to real claims.
7. **Plain-language answers** (`explain.py`) in English, Hindi or Kannada, based on the retrieved clauses. Without a key, the app quotes the clause.

## The AI proposes, the code verifies
The same pattern covers policies and documents. The model must give an exact quote for every value, and code puts each one in one of four states:

| State | Policy term | Document field | Used in checks? |
|---|---|---|---|
| **Verified** | The quote is in the policy, the number is in the quote, the topic matches, the value is plausible and no clause conflicts | The quote is in the document, the amount, date or name is in the quote, and the line items add up to the total | Yes |
| **Needs review** | The quote is real, but the topic, an unusual value or a conflicting clause makes it doubtful | The items do not add up, the dates may be swapped, or the document type does not fit its words | No* |
| **Rejected** | Invented clause or misread number | Invented line, wrong amount, or a line counted twice | No |
| **Not found** | The AI found no clause | The AI found no value | No |

\* One exception: a bill total that is really printed on the bill, but does not match its items, is passed to the arithmetic check so the user is told.

For photos, a quote may differ slightly from the OCR text, but every number in it must be in the document. All arithmetic (totals, discounts, room-rent caps, deductions, date windows) runs in Python.

### Why the AI is essential
`secure_care_plus_policy.pdf` says the same things as the first sample in different words ("1.5% of the Basic Cover for every day of stay"). On the "As first uploaded" claim:

| AI reading | Checks that could run | Score | What it misses |
|---|---|---|---|
| On | 12 (8 passed) | 62 | |
| Off | 7 (5 passed) | 82 | The room-rent overrun and the missing prescription |

The higher score with AI off is the problem: it looks better because the app could not read the terms.

## Accuracy
Both scripts run offline. Add `--live` to ask the real model.

**Policies**, `python scripts/eval_ai_policy.py`: a stress test that feeds the verifier invented clauses, misread numbers, quotes about another term and contradicting clauses.

| | Result |
|---|---|
| Wrong values that reach the checks | 0 of 44 |
| Correct values accepted | 12 of 12 |
| Live model on both sample policies | 12 of 12 correct |

**Documents**, `python scripts/eval_documents.py`: two bills in other layouts and one blurred, tilted photo (`sample_data/realistic/`), using the AI runs saved in `ai_cache/`.

| 21 fields | Correct | Missing | Wrong |
|---|---|---|---|
| Pattern reader alone | 1 | 19 | 1 |
| AI + verification | 20 | 1 | 0 |

The miss is the date on the photo. In the stress test on these documents, 0 of 30 wrong values were used and 21 of 21 correct values were accepted.

**Limits of these numbers.** The set is small and fictional, and we made it ourselves. Early runs on it showed that discounts were mishandled and that an "IPD Bill" could go unrecognised; we fixed both, so it is not an unseen test set. The model's answers also vary a little between runs: it read the photo's date in earlier runs.

## Privacy
Before any text goes to the model, `redact.py` replaces the patient's and insured persons' names, policy numbers, phone numbers, email addresses and ID-like numbers with placeholders such as `[NAME_1]`. The originals are put back on this machine before verification, so quotes still match.

- **Still sent:** amounts, dates, diagnoses, medicines, and hospital and doctor names. A name the app does not recognise, such as one garbled by OCR, can get through.
- **Saved on this machine:** the model's masked answer, in `ai_cache/`, so the same file is not sent twice. It can include medical details. This folder is in git because it holds the sample runs for the offline demo, so do not commit it after trying real documents.
- **AI reading off:** nothing is sent.

## Run
```bash
pip install -r requirements.txt        # plus Tesseract OCR installed on the system
python -m pytest -q                    # 116 tests (no network needed)
streamlit run app.py
```
The sample documents are included. `python scripts/make_sample_data.py` regenerates them all; add `--realistic` to regenerate only `sample_data/realistic/`.

**AI setup:** copy `.env.example` to `.env` in this folder and add your Groq key (`GROQ_API_KEY=...`). `.env` is gitignored; never commit it. The default model is `openai/gpt-oss-120b`; set `GROQ_MODEL` to change it.

**Offline demo:** saved AI runs for the sample policies and documents are in `ai_cache/`. Without a network or key the app uses them and labels them "Recorded AI run". Saved document runs are used even when a key is set, so repeat readings do not use up the rate limit.

## Demo scenario
- "As first uploaded": discharge date mismatch, no prescription for post-discharge medicines, room rent above the limit, consumables on the bill. 8 of 12 checks passed (score 62/100).
- "After fixing": corrected discharge summary and the prescription added. 10 of 12 checks passed (score 92/100). The pharmacy bill (₹2,140) is flagged as potentially claimable under clause 3.4.

## Not built yet
Real Paytm or insurer integrations, family accounts and voice. The model does not learn from use yet; that is on the roadmap.
