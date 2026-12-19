import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import * as realEngine from "../src/realEngine.js";
import { sampleDocuments, samplePolicy } from "../src/samples.js";
import { seed } from "../src/seed.js";
import { CLAUSES, fakeEngine } from "./fakeEngine.js";
import { testDatabase } from "./testDatabase.js";

const db = await testDatabase("api_test");
const PDF = Buffer.from("%PDF-1.7 hello");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("pixels")]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("pixels")]);
const NO_CLAIM = "00000000-0000-4000-8000-000000000000";

/** A multipart POST. `files` is a list of [field, buffer, file name]. */
function post(app, url, fields = {}, files = []) {
  const req = request(app).post(url);
  for (const [name, value] of Object.entries(fields)) req.field(name, value);
  for (const [field, buffer, filename] of files) req.attach(field, buffer, filename);
  return req;
}

const POLICY_FORM = { patient: "Ramesh Kumar", policy_id: "health_shield", use_ai: "true" };
const CLAIM_FORM = { ...POLICY_FORM, scenario: "with_issues" };

afterAll(() => db?.close());

describe.skipIf(!db)("API with a fake engine (needs PostgreSQL)", () => {
  let app, calls, engine;
  beforeEach(() => {
    ({ engine, calls } = fakeEngine());
    app = createApp({ db, engine, clientDir: "none" });
  });
  afterEach(() => vi.restoreAllMocks());

  const sentence = (res, status, pattern) => {
    expect(res.status).toBe(status);
    expect(Object.keys(res.body)).toEqual(["error"]);
    expect(res.body.error).toMatch(pattern);
  };

  describe("small endpoints", () => {
    it("reports health", async () => {
      const res = await request(app).get("/api/health");
      expect(res.body).toEqual({ ok: true, db: true, ai_live: false });
      const down = createApp({ db: { ...db, ping: async () => { throw new Error("down"); } }, engine, chat: async () => "" });
      const bad = await request(down).get("/api/health");
      expect([bad.status, bad.body]).toEqual([500, { ok: false, db: false, ai_live: true }]);
    });

    it("lists the options", async () => {
      const { body } = await request(app).get("/api/options");
      expect(body.patients).toEqual(["Ramesh Kumar", "Lakshmi Kumar", "Someone else"]);
      expect(body.policies[0]).toEqual({ id: "health_shield", label: "Health Shield (sample)" });
      expect(body.scenarios.map((s) => s.id)).toEqual(["with_issues", "fixed", "realistic"]);
      expect(body.ai_live).toBe(false);
    });

    it("shows payment messages only after opting in", async () => {
      const on = await request(app).get("/api/payments?opt_in=true");
      expect(on.body.map((p) => p.message)).toEqual([null, "Hospitals payment detected"]);
      for (const url of ["/api/payments", "/api/payments?opt_in=false"]) {
        expect((await request(app).get(url)).body.map((p) => p.message)).toEqual([null, null]);
      }
    });

    it("answers unknown addresses with a sentence", async () => {
      sentence(await request(app).get("/api/nothing"), 404, /nothing at this address/);
    });
  });

  describe("reading a policy", () => {
    it("returns the policy result for a sample", async () => {
      const { status, body } = await post(app, "/api/policies/read", POLICY_FORM);
      expect(status).toBe(200);
      expect(body).toMatchObject({
        policy_name: "Health Shield (sample)", mode: "ai-cached", truncated: true, room_rent_limit: 5000, clause_count: 2, page_count: 2,
      });
      expect(calls.readPolicy[0]).toMatchObject({ text: "page one\npage two", extraNames: ["Ramesh Kumar"], chat: null, useAi: true });
    });

    it('treats use_ai "false" as off', async () => {
      const { body } = await post(app, "/api/policies/read", { ...POLICY_FORM, use_ai: "false" });
      expect(body).toMatchObject({ mode: "rules", report: [], truncated: false });
      expect(calls.readPolicy[0].useAi).toBe(false);
    });

    it("reads an uploaded policy", async () => {
      const { body } = await post(app, "/api/policies/read", { patient: "Someone else" }, [["policy", PDF, "मेरी पॉलिसी.pdf"]]);
      expect(body.policy_name).toBe("मेरी पॉलिसी.pdf");
    });

    it("explains what is wrong with the input", async () => {
      const read = (fields, files) => post(app, "/api/policies/read", fields, files);
      const patient = "Ramesh Kumar";
      sentence(await read({ policy_id: "health_shield" }), 400, /who the patient is/);
      sentence(await read({ patient: "Mallory", policy_id: "health_shield" }), 400, /who the patient is/);
      sentence(await read({ patient }), 400, /choose a policy/i);
      sentence(await read({ patient, policy_id: "../../etc" }), 400, /choose a policy/i);
      sentence(await read({ patient, policy_id: "health_shield", use_ai: "maybe" }), 400, /on or off/);
      sentence(await read({ patient }, [["policy", PNG, "policy.png"]]), 400, /not a PDF file/);
      sentence(await read({ patient }, [["policy", Buffer.from("%PDF-1.4 BROKEN"), "p.pdf"]]), 400, /could not read this policy PDF/);
      sentence(await read({ patient }, [["policy", Buffer.from("%PDF-1.4 SCANNED"), "p.pdf"]]), 400, /no readable text/);
      sentence(await read({ patient }, [["other", PDF, "p.pdf"]]), 400, /one policy file/);
      sentence(await request(app).post("/api/policies/read"), 400, /who the patient is/);
    });
  });

  describe("checking a claim", () => {
    it("creates, returns, downloads and deletes a claim", async () => {
      const created = await post(app, "/api/claims", CLAIM_FORM);
      expect(created.status).toBe(201);
      const claim = created.body;
      expect(claim).toMatchObject({
        patient: "Ramesh Kumar", scenario: "with_issues", use_ai: true, score: 50, checklist: { passed: 5, total: 12 },
        eligible_amount: 2140, unread_documents: [], compare: null, policy: { policy_name: "Health Shield (sample)" },
      });
      expect(Object.keys(claim).sort()).toEqual(["checklist", "compare", "created_at", "documents", "eligible_amount", "expires_at", "exposure",
        "findings", "id", "network", "patient", "policy", "scenario", "score", "stakes", "unread_documents", "use_ai"]);
      expect(calls.readDocument[0].names).toEqual(["Ramesh Kumar", "Ramesh Kumar", "Lakshmi Kumar"]);

      const url = `/api/claims/${claim.id}`;
      expect(created.headers.location).toBe(url);
      expect((await request(app).get(url)).body).toEqual(claim);

      const packet = await request(app).get(`${url}/packet.pdf`);
      expect(packet.headers["content-type"]).toBe("application/pdf");
      expect(packet.headers["content-disposition"]).toBe("attachment; filename=claim_packet.pdf");
      expect(packet.body.toString()).toBe("%PDF-1.4 Ramesh Kumar 500000 5 3 50");

      expect((await request(app).delete(url)).status).toBe(204);
      sentence(await request(app).get(url), 404, /could not find this claim/);
      sentence(await request(app).get(`${url}/packet.pdf`), 404, /could not find this claim/);
      sentence(await request(app).delete(url), 404, /could not find this claim/);
      sentence(await request(app).get("/api/claims/not-an-id"), 404, /could not find this claim/);
    });

    it("never stores the document text", async () => {
      const { body } = await post(app, "/api/claims", CLAIM_FORM);
      expect(JSON.stringify(body)).not.toContain("SECRET TEXT");
      const { rows } = await db.pool.query("SELECT result::text || policy_clauses::text AS stored FROM claims WHERE id = $1", [body.id]);
      expect(rows[0].stored).not.toContain("SECRET TEXT");
    });

    it("compares with the first upload for `fixed`, reading shared files once and two at a time", async () => {
      const { body } = await post(app, "/api/claims", { ...CLAIM_FORM, scenario: "fixed" });
      expect(body).toMatchObject({ score: 60, compare: { score: 50, passed: 5, total: 12 } });
      const all = [...(await sampleDocuments("fixed")), ...(await sampleDocuments("with_issues"))];
      const different = new Set(all.map((f) => f.name + f.buffer.toString("base64")));
      expect(different.size).toBeLessThan(all.length);
      expect(calls.readDocument).toHaveLength(different.size);
      expect(calls.mostActive).toBe(2);
    });

    it("reads uploads, cleans their names and lists what the AI did not read", async () => {
      const { status, body } = await post(app, "/api/claims", CLAIM_FORM, [
        ["documents", PDF, "bill.pdf"], ["documents", PNG, "bill.pdf.png"], ["documents", JPG, "unread\u202e photo.JPG"],
        ["documents", PDF, "Bill.pdf"], ["policy", PDF, "mine.pdf"],
      ]);
      expect(status).toBe(201);
      expect(body.scenario).toBeNull(); // uploads win over the sample
      expect(body.documents.map((d) => d.name)).toEqual(["bill.pdf", "bill.pdf.png", "unread photo.jpg", "Bill (2).pdf"]);
      expect(body.unread_documents).toEqual(["unread photo.jpg"]);
      expect(body.policy.policy_name).toBe("mine.pdf");
      const off = await post(app, "/api/claims", { ...CLAIM_FORM, use_ai: "false" });
      expect(off.body).toMatchObject({ use_ai: false, unread_documents: [] });
    });

    it("refuses wrong files with a sentence", async () => {
      const send = (...files) => post(app, "/api/claims", POLICY_FORM, files.map((f) => ["documents", ...f]));
      sentence(await send(), 400, /choose a sample claim or upload/);
      sentence(await post(app, "/api/claims", { ...CLAIM_FORM, scenario: "other" }), 400, /choose a sample claim/);
      sentence(await send([Buffer.from("MZ program"), "bill.pdf"]), 400, /"bill.pdf" is not a PDF, PNG or JPG/);
      sentence(await send([PDF, "bill.exe"]), 400, /not a PDF, PNG or JPG/);
      sentence(await send([PDF, "bill.png"]), 400, /not a PDF, PNG or JPG/);
      sentence(await send([Buffer.alloc(0), "bill.pdf"]), 400, /is empty/);
      sentence(await send(...Array.from({ length: 13 }, (_v, i) => [PDF, `${i}.pdf`])), 400, /up to 12 documents/);
      sentence(await send([Buffer.concat([PDF, Buffer.alloc(15 * 1024 * 1024)]), "big.pdf"]), 413, /15 MB/);
      expect(calls.readDocument).toHaveLength(0);
    });

    it("asks the model nothing when one file is broken", async () => {
      const res = await post(app, "/api/claims", POLICY_FORM, [["documents", PDF, "ok.pdf"], ["documents", Buffer.from("%PDF-1 BROKEN"), "bad.pdf"]]);
      sentence(res, 400, /could not read "bad.pdf"/);
      expect([calls.readPolicy, calls.readDocument]).toEqual([[], []]);
    });

    it("hides internal errors and does not log what they say", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      engine.runChecks = () => { throw new Error("Ramesh Kumar has a secret"); };
      sentence(await post(app, "/api/claims", CLAIM_FORM), 500, /^Something went wrong on our side. Please try again.$/);
      expect(log).toHaveBeenCalledOnce();
      expect(log.mock.calls.flat().join(" ")).not.toContain("Ramesh Kumar");
    });
  });

  describe("with a live model", () => {
    it("asks the model once for a policy shown first and then used in the claim", async () => {
      const chat = vi.fn(async () => "{}");
      app = createApp({ db, engine, chat });
      expect((await post(app, "/api/policies/read", POLICY_FORM)).body.mode).toBe("ai");
      expect((await post(app, "/api/claims", CLAIM_FORM)).body.policy.mode).toBe("ai");
      expect(chat.mock.calls).toEqual([[[{ role: "user", content: "policy prompt" }], 1500]]);
      await post(app, "/api/policies/read", { ...POLICY_FORM, patient: "Lakshmi Kumar" });
      expect(chat).toHaveBeenCalledTimes(2);
    });

    it("tries again after the model failed", async () => {
      const chat = vi.fn().mockRejectedValueOnce(new Error("429")).mockResolvedValue("{}");
      app = createApp({ db, engine, chat });
      expect((await post(app, "/api/policies/read", POLICY_FORM)).body.mode).toBe("ai-cached");
      expect((await post(app, "/api/policies/read", POLICY_FORM)).body.mode).toBe("ai");
    });
  });

  describe("asking about the policy", () => {
    const ask = (target, body) => request(target).post("/api/ask").send(body);
    let claimId;
    beforeEach(async () => { claimId = (await post(app, "/api/claims", CLAIM_FORM)).body.id; });

    it("answers from the stored clauses", async () => {
      const res = await ask(app, { claim_id: claimId, question: " Is pharmacy covered? ", language: "Hindi", use_ai: true });
      expect(res.body).toEqual({ text: "From clause [3.4]", used_ai: false, clauses: CLAUSES });
      expect(calls.answer[0]).toEqual({
        question: "Is pharmacy covered?", clauses: CLAUSES, language: "Hindi", useAi: false, // no model is connected
        names: ["Ramesh Kumar", "Ramesh Kumar", "Lakshmi Kumar"],
      });
      expect((await ask(app, { claim_id: claimId, question: "zzz", use_ai: false })).body.clauses).toEqual([]);
    });

    it("remembers an AI answer, but not a failed one", async () => {
      const live = createApp({ db, engine, chat: async () => "" });
      const body = { claim_id: claimId, question: "Pharmacy?", language: "English", use_ai: true };
      const { answer } = engine;
      engine.answer = async () => ({ text: "(AI explanation unavailable)", used_ai: false });
      expect((await ask(live, body)).body.used_ai).toBe(false);
      engine.answer = answer;
      expect((await ask(live, body)).body.text).toBe("AI answer 1");
      expect((await ask(live, body)).body.text).toBe("AI answer 1");
      expect((await ask(live, { ...body, language: "Kannada" })).body.text).toBe("AI answer 2");
      expect((await ask(live, { ...body, use_ai: false })).body.used_ai).toBe(false);
      await request(live).delete(`/api/claims/${claimId}`);
      sentence(await ask(live, body), 404, /could not find this claim/);
    });

    it("validates every field", async () => {
      const good = { claim_id: claimId, question: "Room rent?", language: "English", use_ai: false };
      sentence(await ask(app, { ...good, question: "  " }), 400, /type a question/);
      sentence(await ask(app, { ...good, question: { a: 1 } }), 400, /type a question/);
      sentence(await ask(app, { ...good, question: "x".repeat(501) }), 400, /under 500/);
      sentence(await ask(app, { ...good, language: "French" }), 400, /English, Hindi or Kannada/);
      sentence(await ask(app, { ...good, use_ai: "perhaps" }), 400, /on or off/);
      sentence(await ask(app, { ...good, claim_id: "1 OR 1=1" }), 404, /could not find this claim/);
      sentence(await ask(app, { ...good, claim_id: NO_CLAIM }), 404, /could not find this claim/);
      sentence(await request(app).post("/api/ask"), 400, /type a question/);
      sentence(await request(app).post("/api/ask").type("json").send("{bad"), 400, /could not understand/);
      sentence(await ask(app, { ...good, question: "x".repeat(30_000) }), 413, /too large/);
    });
  });

  describe("security", () => {
    it("sets the headers", async () => {
      const { headers } = await request(app).get("/api/options");
      expect(headers["content-security-policy"]).toContain("default-src 'self'");
      expect(headers).toMatchObject({ "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer" });
      expect(headers).not.toHaveProperty("x-powered-by");
      expect(headers).not.toHaveProperty("access-control-allow-origin");
    });

    it("accepts changes only from our own page", async () => {
      const remove = (headers) => request(app).delete(`/api/claims/${NO_CLAIM}`).set(headers);
      for (const Origin of ["https://evil.example", "null", "http://localhost:8888"]) {
        sentence(await remove({ Origin }), 403, /another website/);
      }
      sentence(await remove({ "Sec-Fetch-Site": "cross-site" }), 403, /another website/);
      for (const headers of [{}, { Origin: "http://localhost:5173" }, { Host: "localhost:4000", Origin: "http://localhost:4000" }]) {
        expect((await remove(headers)).status).toBe(404);
      }
      sentence(await request(app).get("/api/options").set("Host", "evil.example"), 403, /only answers on this computer/);
    });
  });

  it("serves the built client when it exists", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "claim-client-"));
    try {
      writeFileSync(path.join(folder, "index.html"), "<h1>Claim Companion</h1>");
      writeFileSync(path.join(folder, "app.js"), "let a;");
      const site = createApp({ db, engine, clientDir: folder });
      expect((await request(site).get("/")).text).toContain("Claim Companion");
      expect((await request(site).get("/claims/1")).text).toContain("Claim Companion");
      expect((await request(site).get("/app.js")).text).toBe("let a;");
      sentence(await request(site).get("/api/nothing"), 404, /nothing at this address/);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe.skipIf(!db)("API with the real engine and the saved AI runs (needs PostgreSQL and Tesseract)", () => {
  let app, pythonClaims;
  beforeAll(async () => {
    await db.pool.query("TRUNCATE ai_runs");
    expect((await seed({ db, engine: realEngine })).skipped).toEqual([]);
    expect((await seed({ db, engine: realEngine })).added).toBe(0);
    app = createApp({ db, engine: realEngine, chat: null, clientDir: "none" }); // chat null: no model call is possible
    pythonClaims = JSON.parse(await readFile(new URL("../../fixtures/claims.json", import.meta.url), "utf8"));
  }, 60_000);

  const FILES = { health_shield: "sample_health_shield_policy.pdf", secure_care_plus: "secure_care_plus_policy.pdf" };

  it.each([
    ["health_shield", "with_issues", true, 62, 8, 12],
    ["health_shield", "fixed", true, 92, 10, 12],
    ["health_shield", "with_issues", false, 62, 8, 12],
    ["health_shield", "fixed", false, 92, 10, 12],
    ["secure_care_plus", "with_issues", true, 62, 8, 12],
    ["secure_care_plus", "fixed", true, 92, 10, 12],
    ["secure_care_plus", "with_issues", false, 82, 5, 7],
    ["secure_care_plus", "fixed", false, 97, 6, 7],
  ])("%s, %s, AI %s: %i (%i/%i)", async (policy_id, scenario, useAi, score, passed, total) => {
    const { status, body } = await post(app, "/api/claims", { patient: "Ramesh Kumar", policy_id, scenario, use_ai: String(useAi) });
    expect(status).toBe(201);
    expect(body).toMatchObject({ score, checklist: { passed, total }, unread_documents: [] });
    expect(body.policy.mode).toBe(useAi ? "ai-cached" : "rules");

    const python = pythonClaims.find((c) =>
      c.policy === FILES[policy_id] && c.scenario === scenario && c.use_ai === useAi && c.patient === "Ramesh Kumar");
    expect(body.findings).toEqual(python.findings); // every finding, word for word
    expect(body.documents.map((d) => d.ai_mode)).toEqual(python.doc_modes);

    const understood = useAi || policy_id === "health_shield"; // the pattern reader knows only the Health Shield wording
    expect(body.eligible_amount).toBe(understood ? 2140 : 0);
    const before = understood ? { score: 62, passed: 8, total: 12 } : { score: 82, passed: 5, total: 7 };
    expect(body.compare).toEqual(scenario === "fixed" ? before : null);
  }, 30_000);

  describe("the insurer's letter", () => {
    const sentence = (res, status, pattern) => {
      expect(res.status).toBe(status);
      expect(res.body.error).toMatch(pattern);
    };
    const lines = (res) => res.body.trim().split("\n").map((l) => JSON.parse(l));
    const asText = (req) => req.buffer(true).parse((res, done) => { let d = ""; res.on("data", (c) => { d += c; }); res.on("end", () => done(null, d)); });
    const claimOf = async () => (await post(app, "/api/claims",
      { patient: "Ramesh Kumar", policy_id: "secure_care_plus", scenario: "with_issues", use_ai: "true" })).body;

    it("decodes the sample letter against the claim, one stage at a time, with no model", async () => {
      const claim = await claimOf();
      const res = await asText(post(app, `/api/claims/${claim.id}/letter`, { use_ai: "false" }));
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toMatch(/ndjson/);
      const parts = lines(res);
      expect(parts.slice(0, -1).every((p) => p.step)).toBe(true);
      const { result } = parts.at(-1);
      expect(result.mode).toBe("rules");
      expect(result.items.filter((i) => i.kind === "deduction").map((i) => i.amount)).toEqual([12450, 3200, 2800, 2140]);
      expect(result.payable.value).toBe(38800);
      expect(result.checks[1]).toMatchObject({ status: "agrees", text: expect.stringContaining("Rs 12,450") });
      expect(result.reply).toContain("Ramesh Kumar");
    });
    it("uses the recorded AI answers for the sample letter, in English and Hindi, with no model", async () => {
      const claim = await claimOf();
      for (const language of ["English", "Hindi"]) {
        const res = await asText(post(app, `/api/claims/${claim.id}/letter`, { use_ai: "true", language }));
        const { result } = lines(res).at(-1);
        expect(result).toMatchObject({ mode: "ai-cached", explanation_from_ai: true, reply_from_ai: true, guards: [], rejected: [] });
        expect(result.analysis.map((a) => a.verdict)).toEqual(["valid", "valid", "questionable", "valid"]);
        expect(result.analysis.every((a) => a.verdict === "questionable" || a.clause?.quote)).toBe(true);
        expect(result.reply).toContain("Ramesh Kumar");
        expect(result.reply).not.toMatch(/\[[A-Z_ 0-9]+\]/);
      }
    });
    it("asks for a claim that exists", async () => {
      const res = await post(app, "/api/claims/00000000-0000-4000-8000-000000000000/letter", {});
      sentence(res, 404, /could not find this claim/);
      sentence(await post(app, "/api/claims/not-an-id/letter", {}), 404, /could not find this claim/);
    });
    it("refuses a letter that is not a PDF", async () => {
      const claim = await claimOf();
      sentence(await post(app, `/api/claims/${claim.id}/letter`, {}, [["letter", Buffer.from("hello"), "letter.pdf"]]), 400, /not a PDF/);
    });
    it("checks the language", async () => {
      const claim = await claimOf();
      sentence(await post(app, `/api/claims/${claim.id}/letter`, { language: "Klingon" }), 400, /English, Hindi or Kannada/);
    });
  });

  describe("filing the claim", () => {
    const sentence = (res, status, pattern) => { expect(res.status).toBe(status); expect(res.body.error).toMatch(pattern); };
    const asBytes = (req) => req.buffer(true).parse((res, done) => { const c = []; res.on("data", (x) => c.push(x)); res.on("end", () => done(null, Buffer.concat(c))); });
    const sampleClaim = async (scenario = "fixed") => (await post(app, "/api/claims",
      { patient: "Ramesh Kumar", policy_id: "secure_care_plus", scenario, use_ai: "true" })).body;

    it("gives the checklist and a code-written letter when AI is off", async () => {
      const claim = await sampleClaim();
      const { status, body } = await request(app).post(`/api/claims/${claim.id}/request`).send({ use_ai: false });
      expect(status).toBe(200);
      expect(body).toMatchObject({ from_ai: false, checklist: { claimed: { total: 59390 }, deadline: { iso: "2027-01-26" }, blockers: [] } });
      expect(body.body).toContain("Rs 59,390");
      expect(body.checklist.documents.find((d) => d.name === "claim form").status).toBe("you_add");
    });
    it("uses the recorded AI draft of the request letter, with no model, for both sample policies", async () => {
      for (const policy_id of ["health_shield", "secure_care_plus"]) {
        const claim = (await post(app, "/api/claims", { patient: "Ramesh Kumar", policy_id, scenario: "fixed", use_ai: "true" })).body;
        const { body } = await request(app).post(`/api/claims/${claim.id}/request`).send({ use_ai: true });
        expect(body).toMatchObject({ from_ai: true, mode: "ai-cached", guard: null });
        expect(body.body).toContain("Ramesh Kumar");
        expect(body.body).toContain(claim.policy.facts.policy_number);
        expect(body.body).toContain("Rs 59,390");
      }
    });
    it("builds one claim-ready PDF from a sample claim: the letter, then every document", async () => {
      const claim = await sampleClaim();
      const res = await asBytes(post(app, `/api/claims/${claim.id}/bundle`, { subject: "Claim", body: "Dear Sir or Madam,\n\nPlease find the documents.\n\nRegards,\nRamesh Kumar" }));
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toMatch(/pdf/);
      const { PDFDocument } = await import("pdf-lib");
      const pages = (await PDFDocument.load(res.body)).getPageCount();
      expect(pages).toBeGreaterThanOrEqual(1 + 6 * 2 - 1);   // the letter, and a divider before each PDF
    });
    it("needs the documents again for uploaded claims, because it keeps none", async () => {
      const policy = await samplePolicy("secure_care_plus");
      const docs = await sampleDocuments("fixed");
      const claim = (await post(app, "/api/claims", { patient: "Ramesh Kumar", use_ai: "true" },
        [["policy", policy.buffer, policy.name], ...docs.map((d) => ["documents", d.buffer, d.name])])).body;
      sentence(await post(app, `/api/claims/${claim.id}/bundle`, {}), 400, /add your documents again/);
      const res = await asBytes(post(app, `/api/claims/${claim.id}/bundle`, {}, docs.map((d) => ["documents", d.buffer, d.name])));
      expect(res.status).toBe(200);
      expect(res.body.subarray(0, 5).toString()).toBe("%PDF-");
    });
    it("refuses a document that is not a PDF or photo, and an unknown claim", async () => {
      const claim = await sampleClaim();
      sentence(await post(app, `/api/claims/${claim.id}/bundle`, {}, [["documents", Buffer.from("hi"), "a.pdf"]]), 400, /not a PDF, PNG or JPG/);
      sentence(await post(app, "/api/claims/00000000-0000-4000-8000-000000000000/bundle", {}), 404, /could not find this claim/);
      sentence(await post(app, "/api/claims/not-an-id/request", {}), 404, /could not find this claim/);
    });
  });

  it("reads uploaded copies of the samples the same way", async () => {
    const policy = await samplePolicy("secure_care_plus");
    const { body } = await post(app, "/api/claims", { patient: "Ramesh Kumar", use_ai: "true" }, [
      ["policy", policy.buffer, policy.name],
      ...(await sampleDocuments("with_issues")).map(({ name, buffer }) => ["documents", buffer, name]),
    ]);
    expect(body).toMatchObject({ scenario: null, score: 62, checklist: { passed: 8, total: 12 }, unread_documents: [], compare: null });
  }, 30_000);

  it("builds the packet from the stored claim and answers questions without a model", async () => {
    const { body: claim } = await post(app, "/api/claims", CLAIM_FORM);
    const packet = await request(app).get(`/api/claims/${claim.id}/packet.pdf`);
    expect(packet.status).toBe(200);
    expect(packet.body.subarray(0, 5).toString()).toBe("%PDF-");
    const text = (await realEngine.extractPdf(packet.body)).join("").replace(/\s/g, ""); // spacing depends on the layout
    expect(text).toContain("Patient:RameshKumar");
    expect(text).toContain("8of12checkspassed(score62/100");

    const question = "Are pharmacy bills after discharge covered?";
    const { body } = await request(app).post("/api/ask").send({ claim_id: claim.id, question, language: "English", use_ai: true });
    expect(body.used_ai).toBe(false);
    expect(body.text).toBe(`From clause [${body.clauses[0].cid}]: ${body.clauses[0].text}`);
  }, 30_000);

  it("turns damaged files into a 400 and goes on working", async () => {
    const damaged = Buffer.from("%PDF-1.7\nnot really a pdf");
    const bill = await post(app, "/api/claims", POLICY_FORM, [["documents", damaged, "bad.pdf"]]);
    expect([bill.status, bill.body.error]).toEqual([400, expect.stringMatching(/could not read "bad.pdf"/)]);
    const photo = await post(app, "/api/claims", POLICY_FORM, [["documents", PNG, "bad.png"]]);
    expect([photo.status, photo.body.error]).toEqual([400, expect.stringMatching(/could not read "bad.png"/)]);
    const policy = await post(app, "/api/policies/read", { patient: "Ramesh Kumar" }, [["policy", damaged, "bad.pdf"]]);
    expect(policy.status).toBe(400);
    expect((await request(app).get("/api/health")).body.ok).toBe(true);
  }, 30_000);
});
