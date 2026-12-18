import { createHash } from "node:crypto";
import { UserError } from "./errors.js";
import { limiter } from "./limit.js";
import { Memo } from "./memo.js";
import { sampleDocuments } from "./samples.js";

const POLICY_TOKENS = 1500;
const DOCUMENT_TOKENS = 1800;
const MINUTE = 60_000;

/** The engine's own errors carry a status and a sentence for the user (password, damaged file, no OCR installed). */
const unreadable = (error, sentence) => (error.status
  ? new UserError(error.status, `${sentence} ${error.message}`)
  : new UserError(400, `${sentence} Please check that the file opens and has no password.`));

const hash = (buffer) => createHash("sha256").update(buffer).digest("hex");

/**
 * Runs claims through the engine, the way app.py does.
 * `chat(messages, maxTokens)` is the model, or null when there is none.
 * A file is `{ name, buffer, label? }`.
 */
export function createClaims({ db, engine, chat }) {
  // The free model plan allows 8,000 tokens a minute, so at most two documents are read at once, over all claims.
  const slot = limiter(2);
  // A live policy reading is needed twice in a row (first shown, then used in the claim): ask the model once.
  const policyReadings = new Memo({ max: 20, ttlMs: 15 * MINUTE });

  const prompt = (maxTokens) => chat && ((text) => chat([{ role: "user", content: text }], maxTokens));

  // A saved answer is a convenience. If it cannot be stored, the reading itself is still good.
  const cache = {
    get: (key) => db.aiRuns.get(key),
    set: (key, kind, answer) => db.aiRuns.set(key, kind, answer).catch((error) =>
      console.error("An AI answer could not be saved:", error.code ?? error.name)),
  };

  async function readPolicyFile({ file, patient, useAi }) {
    let pages;
    try {
      pages = await engine.extractPdf(file.buffer);
    } catch (error) {
      throw unreadable(error, "We could not read this policy PDF.");
    }
    const text = pages.join("\n");
    if (!text.trim()) {
      throw new UserError(400, "This policy PDF has no readable text. Please upload the original PDF from your insurer, not a scan.");
    }
    const clauses = engine.parseClauses(text);
    const reading = await engine.readPolicy({
      text, clauses, pages, cache, useAi, chat: prompt(POLICY_TOKENS), extraNames: [patient],
    });
    return { reading, clauses, pageCount: pages.length };
  }

  /** Returns { policy: PolicyResult, clauses }. */
  async function readPolicy({ file, patient, useAi }) {
    const key = [hash(file.buffer), patient, useAi].join("|");
    let pending = policyReadings.get(key);
    if (!pending) {
      pending = readPolicyFile({ file, patient, useAi });
      if (chat && useAi) {
        policyReadings.set(key, pending);
        // Only a live reading is worth keeping: after a failure the next request should ask the model again.
        pending.then(({ reading }) => reading.mode === "ai", () => false)
          .then((live) => { if (!live) policyReadings.delete(key); });
      }
    }
    const { reading: { facts, report, mode }, clauses, pageCount } = await pending;
    return {
      clauses,
      policy: {
        policy_name: file.label ?? file.name,
        mode,
        truncated: report.some((row) => row.truncated),
        facts: structuredClone(facts),
        room_rent_limit: engine.roomRentLimit(facts),
        report,
        clause_count: clauses.length,
        page_count: pageCount,
      },
    };
  }

  /** Text and pattern reading, on this computer only. A file that cannot be opened stops the claim here. */
  const parseAll = (files) => Promise.all(files.map(({ name, buffer }) => slot(async () => {
    try {
      return { key: `${name}|${hash(buffer)}`, parsed: await engine.parseDocument(name, buffer) };
    } catch (error) {
      throw unreadable(error, `We could not read "${name}".`);
    }
  })));

  /** The AI reading for one claim. The same file is read once, even when two scenarios contain it. */
  function documentReader({ names, useAi }) {
    const seen = new Map();
    return (items) => Promise.all(items.map(({ key, parsed }) => {
      if (!seen.has(key)) {
        seen.set(key, slot(() => engine.readDocument(parsed, { cache, names, useAi, chat: prompt(DOCUMENT_TOKENS) })));
      }
      return seen.get(key);
    }));
  }

  function check(documents, facts, patient) {
    const findings = engine.runChecks(documents, facts, patient);
    const [passed, total] = engine.checklist(findings);
    return { findings, score: engine.readiness(findings), checklist: { passed, total } };
  }

  /** Give either `scenario` (sample documents) or `files` (uploads). */
  async function createClaim({ patient, policyFile, scenario = null, files, useAi }) {
    // Open every file before asking the model anything, so a broken file does not cost a request.
    const parsed = await parseAll(files ?? (await sampleDocuments(scenario)));
    const { policy, clauses } = await readPolicy({ file: policyFile, patient, useAi });
    const read = documentReader({ names: [patient, ...policy.facts.insured_persons], useAi });

    const documents = await read(parsed);
    const { findings, score, checklist } = check(documents, policy.facts, patient);

    let compare = null;
    if (scenario === "fixed") {
      const before = check(await read(await parseAll(await sampleDocuments("with_issues"))), policy.facts, patient);
      compare = { score: before.score, ...before.checklist };
    }

    return db.claims.create({
      patient,
      scenario,
      use_ai: useAi,
      policy,
      documents: documents.map(({ text, ...shown }) => shown), // the text itself is never stored
      findings,
      score,
      checklist,
      eligible_amount: findings
        .filter((finding) => finding.title.startsWith("Pharmacy bill may be claimable"))
        .reduce((sum, finding) => sum + (finding.amount ?? 0), 0),
      unread_documents: useAi ? documents.filter((d) => d.readable && !d.evidence.length).map((d) => d.name) : [],
      compare,
    }, clauses);
  }

  // Answers are kept per claim, so deleting a claim forgets them too.
  const answers = new Memo({ max: 100, ttlMs: 60 * MINUTE });

  /** Returns null when the claim does not exist (any more). */
  async function ask({ claimId, question, language, useAi }) {
    const stored = await db.claims.findPolicy(claimId);
    if (!stored) return null;
    const live = useAi && Boolean(chat);
    const key = JSON.stringify([language, question]);
    const known = live && answers.get(claimId)?.get(key);
    if (known) return known;

    const clauses = new engine.PolicyIndex(stored.clauses).search(question).map(([clause]) => clause);
    const names = [stored.patient, ...(stored.insured_persons ?? [])];
    const { text, used_ai } = await engine.answer({ question, clauses, language, names, useAi: live });
    const result = { text, used_ai, clauses };
    if (used_ai) { // a failed call is not kept, so asking again tries again
      const ofClaim = answers.get(claimId) ?? new Memo({ max: 30, ttlMs: 60 * MINUTE });
      ofClaim.set(key, result);
      answers.set(claimId, ofClaim);
    }
    return result;
  }

  async function removeClaim(id) {
    answers.delete(id);
    return db.claims.remove(id);
  }

  const buildPacket = (claim) => engine.buildPacket({
    patient: claim.patient, facts: claim.policy.facts, docs: claim.documents, findings: claim.findings, score: claim.score,
  });

  return { readPolicy, createClaim, ask, removeClaim, buildPacket };
}
