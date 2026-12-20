import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createClaims } from "./claims.js";
import { UserError } from "./errors.js";
import { PATIENTS, POLICIES, samplePolicy, SCENARIOS } from "./samples.js";
import { accessGate, rateLimit } from "./deploy.js";
import { createSecurity } from "./security.js";
import { bundleUpload, claimUpload, documentFiles, letterFile, letterUpload, policyFile, policyUpload } from "./uploads.js";

const CLIENT = fileURLToPath(new URL("../../client/dist", import.meta.url));
const LANGUAGES = ["English", "Hindi", "Kannada"];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CLAIM_NOT_FOUND = "We could not find this claim. Claims are deleted after 24 hours.";

/**
 * The HTTP API. Everything it needs is passed in, so tests can give it a fake engine.
 * @param {object} options
 * @param options.db      see db/index.js
 * @param options.engine  see realEngine.js
 * @param options.chat    async (messages, maxTokens) => string, or null when there is no model
 * @param options.deploy  settings for a public deployment (see deploy.js); leave out for a local run
 */
export function createApp({ db, engine, chat = null, clientDir = CLIENT, deploy = {} }) {
  const { allowedHosts = [], accessCode = null, trustProxy = false, requestsPerHour = 300 } = deploy;
  const claims = createClaims({ db, engine, chat });
  const aiLive = Boolean(chat);
  const app = express();
  app.disable("x-powered-by");
  if (trustProxy) app.set("trust proxy", trustProxy);
  app.use(createSecurity({ allowedHosts }));

  const api = express.Router();
  api.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  api.use(express.json({ limit: "20kb" }));

  // On a public deployment: an access code first, and a limit on the requests that cost something (not the room simulator's sliders).
  if (accessCode) {
    const access = accessGate(accessCode);
    api.get("/access", access.status);
    api.post("/access", ...access.enter);
    api.use(access.gate);
  }
  if (allowedHosts.length) {
    const limit = rateLimit({ max: requestsPerHour });
    api.use((req, res, next) => (req.method === "POST" && !req.path.endsWith("/room") ? limit(req, res, next) : next()));
  }

  api.get("/health", async (_req, res) => {
    const up = await db.ping().then(() => true, () => false);
    res.status(up ? 200 : 500).json({ ok: up, db: up, ai_live: aiLive });
  });

  api.get("/options", (_req, res) => {
    const choices = (list) => list.map(({ id, label }) => ({ id, label }));
    res.json({ patients: PATIENTS, policies: choices(POLICIES), scenarios: choices(SCENARIOS), ai_live: aiLive, public: allowedHosts.length > 0 });
  });

  api.get("/payments", (req, res) => {
    const optedIn = req.query.opt_in === "true";
    res.json(engine.SAMPLE_PAYMENTS.map((payment) => ({ ...payment, message: engine.detect(payment, optedIn) })));
  });

  api.post("/policies/read", policyUpload, async (req, res) => {
    const { policy } = await claims.readPolicy({
      patient: readPatient(req.body), useAi: readUseAi(req.body), file: await readPolicyChoice(req),
    });
    res.json(policy);
  });

  api.post("/claims", claimUpload, async (req, res) => {
    const patient = readPatient(req.body);
    const useAi = readUseAi(req.body);
    const uploads = req.files?.documents;
    const files = uploads && documentFiles(uploads); // uploaded documents win over a sample scenario
    const scenario = files ? null : oneOf(SCENARIOS.map((s) => s.id), req.body?.scenario,
      "Please choose a sample claim or upload your documents.");
    const claim = await claims.createClaim({ patient, useAi, scenario, files, policyFile: await readPolicyChoice(req) });
    res.status(201).location(`/api/claims/${claim.id}`).json(claim);
  });

  const findClaim = async (req) => {
    const claim = UUID.test(req.params.id) ? await db.claims.find(req.params.id) : null;
    if (!claim) throw new UserError(404, CLAIM_NOT_FOUND);
    return claim;
  };

  api.get("/claims/:id", async (req, res) => {
    res.json(await findClaim(req));
  });

  api.delete("/claims/:id", async (req, res) => {
    const removed = UUID.test(req.params.id) && (await claims.removeClaim(req.params.id));
    if (!removed) throw new UserError(404, CLAIM_NOT_FOUND);
    res.status(204).end();
  });

  api.get("/claims/:id/packet.pdf", async (req, res) => {
    const pdf = await claims.buildPacket(await findClaim(req));
    res.type("application/pdf").attachment("claim_packet.pdf").send(pdf);
  });

  api.post("/claims/:id/room", async (req, res) => {
    const body = req.body ?? {};
    const pick = (value) => (value === undefined || value === null || value === "" ? undefined : Number(value));
    const out = UUID.test(req.params.id) ? await claims.simulate(req.params.id, { rate: pick(body.rate), days: pick(body.days) }) : null;
    if (!out) throw new UserError(404, CLAIM_NOT_FOUND);
    res.json(out);
  });

  api.post("/claims/:id/request", async (req, res) => {
    const useAi = readUseAi(req.body);
    const out = UUID.test(req.params.id) ? await claims.claimRequest(req.params.id, { useAi }) : null;
    if (!out) throw new UserError(404, CLAIM_NOT_FOUND);
    res.json(out);
  });

  // The claim-ready PDF. The documents come with the request (they are never kept), and so does the letter as edited.
  api.post("/claims/:id/bundle", bundleUpload, async (req, res) => {
    const uploads = req.files?.documents;
    const text = (value, max) => (typeof value === "string" ? value.slice(0, max) : undefined);
    const pdf = UUID.test(req.params.id) ? await claims.bundle(req.params.id, {
      files: uploads && documentFiles(uploads), subject: text(req.body?.subject, 200), body: text(req.body?.body, 4000),
    }) : null;
    if (!pdf) throw new UserError(404, CLAIM_NOT_FOUND);
    res.type("application/pdf").attachment("claim_ready.pdf").send(pdf);
  });

  // The letter is decoded in stages, and each stage is sent as it happens (one JSON object per line), so the screen shows real progress.
  api.post("/claims/:id/letter", letterUpload, async (req, res) => {
    const body = req.body ?? {};
    const language = oneOf(LANGUAGES, body.language ?? "English", "Please choose English, Hindi or Kannada.");
    const useAi = readUseAi(body);
    const upload = req.files?.letter?.[0];
    const file = upload ? letterFile(upload) : null;
    if (!UUID.test(req.params.id)) throw new UserError(404, CLAIM_NOT_FOUND);
    let started = false;
    const send = (object) => { started = true; res.write(JSON.stringify(object) + "\n"); };
    try {
      const result = await claims.decode({
        claimId: req.params.id, file, language, useAi,
        emit: (step) => {
          if (!started) res.status(200).type("application/x-ndjson").set("X-Accel-Buffering", "no").flushHeaders();
          send({ step });
        },
      });
      if (!result) throw new UserError(404, CLAIM_NOT_FOUND);
      if (!started) res.status(200).type("application/x-ndjson");
      send({ result });
      res.end();
    } catch (error) {
      if (!started) throw error;   // nothing sent yet: the normal error answer
      send({ error: error instanceof UserError ? error.message : "Something went wrong on our side. Please try again." });
      res.end();
    }
  });

  api.post("/ask", async (req, res) => {
    const body = req.body ?? {};
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (!question) throw new UserError(400, "Please type a question about your policy.");
    if (question.length > 500) throw new UserError(400, "Please keep your question under 500 characters.");
    const language = oneOf(LANGUAGES, body.language ?? "English", "Please choose English, Hindi or Kannada.");
    const useAi = readUseAi(body);
    if (typeof body.claim_id !== "string" || !UUID.test(body.claim_id)) throw new UserError(404, CLAIM_NOT_FOUND);
    const answer = await claims.ask({ claimId: body.claim_id, question, language, useAi });
    if (!answer) throw new UserError(404, CLAIM_NOT_FOUND);
    res.json(answer);
  });

  api.use(() => { throw new UserError(404, "There is nothing at this address."); });
  app.use("/api", api);

  // After "npm run build" in pern/client this one process serves the whole app.
  if (existsSync(path.join(clientDir, "index.html"))) {
    app.use(express.static(clientDir));
    app.get("/{*page}", (_req, res) => res.sendFile("index.html", { root: clientDir }));
  }
  app.use(() => { throw new UserError(404, "There is nothing at this address."); });
  app.use(sendError);
  return app;
}

