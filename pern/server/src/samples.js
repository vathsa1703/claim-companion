import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const FOLDER = fileURLToPath(new URL("../../../sample_data", import.meta.url));

export const PATIENTS = ["Ramesh Kumar", "Lakshmi Kumar", "Someone else"];

export const POLICIES = [
  { id: "health_shield", label: "Health Shield (sample)", file: "sample_health_shield_policy.pdf" },
  { id: "secure_care_plus", label: "Secure Care Plus (sample, different wording)", file: "secure_care_plus_policy.pdf" },
];

export const SCENARIOS = [
  { id: "with_issues", label: "As first uploaded" },
  { id: "fixed", label: "After fixing" },
  { id: "realistic", label: "Other bill layouts" },
];

/** A file is `{ name, buffer }`, the same shape as an uploaded one. */
const load = async (folder, name) => ({ name, buffer: await readFile(path.join(FOLDER, folder, name)) });

export async function samplePolicy(id) {
  const policy = POLICIES.find((p) => p.id === id);
  return { ...(await load("policy", policy.file)), label: policy.label };
}

export async function sampleDocuments(scenario) {
  const names = (await readdir(path.join(FOLDER, scenario))).sort();
  return Promise.all(names.map((name) => load(scenario, name)));
}

/** The fictional settlement letter used by the demo. */
export const sampleLetter = () => load("letters", "settlement_letter.pdf");

let registry;
/** The network list (a fictional demo file), read once. */
export async function networkRegistry() {
  registry ??= JSON.parse(await readFile(path.join(FOLDER, "network", "network_hospitals.json"), "utf8"));
  return registry;
}
