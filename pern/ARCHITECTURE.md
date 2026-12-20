# Claim Companion: architecture

One rule runs through the whole system: **the AI proposes, code verifies.** The AI reads, explains and drafts. Code decides what is
true, does all the arithmetic, and refuses anything it cannot prove from the documents.

Concept for the Paytm Build for India hackathon (Theme 4: Insurance). Fictional sample data. Not an official Paytm product.

## 1. The system at a glance

```mermaid
flowchart TB
  subgraph Browser["Browser: React 19 + Vite"]
    direction LR
    UI["Screens: payment, policy, documents,<br/>checklist, packet, letter"]
    FILES["Files the user picked<br/>(kept in the browser only)"]
  end

  API["Express API<br/>security, access code, rate limit"]
  CLAIMS["claims.js: orchestrates one claim"]

  subgraph Engine["Engine: plain code"]
    direction LR
    PDF["pdf.js<br/>text + OCR"]
    POL["policy.js<br/>clauses + BM25"]
    DOC["documents.js<br/>pattern reader"]
    CHK["checks.js<br/>checks + arithmetic"]
    EXPO["exposure.js<br/>money at risk"]
  end

  subgraph AIlayer["AI layer: propose, then verify"]
    direction LR
    RED["redact.js<br/>mask names, IDs, phones"]
    AIP["aiPolicy.js"]
    AID["aiDocument.js"]
    LET["letters.js"]
    REQ["claimRequest.js"]
    EXP["explain.js<br/>Groq client, timeout,<br/>cooldown, daily cap"]
  end

  BUN["bundle.js: claim-ready PDF"]
  DB[("PostgreSQL<br/>claims (24 h), ai_runs")]
  GROQ(["Groq API<br/>masked text only"])

  UI -->|"JSON / multipart"| API
  FILES -->|"sent again only<br/>to build the PDF"| API
  API --> CLAIMS
  CLAIMS --> Engine
  CLAIMS --> AIlayer
  CLAIMS --> BUN
  RED --> EXP
  EXP --> GROQ
  CLAIMS --> DB
  AIlayer -->|"saved masked answers"| DB
```

| Layer | Technology | Why |
|---|---|---|
| Client | React 19, Vite, plain CSS | Phone-first like a payments app, with a desktop layout for presenting |
| API | Express 5, multer (memory storage) | Uploads are never written to disk |
| Documents | pdfjs-dist, `@napi-rs/canvas`, Tesseract CLI | Digital PDFs read as text; photos and scans go through OCR |
| AI | Groq, `openai/gpt-oss-120b` | Fast and cheap; the key is server-side only |
| Data | PostgreSQL | `claims` (JSON result, deleted after 24 h) and `ai_runs` (masked answers) |
| Output | pdfkit, pdf-lib | The review packet, and the claim-ready PDF that merges the user's documents |
| Hosting | Docker on Render, free Postgres | `render.yaml` and `pern/Dockerfile` |

## 2. One claim, end to end

```mermaid
sequenceDiagram
  actor U as User
  participant W as Browser
  participant S as Server
  participant G as Groq (AI)
  participant D as PostgreSQL

  U->>W: pays a hospital bill
  W->>W: payment trigger by merchant category (opt-in)
  U->>W: picks patient, policy PDF, documents
  W->>S: POST /api/claims (policy + documents)
  S->>S: extract text (PDF) or OCR (photo), parse clauses
  S->>S: mask names, IDs, phones
  S->>G: masked policy text, masked document text
  G-->>S: JSON answers with quotes
  S->>S: VERIFY: quote in text? value in quote? arithmetic ok?
  S->>D: save the masked answer (never the raw text)
  S->>S: run the checks on VERIFIED values only
  S->>D: store the result (24 h)
  S-->>W: score, findings, money at risk
  U->>W: opens the insurer's letter / send your claim
  W->>S: POST /claims/:id/letter, /request, /bundle
  S-->>W: decoded letter, request draft, claim-ready PDF
```

## 3. How the AI is kept honest

```mermaid
flowchart TD
  T["Raw text of a document"] --> M["Mask names, IDs, phones, policy numbers"]
  M --> P["AI proposes JSON:<br/>value + exact quote"]
  P --> V1{"Is the quote really<br/>in the document?"}
  V1 -- no --> R1["REJECTED (invented)"]
  V1 -- yes --> V2{"Is the value in<br/>the quote?"}
  V2 -- no --> R2["REJECTED (misread)"]
  V2 -- yes --> V3{"Plausible and<br/>arithmetic adds up?"}
  V3 -- no --> NR["NEEDS REVIEW<br/>shown, not used"]
  V3 -- yes --> OK["VERIFIED<br/>used in the checks"]
  OK --> C["Checks and arithmetic<br/>always in code, never the AI"]
```

