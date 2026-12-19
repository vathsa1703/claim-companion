/**
 * node --env-file-if-exists=../../.env scripts/record_letter.js
 * Runs the sample letter through the live model once per language and saves the (masked) answers in fixtures/letter_runs.json,
 * so the demo works with no model. Needs GROQ_API_KEY and the database. Prints counts only.
 */
import { writeFile } from "node:fs/promises";
import { createClaims } from "../src/claims.js";
import { createDb } from "../src/db/index.js";
import * as engine from "../src/realEngine.js";
import { samplePolicy } from "../src/samples.js";

const FILE = new URL("../../fixtures/letter_runs.json", import.meta.url);
const SAMPLE = "letters/settlement_letter.pdf";
if (!engine.available()) { console.error("GROQ_API_KEY is not set."); process.exit(1); }

const db = createDb();
try {
  await db.migrate();
  await db.pool.query("DELETE FROM ai_runs WHERE key LIKE 'letter\\_%' AND NOT recorded");
  const claims = createClaims({ db, engine, chat: engine.groqChat });
  const claim = await claims.createClaim({
    patient: "Ramesh Kumar", scenario: "with_issues", useAi: true, policyFile: await samplePolicy("secure_care_plus"),
  });
  for (const language of ["English", "Hindi"]) {
    const out = await claims.decode({ claimId: claim.id, language, useAi: true, emit: (s) => console.log(" ", language, s.name) });
    console.log(language, "mode:", out.mode, "| items:", out.items.length, "| rejected:", out.rejected.length,
      "| ai text:", out.explanation_from_ai, out.reply_from_ai, "| guards:", out.guards.join(",") || "none");
  }
  const { rows } = await db.pool.query("SELECT key, answer FROM ai_runs WHERE key LIKE 'letter\\_%' ORDER BY key");
  const runs = [];
  for (const { key, answer } of rows) runs.push({ kind: "document", sample: SAMPLE, key, answer });
  await writeFile(FILE, JSON.stringify(runs, null, 2) + "\n");
  console.log("saved letter answers:", rows.length);
  await claims.removeClaim(claim.id);
} catch (error) {
  console.error("Recording failed:", error.code ?? error.name, error.message?.slice(0, 120));
  process.exitCode = 1;
} finally {
  await db.close();
}
