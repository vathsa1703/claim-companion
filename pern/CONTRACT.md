# PERN version: structure and contract

PostgreSQL + Express + React + Node, plain JavaScript (ES modules, JSDoc where it helps). The Python app one folder up is the
reference: `fixtures/` records what it does, and the JavaScript engine must match it.

**Rule of the product: the AI proposes, the code verifies.** No model output reaches a check unless code has verified it.

```
pern/
  fixtures/              golden files written by generate.py (never edit by hand)
  server/src/
    engine/              pure logic, no Express, no SQL
      python.js          comma(), g(), ratio() (done; use these)
      pdf.js             extractPdf(buffer) -> Promise<string[]> page texts       [B]
      policy.js          parseClauses, extractFacts, PolicyIndex, roomRentLimit   [A]
      redact.js          class Redactor                                           [A]
      aiPolicy.js        selectText, verify, finish, readPolicy                   [A]
      explain.js         groqChat, available, answer                              [A]
      documents.js       parseDocument, parseRoomLine, classify, DOC_TYPES        [B]
      aiDocument.js      verifyDocument, readDocument                             [B]
      checks.js          nameMatch, runChecks, readiness, checklist, checklistText[B]
      trigger.js         SAMPLE_PAYMENTS, detect                                  [B]
      packet.js          buildPacket(...) -> Promise<Buffer>                      [B]
    db/                  pool, migrations, repositories                           [C]
    claims.js            runs one claim through the engine                        [C]
    app.js, index.js     createApp({...}) and the listener                        [C]
  server/scripts/        db.js (local Postgres), migrate.js, seed.js              [C]
  client/src/            React (Vite)                                             [D]
```

## Data shapes
Keys stay snake_case exactly as in the fixtures (`room_line`, `sum_insured`, `doc_type`...), in the engine, the API and the client.
Functions are camelCase. Python `None` is `null`, tuples are arrays, dates are `"YYYY-MM-DD"` strings.

- **Clause** `{cid, section, text}`
- **PolicyFacts** `{sum_insured, room_rent_pct, pre_days, post_days, submit_within_days, kyc_above, required_docs[], non_payable[], insured_persons[], policy_number, cite{}}`.
  `roomRentLimit(facts)` is computed, not stored.
- **Policy report row** `{field, status, value, quote, reason, cite, page, truncated}`; **document evidence row** `{field, status, quote, reason, value, used}`.
  `status` is `verified | needs_review | rejected | not_found`.
- **Document** `{name, text, source: "pdf"|"ocr", doc_type, patient, dates{admission,discharge,date}, total, items[[description, amount]], readable, room_line, evidence[], ai_mode: "ai"|"ai-cached"|"rules"}`
- **Finding** `{severity: "blocker"|"warning"|"info"|"ok", title, detail, evidence, clause, fix, amount}`

## Engine signatures
```js
parseClauses(text); extractFacts(text, clauses); new PolicyIndex(clauses).search(query, k = 3) // -> [[clause, score]]
Redactor.fromText(text, names = [], policyNumbers = []); r.redact(text); r.restore(text); r.restoreObj(value); r.map
selectText(text, clauses, limit = 14000)            // -> [shown, truncated]
finish(data, text, clauses, pages, rules, truncated = false)   // -> [facts, report]   (Python _finish)
await readPolicy({ text, clauses, pages, chat, cache, useAi = true, extraNames = [] })   // -> { facts, report, mode }
await parseDocument(name, buffer)                   // -> Document (pattern reader only)
verifyDocument(data, text, source = "pdf")          // -> [fields, rows]
await readDocument(doc, { chat, cache, useAi = true, names = [], fresh = false })        // -> Document
nameMatch(a, b); runChecks(docs, facts, patient); readiness(findings); checklist(findings); checklistText(findings)
detect(payment, optedIn)
await buildPacket({ patient, facts, docs, findings, score })   // -> Buffer
await groqChat(messages, maxTokens); available()
await answer({ question, clauses, language, names, useAi })    // -> { text, used_ai }
```
- `chat` is `async (prompt) => string`, or `null` when there is no model. Policies use 1500 max tokens, documents 1800.
- `cache` is `{ async get(key) -> object|null, async set(key, kind, answer) }`, `kind` is `"policy"` or `"document"`. It holds only the MASKED answer.
  Keys: `policyCacheKey(text)` (exported by aiPolicy.js) and `documentCacheKey(text)` (exported by aiDocument.js).
  As in Python, policies ask the model first and fall back to the cache; documents use the cache first unless `fresh`.
- Every text sent to the model goes through the Redactor first. `useAi: false` sends nothing.