Each reading lands in one of four states: **verified**, **needs review**, **rejected**, **not found**. Only verified values reach the checks.

The same pattern is reused for every AI feature:

| Feature | The AI does | Code verifies |
|---|---|---|
| Policy reading | Finds sum insured, room-rent limit, waiting days, non-payable list | Each value's quote is in the policy and the value is in the quote |
| Document reading | Reads dates, items, totals from any bill layout | Quote in the document, value in the quote, line items add up |
| Ask your policy | Answers in English, Hindi or Kannada from retrieved clauses | Clauses come from the policy; cites clause numbers; never decides coverage |
| Insurer's letter | Finds each deduction, matches it to a clause, explains, drafts a reply | Quote in the letter, amount in the quote, clause quote inside the clause; any other amount or date makes code write the text; room rent recomputed by the simulator |
| Claim request | Drafts the cover letter | Only amounts and dates from the verified facts, no blanks, patient and policy number present |

Privacy controls around every call: names, policy numbers, IDs and phones are masked before anything leaves the server and restored
after. The saved answer is masked a second time. Uploaded files' answers live in memory for 15 minutes and never reach the database.

## 4. The checks (all code)

`checks.js` compares the documents with each other and with the policy: patient name, patient insured, admission and discharge dates,
bill total adds up, room rent against the policy limit, non-payable items on the bill, pharmacy bill claimable (post-discharge window),
prescription present, required documents present, ID proof needed. Each finding has a severity (blocker, warning, info, ok), the evidence,
the clause and the fix. The readiness score is arithmetic over those severities. It is not a prediction of approval.

`exposure.js` turns the findings into money: the room-rent deduction (excess over the limit, plus the proportionate reduction of other
charges when the clause says so), non-payable lines, and the claim window. When the clause is unclear it gives a range, never a guess.

## 5. Data and retention

| Table | Holds | Lifetime |
|---|---|---|
| `claims` | The result (findings, scores, document summaries without raw text) and the policy's clauses | 24 hours, then purged |
| `ai_runs` | Masked AI answers keyed by a hash of the text; `recorded` rows come from the repository's fixtures | Until replaced |

The server stores no uploaded file. The "Send your claim" step has the browser send the files again, merges them in memory and returns the PDF.
"Delete my data" removes every claim the visitor made.

## 6. Reliability

- **Recorded runs.** AI answers for the sample files are saved in `fixtures/` and restored at start, so the demo works with no model, no key and no network.
- **Model protection.** A 10 second timeout, one retry for short rate limits, a 60 second cooldown after a real failure, at most two readings at once, and an optional daily cap on calls.
- **Fallbacks.** If the model fails, the pattern reader or a code-written text is used, and the screen says so.
- **Tests.** About 530 server tests and 36 client tests, all offline (a fake model). Golden fixtures recorded from the original Python engine are compared word for word.

## 7. Deployment

```mermaid
flowchart LR
  GH["GitHub<br/>pern-main"] -->|"Blueprint (render.yaml)"| R["Render web service<br/>Docker: Node 24 + Tesseract"]
  R --- PG[("Render Postgres")]
  R -->|"masked text"| GQ(["Groq"])
  V["Visitor"] -->|"https"| R
```

A public deployment adds: an optional access code, a per-visitor request limit, a daily cap on live AI calls, a host allow-list, and a
banner saying the data is fictional. A local run (`npm start`) answers on this computer only.

## 8. Where things live

| Path | What |
|---|---|
| `pern/client/src/screens`, `components` | The screens and their parts |
| `pern/server/src/app.js`, `claims.js` | The API and the orchestration of one claim |
| `pern/server/src/engine/` | PDF and OCR, clauses, pattern reader, checks, redaction, the AI readers, the packet |
| `pern/server/src/letters.js`, `claimRequest.js`, `bundle.js`, `exposure.js`, `network.js` | The features built on top |
| `pern/server/src/deploy.js`, `security.js` | Access code, limits, host and origin checks |
| `pern/fixtures/` | Golden fixtures and recorded AI runs |
| `sample_data/` | Fictional policies, bills, the insurer's letter and the network list |

## 9. Honest limits

Concept only. No real Paytm or insurer integration, so the user sends the claim. The hospital network list is fictional. No real
documents have been tested. The score is arithmetic over checks, not a prediction of approval. The ~8% repudiation figure used in the
pitch comes from press reports and must be checked against the IRDAI report before it is said on stage.
