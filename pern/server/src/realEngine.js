/** The real engine as one object, so createApp() can be given a fake one in tests. */
export { extractPdf } from "./engine/pdf.js";
export { parseClauses, PolicyIndex, roomRentLimit } from "./engine/policy.js";
export { policyCacheKey, readPolicy } from "./engine/aiPolicy.js";
export { answer, available, groqChat } from "./engine/explain.js";
export { parseDocument } from "./engine/documents.js";
export { documentCacheKey, readDocument } from "./engine/aiDocument.js";
export { checklist, readiness, runChecks } from "./engine/checks.js";
export { detect, SAMPLE_PAYMENTS } from "./engine/trigger.js";
export { buildPacket } from "./engine/packet.js";
