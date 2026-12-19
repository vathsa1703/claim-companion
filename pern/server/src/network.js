/**
 * Real-world check: is the hospital on the bill on the insurer's network list?
 * Plain code, no model. The list is a file (fictional in this demo); in production it would be the insurer's own list.
 * It never changes the checklist or the score, so the numbers the rest of the app shows stay the same.
 */
const plain = (text) => String(text ?? "").toLowerCase().replace(/\(fictional\)/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

/** Find the first listed hospital that appears in the documents. The hospital bill is searched before the others. */
function findHospital(documents, hospitals) {
  const ordered = [...documents].sort((a, b) => (b.doc_type === "hospital_bill") - (a.doc_type === "hospital_bill"));
  for (const doc of ordered) {
    const text = ` ${plain(doc.text)} `;
    const hit = hospitals
      .flatMap((hospital) => hospital.aliases.map((alias) => ({ hospital, alias: plain(alias) })))
      .filter(({ alias }) => alias && text.includes(` ${alias} `))
      .sort((a, b) => b.alias.length - a.alias.length)[0];
    if (hit) return { hospital: hit.hospital, document: doc.name };
  }
  return null;
}

/**
 * -> { status, hospital, city, plan, document, source, updated, cashless, note }
 * status: in_network | not_in_network | not_listed (hospital not in the list) | plan_unknown (policy not in the list)
 */
export function verifyNetwork(documents, policyName, registry) {
  const base = { source: registry.source, updated: registry.updated };
  const found = findHospital(documents, registry.hospitals);
  if (!found) {
    return { ...base, status: "not_listed", hospital: null, note: "We could not match the hospital on your documents to the network list. Ask the hospital or your insurer whether it is on your network." };
  }
  const { hospital, document } = found;
  const known = new Set(registry.hospitals.flatMap((h) => h.networks));
  const policy = plain(policyName);
  const plan = [...known].find((name) => policy.includes(name)) ?? null;
  const shown = { ...base, hospital: hospital.name, city: hospital.city, document, plan };
  if (!plan) {
    return { ...shown, status: "plan_unknown", note: `${hospital.name} is on our list, but we do not have the network list for this policy. Check with your insurer.` };
  }
  if (hospital.networks.includes(plan)) {
    return { ...shown, status: "in_network", cashless: hospital.cashless,
      note: `${hospital.name} is on the ${titleCase(plan)} network. ${hospital.cashless ? "Cashless treatment is possible here." : ""}`.trim() };
  }
  return { ...shown, status: "not_in_network", cashless: false,
    note: `${hospital.name} is not on the ${titleCase(plan)} network. You can still claim by reimbursement, but cashless is not available and the insurer may apply its own limits.` };
}

const titleCase = (text) => text.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** What is at stake, worked out from the findings and nothing else. */
export function stakesOf(documents, findings) {
  const bill = documents.find((d) => d.doc_type === "hospital_bill");
  const blockers = findings.filter((f) => f.severity === "blocker");
  const deductions = findings.filter((f) => f.amount != null && f.severity !== "blocker" && f.severity !== "ok");
  return {
    bill_total: bill?.total ?? null,
    blockers: blockers.map((f) => f.title),
    expected_deduction: deductions.reduce((sum, f) => sum + f.amount, 0),
    deduction_items: deductions.map((f) => ({ title: f.title, amount: f.amount })),
  };
}
