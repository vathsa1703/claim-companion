import { readFile } from "node:fs/promises";
import { POLICIES, sampleDocuments, samplePolicy, SCENARIOS } from "./samples.js";

const RUNS = new URL("../../fixtures/ai_runs.json", import.meta.url);
const KEYED_RUNS = ["letter_runs", "request_runs"].map((name) => new URL(`../../fixtures/${name}.json`, import.meta.url));

/**
 * Store the recorded (masked) AI answers for the sample files, so the demo works without a model.
 * The key is computed from the text THIS engine reads from each file, because that is how it is looked up later.
 * Safe to repeat: a recorded answer that was damaged or replaced is put back, and the rest stay. Returns { added, skipped: [sample] }.
 */
export async function seed({ db, engine }) {
  const runs = JSON.parse(await readFile(RUNS, "utf8"));
  const answers = new Map(runs.map((run) => [run.sample, run.answer]));
  const skipped = [], done = new Set();
  let added = 0;

  async function save(sample, kind, findKey) {
    if (!answers.has(sample)) return;
    let key;
    try {
      key = await findKey();
    } catch (error) { // for example Tesseract is missing: the other samples still work
      skipped.push(`${sample} (${error.code ?? error.name})`);
      return;
    }
    if (done.has(key)) return;   // two samples with the same text share one answer: the first recorded one
    done.add(key);
    if (await db.aiRuns.restore(key, kind, answers.get(sample))) added++;
  }

  for (const { id, file } of POLICIES) {
    await save(`policy/${file}`, "policy", async () => {
      const { buffer } = await samplePolicy(id);
      return engine.policyCacheKey((await engine.extractPdf(buffer)).join("\n"));
    });
  }
  for (const { id } of SCENARIOS) {
    for (const { name, buffer } of await sampleDocuments(id)) {
      await save(`${id}/${name}`, "document", async () =>
        engine.documentCacheKey((await engine.parseDocument(name, buffer)).text));
    }
  }
  // Answers recorded for the sample insurer letter and the claim request letters carry their own key (it depends on the prompt, so a changed prompt just asks again).
  for (const run of (await Promise.all(KEYED_RUNS.map(async (file) => JSON.parse(await readFile(file, "utf8")).map((r) => r))) ).flat()) {
    if (done.has(run.key)) continue;
    done.add(run.key);
    if (await db.aiRuns.restore(run.key, run.kind, run.answer)) added++;
  }
  return { added, skipped };
}