## HTTP API (JSON unless noted)
| Method, path | Request | Response |
|---|---|---|
| `GET /api/health` | | `{ok: true, db: true, ai_live: boolean}` |
| `GET /api/options` | | `{patients: string[], policies: [{id, label}], scenarios: [{id, label}], ai_live}` |
| `GET /api/payments?opt_in=true` | | `[{id, merchant, mcc, amount, date, message: string\|null}]`, `message` set when it is a healthcare payment and opted in |
| `POST /api/policies/read` | multipart: `patient`, `policy_id` or file `policy`, `use_ai` | **PolicyResult** |
| `POST /api/claims` | multipart: `patient`, `policy_id` or file `policy`, `scenario` or files `documents` (up to 12), `use_ai` | **Claim** (201) |
| `GET /api/claims/:id` | | **Claim** |
| `DELETE /api/claims/:id` | | 204 |
| `GET /api/claims/:id/packet.pdf` | | PDF download |
| `POST /api/ask` | `{claim_id, question, language: "English"\|"Hindi"\|"Kannada", use_ai}` | `{text, used_ai, clauses: Clause[]}` |

Errors: `{error: "plain sentence for the user"}` with 400, 404, 413 or 500. Never a stack trace.
`policy_id`: `health_shield` ("Health Shield (sample)"), `secure_care_plus` ("Secure Care Plus (sample, different wording)").
`scenario`: `with_issues` ("As first uploaded"), `fixed` ("After fixing"), `realistic` ("Other bill layouts").
Patients: Ramesh Kumar, Lakshmi Kumar, Someone else.

**PolicyResult** `{policy_name, mode: "ai"|"ai-cached"|"rules", truncated, facts, room_rent_limit, report[], clause_count, page_count}`

**Claim** `{id, created_at, expires_at, patient, scenario: string|null, use_ai, policy: PolicyResult, documents: [Document without text], findings[], score, checklist: {passed, total}, eligible_amount, unread_documents: string[], compare: {score, passed, total}|null}`
- `eligible_amount`: sum of `amount` of findings titled "Pharmacy bill may be claimable".
- `unread_documents`: readable documents with no AI evidence although `use_ai` is true.
- `compare`: only for scenario `fixed`: the same numbers for `with_issues`, so the UI can show 62 -> 92.

## Privacy rules
- Uploaded files and document text are never written to disk or the database (a temp file for Tesseract is deleted at once).
- A claim result is stored so the packet and questions work; it expires after 24 hours and can be deleted.
- `ai_runs` stores only masked answers, keyed by a hash. Nothing personal is logged. The server listens on 127.0.0.1 only.

## Numbers that must hold
Health Shield: `with_issues` 62 (8/12), `fixed` 92 (10/12). Secure Care Plus: `with_issues` 62 with AI, 82 (5/7) without; `fixed` 92 with AI, 97 without.

## Local environment (Windows, no admin rights)
- Postgres 18 from Scoop. The project runs its own cluster in `pern/.pgdata` on port **5433**, database `claim_companion`. Never touch any other cluster.
  `DATABASE_URL` overrides the default `postgres://claim@127.0.0.1:5433/claim_companion`.
- API on port 4000, Vite on 5173 (proxying `/api`). Port 8501 is the running Python app: leave it alone.
- Tesseract: `%USERPROFILE%\scoop\shims` must be on PATH and `TESSDATA_PREFIX=%USERPROFILE%\scoop\apps\tesseract-languages\current`. The server finds these itself if unset.
- The Groq key is in `claim-companion/.env`, loaded with `node --env-file-if-exists`. Never read, print or log it. It allows only 100 requests a day: **tests never call the model.**
- Dependencies are already installed. Do not run npm install or git commands; say in your report if you need a package.

## Money at risk (added for the finale)

A claim now also carries `exposure`, `network` and `stakes` (none of them changes `score` or `checklist`).

- `exposure` is the claim leak detector: `items[]` (`kind` room_rent | non_payable | window, `low`, `high`, `uncertain`, `steps[]` with
  label/formula/amount, `evidence {document, line}`, `clause`, `clause_text`), `not_valued[]` (problems with no rupee value, such as a
  missing document), `total_low`, `total_high`. A number appears only if it is printed on a document or follows from a verified policy term.
  Lines already counted as non-payable are left out of the proportionate room-rent reduction, so nothing is counted twice.
- `POST /api/claims/:id/room` with `{rate?, days?}` (whole numbers; rate 100 to 500000, days 1 to 365; omitted means the bill's own)
  returns `{setup, result, curve}`. `setup.rule` comes from the room-rent clause: `proportionate`, `none` or `unspecified`.
  With `unspecified` the result is a range (`low`, `high`, `expected: null`), never a single guess. Without a verified limit,
  `setup.available` is false and there is no simulation. 404 for an unknown or expired claim.
- The checklist's own arithmetic (`engine/checks.js`) is unchanged, so every golden fixture still holds.
