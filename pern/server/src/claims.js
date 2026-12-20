import { createHash } from "node:crypto";
import { UserError } from "./errors.js";
import { limiter } from "./limit.js";
import { Memo } from "./memo.js";
import { POLICIES, sampleDocuments, sampleLetter, networkRegistry } from "./samples.js";
import { decodeLetter } from "./letters.js";
import { draftRequest, filingChecklist, labelOf, orderOf } from "./claimRequest.js";
import { buildBundle } from "./bundle.js";
import { verifyNetwork, stakesOf } from "./network.js";
import { buildExposure, roomSetup, simulateRoom, roomCurve } from "./exposure.js";

const POLICY_TOKENS = 3000;   // the model thinks before it answers; at 1,500 some answers were cut off mid-JSON
const DOCUMENT_TOKENS = 1800;
const MINUTE = 60_000;
const MAX_POLICY_PAGES = 200;
const LETTER_TOKENS = 1800;
const MAX_LETTER_PAGES = 6;
const REQUEST_TOKENS = 700;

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
export function createClaims({ db, engine, chat, registry = networkRegistry }) {
  // The free model plan allows 8,000 tokens a minute, so at most two documents are read at once, over all claims.
  const slot = limiter(2);
  // A live policy reading is needed twice in a row (first shown, then used in the claim): ask the model once.
  const policyReadings = new Memo({ max: 20, ttlMs: 15 * MINUTE });

  const prompt = (maxTokens) => chat && ((text) => chat([{ role: "user", content: text }], maxTokens));

  // Answers about the sample files are recorded in the database. Answers about a file a person uploaded stay in memory for a few
  // minutes (so going back costs no second request) and are never written to the database: a name the masking missed
  // would otherwise outlive "Delete my data".
  const uploaded = new Memo({ max: 200, ttlMs: 15 * MINUTE });
  // An answer may be kept only when nothing in the claim came from a person: sample documents AND a sample policy.
  // (An upload's name always ends in .pdf, so it can never equal a sample's label.)
  const allSamples = (claim) => Boolean(claim.scenario) && POLICIES.some((p) => p.label === claim.policy.policy_name);
  const cacheFor = (persist) => ({
    get: async (key) => uploaded.get(key) ?? db.aiRuns.get(key),   // a recorded answer matches only a file with a sample's exact text
    set: async (key, kind, answer) => {
      if (!persist) { uploaded.set(key, answer); return; }
      // A saved answer is a convenience. If it cannot be stored, the reading itself is still good.
      await db.aiRuns.set(key, kind, answer).catch((error) =>
        console.error("An AI answer could not be saved:", error.code ?? error.name));
    },
  });

  async function readPolicyFile({ file, patient, useAi }) {
    const cache = cacheFor(Boolean(file.label));   // only the sample policies have a label
    let pages;
    try {
      pages = await engine.extractPdf(file.buffer, { maxPages: MAX_POLICY_PAGES });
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
  function documentReader({ names, useAi, persist }) {
    const cache = cacheFor(persist);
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
    const read = documentReader({ names: [patient, ...policy.facts.insured_persons], useAi, persist: !files });

    const documents = await read(parsed);
    const { findings, score, checklist } = check(documents, policy.facts, patient);

    let compare = null;
    if (scenario === "fixed") {
      const before = check(await read(await parseAll(await sampleDocuments("with_issues"))), policy.facts, patient);
      compare = { score: before.score, ...before.checklist };
    }

    const draft = { policy, documents, findings };
    const exposure = buildExposure(draft, clauses);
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
      network: verifyNetwork(documents, policy.policy_name, await registry()),
      stakes: { ...stakesOf(documents, findings), expected_deduction: exposure.total_low, deduction_max: exposure.total_high },
      exposure,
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

  /** The room simulator for a claim. Returns null when the claim does not exist (any more). */
  async function simulate(claimId, { rate, days } = {}) {
    const claim = await db.claims.find(claimId);
    const stored = claim && (await db.claims.findPolicy(claimId));
    if (!claim || !stored) return null;
    const setup = roomSetup(claim, stored.clauses);
    if (!setup.available) return { setup };
    const useRate = rate ?? setup.bill?.rate ?? setup.limit;
    const useDays = days ?? setup.bill?.days ?? 3;
    const result = simulateRoom(setup, { rate: useRate, days: useDays });
    return { setup, result, curve: roomCurve(setup, result.days) };
  }

  /**
   * Decode an insurer's letter against a claim's policy. `file` is an upload, or left out for the sample letter.
   * `emit` hears about each stage as it happens. Returns null when the claim does not exist (any more).
   */
  async function decode({ claimId, file = null, language = "English", useAi, emit }) {
    const claim = await db.claims.find(claimId);
    const stored = claim && (await db.claims.findPolicy(claimId));
    if (!claim || !stored) return null;
    const letter = file ?? (await sampleLetter());
    let pages;
    try {
      pages = await engine.extractPdf(letter.buffer, { maxPages: MAX_LETTER_PAGES });
    } catch (error) {
      throw unreadable(error, "We could not read this letter PDF.");
    }
    const text = pages.join("\n");
    if (!text.trim()) throw new UserError(400, "This letter has no readable text. Please upload the original PDF, not a scan.");
    const setup = roomSetup(claim, stored.clauses);
    return slot(() => decodeLetter({
      text, claim, clauses: stored.clauses, index: new engine.PolicyIndex(stored.clauses), setup,
      chat: prompt(LETTER_TOKENS), cache: useAi ? cacheFor(!file && allSamples(claim)) : null, useAi,
      language, names: [claim.patient, ...(claim.policy.facts.insured_persons ?? [])], emit,
    }));
  }

  /** The filing checklist and the drafted request letter for a claim. Null when the claim does not exist (any more). */
  async function claimRequest(claimId, { useAi }) {
    const claim = await db.claims.find(claimId);
    if (!claim) return null;
    const draft = await slot(() => draftRequest({
      claim, chat: prompt(REQUEST_TOKENS), cache: useAi ? cacheFor(allSamples(claim)) : null, useAi,
    }));
    return { ...draft, checklist: filingChecklist(claim) };
  }

  /**
   * The claim-ready PDF. `files` are the documents again (they are never stored here); a sample claim needs none.
   * Returns null when the claim does not exist (any more).
   */
  async function bundle(claimId, { files, subject, body }) {
    const claim = await db.claims.find(claimId);
    if (!claim) return null;
    const source = files ?? (claim.scenario ? await sampleDocuments(claim.scenario) : null);
    if (!source?.length) throw new UserError(400, "Please add your documents again. They are not kept on the server.");
    const typeOf = new Map(claim.documents.map((d) => [d.name, d.doc_type]));
    const enclosures = source
      .map(({ name, buffer }) => ({ name, buffer, type: typeOf.get(name) ?? null }))
      .sort((a, b) => orderOf(a.type) - orderOf(b.type) || a.name.localeCompare(b.name))
      .map((e) => ({ ...e, label: labelOf(e.type) }));
    const text = (value, fallback) => (typeof value === "string" && value.trim() ? value.trim() : fallback);
    const draft = await draftRequest({ claim, useAi: false });
    return buildBundle({ subject: text(subject, draft.subject), body: text(body, draft.body), enclosures });
  }

  async function removeClaim(id) {
    answers.delete(id);
    uploaded.clear();   // nothing about anyone's uploads should outlive a deletion
    return db.claims.remove(id);
  }

  const buildPacket = (claim) => engine.buildPacket({
    patient: claim.patient, facts: claim.policy.facts, docs: claim.documents, findings: claim.findings, score: claim.score,
  });

  return { readPolicy, createClaim, ask, simulate, decode, claimRequest, bundle, removeClaim, buildPacket };
}
