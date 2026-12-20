/**
 * Accuracy report for policy reading, on the generated test policies (eval/policies.js).
 *
 *   node eval/run.js                    offline: scores the rules, the saved model answers, and the verifier stress test
 *   node --env-file-if-exists=../../.env eval/run.js --live --limit 30
 *                                       asks the live model for policies that have no saved answer yet (one request each)
 *
 * Three readers are scored against the answer key, term by term:
 *   rules        the rule-based reader alone
 *   ai_raw       what the model proposed, used as it is (no checking)
 *   ai_verified  the product: the model proposes, code verifies, the rules fill what is left
 * Each term lands in one bucket: correct, missed (left empty: safe, the user is asked) or wrong (a wrong value that
 * would reach the claim checks). Model answers are saved in eval/policy_runs.json, so the report can be rebuilt offline.
 */
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { finish, policyCacheKey, readPolicy, selectText } from "../src/engine/aiPolicy.js";
import { groqChat } from "../src/engine/explain.js";
import { extractFacts, parseClauses } from "../src/engine/policy.js";
import { Redactor } from "../src/engine/redact.js";
import { makePolicies } from "./policies.js";

const RUNS = new URL("./policy_runs.json", import.meta.url);
const RESULTS = new URL("./results.json", import.meta.url);
const REPORT = new URL("../../EVAL.md", import.meta.url);

export const FIELDS = ["policy_number", "insured_persons", "sum_insured", "room_rent_pct", "pre_days", "post_days", "submit_within_days", "kyc_above"];
export const NUMERIC = FIELDS.slice(2);
const LABEL = { policy_number: "Policy number", insured_persons: "Insured persons", sum_insured: "Sum insured", room_rent_pct: "Room rent limit (%)",
  pre_days: "Pre-hospitalisation days", post_days: "Post-hospitalisation days", submit_within_days: "Days to submit the claim", kyc_above: "KYC threshold" };

const empty = (v) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);
const sameList = (a, b) => a.length === b.length && [...a].map((x) => String(x).toLowerCase()).sort().join("|") === [...b].map((x) => x.toLowerCase()).sort().join("|");

/** "correct", "missed" (left empty although the policy states it) or "wrong" (a wrong value, or a value the policy never states). */
export function bucket(got, truth) {
  if (empty(got)) return empty(truth) ? "correct" : "missed";
  if (empty(truth)) return "wrong";
  if (Array.isArray(truth)) return Array.isArray(got) && sameList(got, truth) ? "correct" : "wrong";
  return got === truth ? "correct" : "wrong";
}

