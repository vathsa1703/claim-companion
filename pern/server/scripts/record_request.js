/**
 * node --env-file-if-exists=../../.env scripts/record_request.js
 * Drafts the claim request letter for each sample claim with the live model and saves the (masked) answers in
 * fixtures/request_runs.json, so the demo works with no model. Needs GROQ_API_KEY and the database. Prints counts only.
 */
import { writeFile } from "node:fs/promises";
import { createClaims } from "../src/claims.js";
import { createDb } from "../src/db/index.js";
import * as engine from "../src/realEngine.js";
import { POLICIES, samplePolicy } from "../src/samples.js";

const FILE = new URL("../../fixtures/request_runs.json", import.meta.url);
if (!engine.available()) { console.error("GROQ_API_KEY is not set."); process.exit(1); }

const db = createDb();
try {
  await db.migrate();
  await db.pool.query("DELETE FROM ai_runs WHERE key LIKE 'request\\_%' AND NOT recorded");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const chat = async (messages, max) => {
    try { return await engine.groqChat(messages, max); } catch (error) { console.log("  model call failed:", error.name, error.status ?? "", error.message?.slice(0, 60)); throw error; }
  };
  const claims = createClaims({ db, engine, chat });
  for (const { id } of POLICIES) {
    for (const scenario of ["fixed", "with_issues"]) {
      const claim = await claims.createClaim({ patient: "Ramesh Kumar", scenario, useAi: true, policyFile: await samplePolicy(id) });
      let out;
      for (let attempt = 1; attempt <= 3; attempt++) {
        out = await claims.claimRequest(claim.id, { useAi: true });
        if (out.from_ai) break;
        await sleep(65_000);   // after a failure the model is skipped for a minute
      }
      console.log(id, scenario, "mode:", out.mode, "| from AI:", out.from_ai, "| guard:", out.guard ?? "none");
      await claims.removeClaim(claim.id);
      await sleep(20_000);   // the free plan allows 8,000 tokens a minute
    }
  }
  const { rows } = await db.pool.query("SELECT key, answer FROM ai_runs WHERE key LIKE 'request\\_%' ORDER BY key");
  await writeFile(FILE, JSON.stringify(rows.map(({ key, answer }) => ({ kind: "document", sample: "claim request", key, answer })), null, 2) + "\n");
  console.log("saved request drafts:", rows.length);
} catch (error) {
  console.error("Recording failed:", error.code ?? error.name, error.message?.slice(0, 120));
  process.exitCode = 1;
} finally {
  await db.close();
}