// Reading the request ----------------------------------------------------------

function oneOf(allowed, value, message) {
  if (!allowed.includes(value)) throw new UserError(400, message);
  return value;
}

const readPatient = (body) => oneOf(PATIENTS, body?.patient, "Please choose who the patient is.");

/** Form fields arrive as text, so "false" must not count as true. Left out means on, as in the Python app. */
function readUseAi(body) {
  const value = body?.use_ai ?? true;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new UserError(400, "AI reading must be switched on or off.");
}

async function readPolicyChoice(req) {
  const uploaded = req.files?.policy?.[0];
  if (uploaded) return policyFile(uploaded);
  return samplePolicy(oneOf(POLICIES.map((p) => p.id), req.body?.policy_id, "Please choose a policy or upload your policy PDF."));
}

// Errors -----------------------------------------------------------------------

// Express recognises an error handler by its four parameters.
function sendError(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (error instanceof UserError) return res.status(error.status).json({ error: error.message });
  if (error.status === 413) return res.status(413).json({ error: "This request is too large." });
  if (error.status >= 400 && error.status < 500) return res.status(400).json({ error: "We could not understand this request. Please try again." });
  // Only where it broke, never the message: messages can quote a document or a name.
  const where = error.stack?.split("\n").find((line) => line.trim().startsWith("at "))?.trim();
  console.error(`${req.method} ${req.route?.path ?? ""}: ${error.code ?? error.name} ${where ?? ""}`);
  return res.status(500).json({ error: "Something went wrong on our side. Please try again." });
}