const tally = () => Object.fromEntries(FIELDS.map((f) => [f, { correct: 0, missed: 0, wrong: 0 }]));
const total = (t, fields = FIELDS) => fields.reduce((sum, f) => ({ correct: sum.correct + t[f].correct, missed: sum.missed + t[f].missed, wrong: sum.wrong + t[f].wrong }), { correct: 0, missed: 0, wrong: 0 });
const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(1)}%` : "n/a");

/** The model's own value for a term, with names and numbers put back, before any checking. */
function rawValue(answer, field) {
  const value = answer?.[field]?.value ?? null;
  if (empty(value)) return null;
  if (!NUMERIC.includes(field)) return value;
  const n = Number(String(value).replaceAll(",", ""));
  return Number.isNaN(n) ? value : n;
}

/** Put the masked placeholders in a saved answer back, the same way readPolicy does. */
function restore(policy, clauses, rules, answer) {
  const redactor = Redactor.fromText(policy.text, rules.insured_persons, [rules.policy_number]);
  redactor.redact(selectText(policy.text, clauses)[0]);
  return redactor.restoreObj(answer);
}

/** Score every policy with the three readers. `runs` maps a policy's cache key to the saved model answer. */
export async function score(policies, runs) {
  const cache = { get: async (key) => runs[key] ?? null, set: async () => {} };
  const out = { rules: tally(), ai_raw: tally(), ai_verified: tally(), with_ai: 0, held: 0, statuses: {}, wrong: [] };
  for (const policy of policies) {
    const clauses = parseClauses(policy.text);
    const rules = extractFacts(policy.text, clauses);
    const saved = runs[policyCacheKey(policy.text)];
    for (const f of FIELDS) out.rules[f][bucket(rules[f], policy.truth[f])]++;
    if (!saved) continue;
    out.with_ai++;
    const { facts, report } = await readPolicy({ text: policy.text, clauses, cache, useAi: true });
    const raw = restore(policy, clauses, rules, saved);
    for (const row of report) if (FIELDS.includes(row.field)) out.statuses[row.status] = (out.statuses[row.status] ?? 0) + 1;
    for (const f of FIELDS) {
      const rawBucket = bucket(rawValue(raw, f), policy.truth[f]), finalBucket = bucket(facts[f], policy.truth[f]);
      out.ai_raw[f][rawBucket]++;
      out.ai_verified[f][finalBucket]++;
      if (rawBucket === "wrong" && finalBucket !== "wrong") out.held++;
      if (finalBucket === "wrong") out.wrong.push({ policy: policy.id, field: f, got: facts[f], truth: policy.truth[f] });
    }
  }
  return out;
}

/**
 * Verifier stress test (no model): for every policy, hand the verifier the right answers plus one wrong answer at a
 * time, of three kinds a language model produces, and count the wrong values that come out as usable facts.
 *   invented   a quote that is not in the policy
 *   misread    a real quote with a different number
 *   swapped    a real quote and number that belong to another term
 */
export function stress(policies) {
  const out = { cases: 0, leaked: [], by_kind: { invented: 0, misread: 0, swapped: 0 }, correct_kept: 0, correct_total: 0 };
  for (const policy of policies) {
    const clauses = parseClauses(policy.text);
    const none = extractFacts("", []);   // no help from the rules: the verifier stands alone
    const key = Object.fromEntries(NUMERIC.filter((f) => policy.truth[f] !== null).map((f) => [f, { value: policy.truth[f], quote: policy.quotes[f] }]));
    const [clean] = finish(key, policy.text, clauses, null, none);
    for (const f of Object.keys(key)) { out.correct_total++; if (clean[f] === policy.truth[f]) out.correct_kept++; }

    const stated = Object.keys(key);
    for (const f of stated) {
      const other = stated.find((o) => o !== f && key[o].value !== key[f].value);
      const wrongAnswers = {
        invented: { value: key[f].value + 7, quote: `The applicable limit for this benefit is ${key[f].value + 7} as per the schedule.` },
        misread: { value: key[f].value + 7, quote: key[f].quote },
        swapped: other ? key[other] : null,
      };
      for (const [kind, answer] of Object.entries(wrongAnswers)) {
        if (!answer) continue;
        out.cases++;
        const [facts] = finish({ ...key, [f]: answer }, policy.text, clauses, null, none);
        if (facts[f] !== null && facts[f] !== policy.truth[f]) { out.by_kind[kind]++; out.leaked.push({ policy: policy.id, field: f, kind, got: facts[f] }); }
      }
    }
  }
  return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Ask the live model for up to `limit` policies that have no saved answer. One request each; stops on a second failure in a row. */
async function record(policies, runs, limit) {
  const chat = async (prompt) => {
    try { return await groqChat([{ role: "user", content: prompt }], 3000); } catch (error) { console.log(`  model call failed: ${error.name} ${error.status ?? ""} ${String(error.message).slice(0, 70)}`); throw error; }
  };
  const cache = { get: async () => null, set: async (key, _kind, answer) => { runs[key] = answer; } };
  let asked = 0, failures = 0;
  for (const policy of policies) {
    if (asked >= limit) break;
    if (runs[policyCacheKey(policy.text)]) continue;
    asked++;
    const { mode } = await readPolicy({ text: policy.text, clauses: parseClauses(policy.text), chat, cache, useAi: true });
    if (mode === "ai") {
      failures = 0;
      await writeFile(RUNS, JSON.stringify(runs, null, 1) + "\n");
      console.log(`${policy.id}: saved`);
      await sleep(25_000);   // the free plan allows 8,000 tokens a minute
    } else {
      console.log(`${policy.id}: no usable answer`);
      if (++failures === 2) { console.log("Two failures in a row: stopping. Run again later to continue."); break; }
      await sleep(65_000);   // the model is skipped for a minute after a failure
    }
  }
}

function table(name, t, n) {
  const rows = FIELDS.map((f) => `| ${LABEL[f]} | ${t[f].correct} | ${t[f].missed} | ${t[f].wrong} | ${pct(t[f].correct, n)} |`);
  const sum = total(t);
  return [`**${name}** (${n} policies)`, "", "| Term | Correct | Left empty | Wrong value used | Correct % |", "|---|---|---|---|---|", ...rows,
    `| **All terms** | **${sum.correct}** | **${sum.missed}** | **${sum.wrong}** | **${pct(sum.correct, n * FIELDS.length)}** |`].join("\n");
}

export function markdown(count, s, st) {
  const terms = s.with_ai * FIELDS.length, rulesAll = total(s.rules), raw = total(s.ai_raw), ver = total(s.ai_verified);
  const lines = [
    "# Accuracy report: policy reading",
    "",
    "Generated by `node eval/run.js` in `pern/server`. Do not edit by hand.",
    "",
    `**Test set:** ${count} generated, fictional policy wordings (\`eval/policies.js\`, seed 2026). Each one picks a phrasing for every term from`,
    "3 to 5 alternatives, one of four layouts, and traps: a second percent next to the room limit, a room limit in rupees, no room limit, no KYC rule.",
    `Every policy has an answer key for ${FIELDS.length} terms, so ${count * FIELDS.length} terms in all.`,
    "",
    "**What this does and does not show.** The policies are written from templates, so this measures how the readers cope with wording they",
    "were not written for. It is not a measurement on real insurers' documents. That needs real policies with hand-checked answers.",
    "",
    "## Headline",
    "",
    "| Reader | Policies | Correct | Left empty (user is asked) | Wrong value used |",
    "|---|---|---|---|---|",
    `| Rules only | ${count} | ${pct(rulesAll.correct, count * FIELDS.length)} | ${pct(rulesAll.missed, count * FIELDS.length)} | ${rulesAll.wrong} |`,
    s.with_ai ? `| Model alone, unchecked | ${s.with_ai} | ${pct(raw.correct, terms)} | ${pct(raw.missed, terms)} | ${raw.wrong} |` : "| Model alone, unchecked | 0 | not run | | |",
    s.with_ai ? `| Model + code verifier (the product) | ${s.with_ai} | ${pct(ver.correct, terms)} | ${pct(ver.missed, terms)} | ${ver.wrong} |` : "| Model + code verifier (the product) | 0 | not run | | |",
    "",
  ];
  if (s.with_ai) {
    lines.push(`The model was run on ${s.with_ai} of the ${count} policies (one request each; the free model plan limits requests per day).`,
      `Verifier decisions on the model's proposals: ${Object.entries(s.statuses).map(([k, v]) => `${k} ${v}`).join(", ")}.`,
      `Wrong model proposals stopped by the verifier: ${s.held}.`, "");
    if (s.wrong.length) lines.push("Wrong values that got through:", "", ...s.wrong.map((w) => `- ${w.policy} ${w.field}: used ${JSON.stringify(w.got)}, answer key ${JSON.stringify(w.truth)}`), "");
  }
  lines.push("## Verifier stress test (no model)", "",
    `For every policy the verifier was given the right answers plus one wrong answer at a time: ${st.cases} wrong answers in all.`, "",
    "| Kind of wrong answer | Reached the claim checks |", "|---|---|",
    `| Invented quote | ${st.by_kind.invented} |`, `| Real quote, wrong number | ${st.by_kind.misread} |`, `| Quote and number of another term | ${st.by_kind.swapped} |`, "",
    `Right answers kept: ${st.correct_kept} of ${st.correct_total} (${pct(st.correct_kept, st.correct_total)}). The rest were held for review, not used.`, "",
    "## Term by term", "", table("Rules only", s.rules, count), "");
  if (s.with_ai) lines.push(table("Model alone, unchecked", s.ai_raw, s.with_ai), "", table("Model + code verifier", s.ai_verified, s.with_ai), "");
  return lines.join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const count = 60;
  const policies = makePolicies(count);
  const runs = JSON.parse(await readFile(RUNS, "utf8").catch(() => "{}"));
  if (args.includes("--live")) {
    if (!process.env.GROQ_API_KEY) { console.error("GROQ_API_KEY is not set."); process.exit(1); }
    const limit = Number(args[args.indexOf("--limit") + 1]) || 10;
    await record(policies, runs, limit);
  }
  const s = await score(policies, runs), st = stress(policies);
  await writeFile(RESULTS, JSON.stringify({ policies: count, terms_per_policy: FIELDS.length, scores: s, stress: st }, null, 1) + "\n");
  await writeFile(REPORT, markdown(count, s, st));
  const show = (name, t, n) => { const x = total(t); console.log(`${name.padEnd(22)} correct ${pct(x.correct, n * FIELDS.length).padStart(6)}  empty ${String(x.missed).padStart(3)}  wrong ${x.wrong}`); };
  show("rules only", s.rules, count);
  if (s.with_ai) { show("model alone", s.ai_raw, s.with_ai); show("model + verifier", s.ai_verified, s.with_ai); }
  console.log(`model answers saved: ${s.with_ai}/${count} | stress: ${st.leaked.length} of ${st.cases} wrong answers leaked, ${st.correct_kept}/${st.correct_total} right answers kept`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
